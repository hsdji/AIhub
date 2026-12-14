import { createHash } from 'node:crypto';
import { currentWorkspace, db, newId, rootDb, runInWorkspace, workspaceDirectory, workspaceForUser, type Workspace } from '../db';
import { HttpError } from '../http';
import { roleTarget } from './modelroles';
import { childById, ensureStudentKb, type ChildRow } from './children';
import { arithmeticPractice, arithmeticTopics, generatePractice, practiceById, practiceView, repairMathQuestion, validatePracticeQuestion, type PracticeQuestion } from './kidstudy';
import { rowToUnitView, unitRows, type UnitView } from './units';

const DAY_MS = 86_400_000;
export const BANK_REFILL_THRESHOLD = 30;
export const BANK_REFILL_TARGET = 60;
const MANUAL_EXPANSION_SIZE = 20;
const REPEATED_MISSES = 2;
const CATEGORY_WEIGHTS = { new: 3, repeated: 4, untried: 2, other: 1 } as const;
type BankCategory = keyof typeof CATEGORY_WEIGHTS;
const CATEGORIES = Object.keys(CATEGORY_WEIGHTS) as BankCategory[];
const REVIEW_DAYS = [7, 14, 30];
const WEEKLY_QUESTIONS = 8;
const PHOTO_BANK_TARGET = 10;
const DOCUMENT_BATCH = 10;
const DOCUMENT_MAX_ATTEMPTS = 5;
const manualRefreshes = new Map<string, Promise<number>>();
const queuedRefills = new Set<string>();
const expansions = new Map<string, { status: 'running' | 'done' | 'partial'; requested: number; added: number }>();
const refreshKey = (childId: string, subject: string) => JSON.stringify([workspaceDirectory(), childId, subject]);
export type BankMode = 'exam' | 'practice' | 'review';

// Beijing time, Monday 04:00. A durable per-unit key also handles server downtime.
export function bankWeek(now = Date.now()): string {
  const date = new Date(now + 4 * 3_600_000);
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return date.toISOString().slice(0, 10);
}

function learnedUnits(childId: string, subject: string): UnitView[] {
  return unitRows(childId, subject).filter((unit) => unit.done || unit.state === 'now').map((unit) => rowToUnitView(unit));
}

interface BankRow {
  id: string;
  unit_id: string;
  linked_unit_id: string;
  unit_name: string;
  knowledge: string;
  question: string;
  review_due_at: number | null;
  review_step: number;
  attempt_count: number;
  miss_count: number;
  recovered: number;
  unit_state: string;
}

const BANK_SOURCE_JOINS = `
  LEFT JOIN documents d ON d.id=b.document_id
  LEFT JOIN knowledge_bases k ON k.id=d.kb_id AND k.child_id=b.child_id AND k.kind='student'
  LEFT JOIN units u ON u.id=CASE WHEN b.document_id<>'' THEN d.unit_id ELSE b.unit_id END AND u.child_id=b.child_id
`;
const BANK_SUBJECT = "(CASE WHEN b.document_id<>'' THEN k.subject ELSE u.subject END)";
const BANK_LEARNED = `(
  (b.document_id='' AND (u.done=1 OR u.state='now'))
  OR (b.document_id<>'' AND d.status='ready' AND d.allow_citation=1
    AND (d.unit_id='' OR u.done=1 OR u.state='now'))
)`;

function bankRows(childId: string, subject: string, ids?: string[]): BankRow[] {
  const selected = ids ? ` AND b.id IN (${ids.map(() => '?').join(',')})` : '';
  return db.prepare(
    `SELECT b.id, b.unit_id, COALESCE(u.id, '') AS linked_unit_id,
            COALESCE(u.name, d.title, '') AS unit_name, COALESCE(u.state, '') AS unit_state,
            b.knowledge, b.question, b.review_due_at, b.review_step, b.attempt_count, b.miss_count, b.recovered
     FROM kid_question_bank b ${BANK_SOURCE_JOINS}
     WHERE b.child_id=? AND ${BANK_SUBJECT}=? AND ${BANK_LEARNED}${selected}
     ORDER BY random()`,
  ).all(childId, subject, ...(ids || [])) as BankRow[];
}

function bankCategory(row: BankRow): BankCategory {
  if (row.miss_count >= REPEATED_MISSES) return 'repeated';
  if (row.recovered) return 'other';
  if (row.unit_state === 'now') return 'new';
  if (!row.attempt_count) return 'untried';
  return 'other';
}

function activeCount(childId: string, subject: string): number {
  return (db.prepare(
    `SELECT COUNT(*) AS count FROM kid_question_bank b ${BANK_SOURCE_JOINS}
     WHERE b.child_id=? AND ${BANK_SUBJECT}=? AND ${BANK_LEARNED} AND b.review_due_at IS NULL`,
  ).get(childId, subject) as { count: number }).count;
}

export function questionBankSummary(childId: string, subject: string, now = Date.now()) {
  const rows = bankRows(childId, subject);
  const units = learnedUnits(childId, subject);
  const topics = new Map<string, { id: string; unitId: string; unitName: string; name: string; active: number }>();
  const review = [];
  const categories = { new: 0, repeated: 0, untried: 0, other: 0 };
  for (const row of rows) {
    const id = topicId(row.unit_id, row.knowledge);
    const unitName = row.unit_name;
    const topic = topics.get(id) || { id, unitId: row.unit_id, unitName, name: row.knowledge, active: 0 };
    if (row.review_due_at === null) {
      topic.active += 1;
      categories[bankCategory(row)] += 1;
    }
    else {
      const question = JSON.parse(row.question) as PracticeQuestion;
      review.push({ id: row.id, unitName, knowledge: row.knowledge, question: question.q, dueAt: row.review_due_at });
    }
    topics.set(id, topic);
  }
  const jobs = db.prepare(
    `SELECT w.state, COUNT(*) AS count FROM kid_question_bank_weeks w JOIN units u ON u.id=w.unit_id AND u.child_id=w.child_id
     WHERE w.child_id=? AND w.week=? AND u.subject=? AND (u.done=1 OR u.state='now') GROUP BY w.state`,
  ).all(childId, bankWeek(now), subject) as { state: string; count: number }[];
  const uploads = db.prepare(
    `SELECT j.doc_id AS id, d.title, d.bank_target AS target, j.added, j.status, j.error
     FROM kid_document_bank_jobs j JOIN documents d ON d.id=j.doc_id
     JOIN knowledge_bases k ON k.id=d.kb_id
     WHERE k.child_id=? AND k.subject=? AND k.kind='student' AND d.allow_citation=1
     ORDER BY d.created_at DESC, d.rowid DESC LIMIT 10`,
  ).all(childId, subject) as { id: string; title: string; target: number; added: number; status: string; error: string }[];
  const uploadBusy = Boolean(db.prepare(
    `SELECT 1 FROM kid_document_bank_jobs j JOIN documents d ON d.id=j.doc_id JOIN knowledge_bases k ON k.id=d.kb_id
     WHERE k.child_id=? AND k.kind='student' AND k.subject=? AND d.allow_citation=1 AND d.status='ready'
       AND j.status IN ('queued','running') LIMIT 1`,
  ).get(childId, subject));
  const papers = db.prepare(
    `SELECT id, title, total FROM kid_practices
     WHERE child_id=? AND subject=? AND scope='bank-exam' ORDER BY created_at DESC, rowid DESC LIMIT 10`,
  ).all(childId, subject) as { id: string; title: string; total: number }[];
  const fillingMinimum = Boolean(db.prepare(
    'SELECT 1 FROM kid_question_bank_floor_jobs WHERE child_id=? AND subject=? AND running=1 AND retry_at>?',
  ).get(childId, subject, now));
  const expansion = expansions.get(refreshKey(childId, subject));
  return {
    subject,
    canExpand: units.length > 0 || readyBankDocuments(childId, subject).length > 0,
    expansionSize: MANUAL_EXPANSION_SIZE,
    expansion,
    papers,
    uploads,
    unitCount: units.length,
    active: rows.length - review.length,
    minimum: BANK_REFILL_THRESHOLD,
    refillTarget: BANK_REFILL_TARGET,
    categories,
    fillingMinimum: fillingMinimum && expansion?.status !== 'running',
    due: review.filter((item) => item.dueAt <= now).length,
    review: review.sort((a, b) => a.dueAt - b.dueAt),
    topics: [...topics.values()].sort((a, b) => a.unitName.localeCompare(b.unitName, 'zh') || a.name.localeCompare(b.name, 'zh')),
    week: bankWeek(now),
    updatedUnits: jobs.find((job) => job.state === 'done')?.count || 0,
    updating: expansion?.status === 'running' || fillingMinimum || uploadBusy || manualRefreshes.has(refreshKey(childId, subject)) || jobs.some((job) => job.state === 'running'),
    failedUnits: jobs.find((job) => job.state === 'failed')?.count || 0,
  };
}

function topicId(unitId: string, knowledge: string): string {
  return createHash('sha256').update(JSON.stringify([unitId, knowledge])).digest('hex').slice(0, 24);
}

function fingerprint(question: PracticeQuestion): string {
  const text = question.type === 'match' ? [...question.left].sort().join('|') : question.q;
  return createHash('sha256').update(text.normalize('NFKC').replace(/\s+/g, '').replace(/[。？?！!，,]/g, '')).digest('hex');
}

const BANK_TYPES = ['choice', 'fill', 'judge', 'multi', 'match'] as const;

function localUnitQuestions(unit: UnitView, subject: string, count: number): PracticeQuestion[] {
  const topics = subject === '数学' ? arithmeticTopics([unit], '') : [];
  if (!topics.length) return [];
  const labels = {
    'chain-add': '20以内连加', 'chain-subtract': '20以内连减', mixed: '20以内加减混合',
    carry: '20以内进位加法', subtract: '20以内减法', add: '20以内加法',
  };
  return arithmeticPractice(topics.map((topic) => ({ ...topic, label: labels[topic.kind] })),
    Array.from({ length: count }, (_, index) => BANK_TYPES[index % BANK_TYPES.length]), 2);
}

function storeUnitQuestions(childId: string, subject: string, unit: UnitView, questions: PracticeQuestion[], limit: number) {
  const add = db.prepare(
    `INSERT INTO kid_question_bank(id,child_id,unit_id,knowledge,fingerprint,question)
     VALUES(?,?,?,?,?,?) ON CONFLICT(child_id,unit_id,fingerprint) DO NOTHING`,
  );
  const existing = db.prepare(
    `SELECT 1 FROM kid_question_bank b ${BANK_SOURCE_JOINS}
     WHERE b.child_id=? AND b.fingerprint=? AND ${BANK_SUBJECT}=? LIMIT 1`,
  );
  let usable = 0;
  let added = 0;
  for (const raw of questions) {
    if (added >= limit) break;
    const question = repairMathQuestion(raw);
    if (!question || question.type === 'short' || validatePracticeQuestion(question)) continue;
    usable += 1;
    const knowledge = (question.knowledge?.trim() || unit.name).normalize('NFKC').slice(0, 80);
    const key = fingerprint(question);
    if (existing.get(childId, key, subject)) continue;
    const stored: PracticeQuestion = { ...question, unitId: unit.id, unitName: unit.name, knowledge, status: '', userAnswer: '' };
    added += add.run(newId(), childId, unit.id, knowledge, key, JSON.stringify(stored)).changes;
  }
  return { added, usable };
}

async function generateUnitBankQuestions(child: ChildRow, subject: string, unit: UnitView, count: number) {
  let questions: PracticeQuestion[] = [];
  await generatePractice({ child, subject, scope: 'special', unitIds: [unit.id], count,
    types: [...BANK_TYPES] }, false, (items) => { questions = items; });
  return questions;
}

async function refreshUnit(child: ChildRow, subject: string, unit: UnitView, now: number): Promise<number> {
  const week = bankWeek(now);
  const claim = db.prepare(
    `INSERT INTO kid_question_bank_weeks(child_id,unit_id,week,state,retry_at)
     VALUES(?,?,?,'running',?)
     ON CONFLICT(child_id,unit_id,week) DO UPDATE SET state='running',retry_at=excluded.retry_at
     WHERE kid_question_bank_weeks.state<>'done' AND kid_question_bank_weeks.retry_at<=?`,
  ).run(child.id, unit.id, week, now + 10 * 60_000, now);
  if (!claim.changes) return 0;
  const complete = db.prepare('UPDATE kid_question_bank_weeks SET state=?, added=?, retry_at=? WHERE child_id=? AND unit_id=? AND week=?');
  try {
    let questions = localUnitQuestions(unit, subject, WEEKLY_QUESTIONS * 4);
    if (!questions.length) questions = await generateUnitBankQuestions(child, subject, unit, WEEKLY_QUESTIONS);

    return db.transaction(() => {
      if (!learnedUnits(child.id, subject).some((item) => item.id === unit.id)) return 0;
      const { usable, added } = storeUnitQuestions(child.id, subject, unit, questions, WEEKLY_QUESTIONS);
      complete.run(usable ? 'done' : 'failed', added, now + 3_600_000, child.id, unit.id, week);
      return added;
    })();
  } catch (error) {
    complete.run('failed', 0, now + 3_600_000, child.id, unit.id, week);
    console.warn('[question-bank] unit refresh failed', error instanceof HttpError ? error.status : 'error');
    return 0;
  }
}

export async function refreshQuestionBank(child: ChildRow, subject: string, now?: number): Promise<number> {
  const units = learnedUnits(child.id, subject);
  if (subject === '数学') {
    // 先入库能直接验算的题，避免首批题被前面响应较慢的模型任务挡住。
    units.sort((a, b) => Number(arithmeticTopics([b], '').length > 0) - Number(arithmeticTopics([a], '').length > 0));
  }
  let added = 0;
  for (const unit of units) added += await refreshUnit(child, subject, unit, now ?? Date.now());
  return added;
}

export function queueQuestionBankRefresh(child: ChildRow, subject: string) {
  const key = refreshKey(child.id, subject);
  if (manualRefreshes.has(key) || expansions.get(key)?.status === 'running') return;
  const job = Promise.resolve().then(async () => {
    const minimum = await ensureBankMinimum(child, subject);
    return minimum + await refreshQuestionBank(child, subject);
  }).finally(() => manualRefreshes.delete(key));
  manualRefreshes.set(key, job);
  void job.catch((error) => console.error('[question-bank] refresh error', error));
}

export function recordBankResult(childId: string, id: string | undefined, correct: boolean, now = Date.now()): boolean {
  if (!id) return false;
  if (!correct) {
    // miss_count is also the persisted weight bonus. Each graded wrong answer adds one.
    db.prepare(`UPDATE kid_question_bank SET attempt_count=attempt_count+1, miss_count=miss_count+1,
      recovered=0, correct_streak=0, review_step=0, review_due_at=NULL WHERE id=? AND child_id=?`)
      .run(id, childId);
    return false;
  }
  const row = db.prepare('SELECT review_due_at, review_step FROM kid_question_bank WHERE id=? AND child_id=?')
    .get(id, childId) as { review_due_at: number | null; review_step: number } | undefined;
  if (!row || (row.review_due_at !== null && row.review_due_at > now)) return false;
  const step = row.review_due_at === null ? 0 : Math.min(row.review_step + 1, REVIEW_DAYS.length - 1);
  const dueAt = now + REVIEW_DAYS[step] * DAY_MS;
  db.prepare(`UPDATE kid_question_bank SET attempt_count=attempt_count+1, correct_streak=correct_streak+1,
    review_step=?, review_due_at=? WHERE id=? AND child_id=?`).run(step, dueAt, id, childId);
  return row.review_due_at === null;
}

export function queueBankRefillIfLow(childId: string, subject: string): void {
  const key = refreshKey(childId, subject);
  if (queuedRefills.has(key)) return;
  queuedRefills.add(key);
  setImmediate(() => {
    void (async () => {
      if (activeCount(childId, subject) >= BANK_REFILL_THRESHOLD) return;
      const child = childById(childId);
      if (child) await ensureBankMinimum(child, subject);
    })().catch((error) => console.error('[question-bank] automatic refill failed', error))
      .finally(() => queuedRefills.delete(key));
  });
}

/** Weighted sampling without replacement, while keeping the quotas between categories. */
export function weightedBankOrder<T extends { miss_count: number }>(rows: T[], random = Math.random): T[] {
  return rows.map((row) => ({ row, rank: -Math.log1p(-random()) / (1 + row.miss_count) }))
    .sort((a, b) => a.rank - b.rank).map((item) => item.row);
}

function spreadAcrossTopics(rows: BankRow[]): BankRow[] {
  const groups = new Map<string, BankRow[]>();
  for (const row of rows) {
    const key = topicId(row.unit_id, row.knowledge);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  const ordered: BankRow[] = [];
  while (groups.size) {
    for (const [key, group] of groups) {
      ordered.push(group.pop()!);
      if (!group.length) groups.delete(key);
    }
  }
  return ordered;
}

/** 最大余数分配目标配额；某组题少时让有题的组补位。 */
export function bankQuotas(count: number, available: Record<BankCategory, number>): Record<BankCategory, number> {
  const quotas = { new: 0, repeated: 0, untried: 0, other: 0 };
  const proportion = (category: BankCategory) => count * CATEGORY_WEIGHTS[category] / 10;
  for (const category of CATEGORIES) quotas[category] = Math.min(available[category], Math.floor(proportion(category)));
  let remaining = count - Object.values(quotas).reduce((sum, value) => sum + value, 0);
  while (remaining > 0) {
    const candidates = CATEGORIES.filter((category) => quotas[category] < available[category]);
    if (!candidates.length) break;
    candidates.sort((a, b) => (proportion(b) - quotas[b]) - (proportion(a) - quotas[a]));
    quotas[candidates[0]] += 1;
    remaining -= 1;
  }
  return quotas;
}

export function listBankQuestions(childId: string, subject: string, before?: number) {
  const pageSize = 30;
  const rows = db.prepare(
    `SELECT b.id, b.rowid AS cursor, b.question, b.knowledge, COALESCE(u.name, d.title, '') AS unitName
     FROM kid_question_bank b ${BANK_SOURCE_JOINS}
     WHERE b.child_id=? AND ${BANK_SUBJECT}=? AND ${BANK_LEARNED}
       AND b.review_due_at IS NULL ${before === undefined ? '' : 'AND b.rowid < ?'}
     ORDER BY b.rowid DESC LIMIT ?`,
  ).all(childId, subject, ...(before === undefined ? [] : [before]), pageSize + 1) as {
    id: string; cursor: number; question: string; knowledge: string; unitName: string;
  }[];
  const page = rows.slice(0, pageSize);
  return {
    items: page.map(({ id, question, knowledge, unitName }) => {
      const { q, options, left } = JSON.parse(question) as PracticeQuestion;
      return { id, q, options, left, knowledge, unitName };
    }),
    nextBefore: rows.length > pageSize ? page[page.length - 1].cursor : null,
  };
}

export function createSelectedBankPractice(childId: string, subject: string, ids: string[], popup = false) {
  if (!ids.length || ids.length > 60 || new Set(ids).size !== ids.length) {
    throw new HttpError(400, '请选择 1 到 60 道不同的题目');
  }
  const available = new Map(bankRows(childId, subject, ids)
    .filter((row) => row.review_due_at === null).map((row) => [row.id, row]));
  if (available.size !== ids.length) {
    throw new HttpError(409, '部分题目已移出当前学科可练题库，请刷新后重新选择');
  }
  return saveBankPractice(childId, subject, 'selected', ids.map((id) => available.get(id)!), popup);
}

export function createBankPractice(
  childId: string,
  subject: string,
  input: { mode: BankMode; count: number; topicId?: string; popup?: boolean },
) {
  const now = Date.now();
  const rows = bankRows(childId, subject).filter((row) =>
    (input.mode === 'review' ? row.review_due_at !== null && row.review_due_at <= now : row.review_due_at === null) &&
    (!input.topicId || topicId(row.unit_id, row.knowledge) === input.topicId),
  );
  if (rows.length < input.count) {
    throw new HttpError(400, rows.length
      ? `当前该范围有 ${rows.length} 道可用题，请减少题量。`
      : input.mode === 'review' ? '这门学科暂时没有到期待复习的题。' : '这个范围还没有可用题，先补充题库或换一个知识点。');
  }
  let picked: BankRow[];
  if (input.mode === 'review') {
    picked = rows.sort((a, b) => (a.review_due_at || 0) - (b.review_due_at || 0)).slice(0, input.count);
  } else {
    const pools = { new: [] as BankRow[], repeated: [] as BankRow[], untried: [] as BankRow[], other: [] as BankRow[] };
    for (const row of rows) pools[bankCategory(row)].push(row);
    const quotas = bankQuotas(input.count, {
      new: pools.new.length, repeated: pools.repeated.length, untried: pools.untried.length, other: pools.other.length,
    });
    picked = spreadAcrossTopics(CATEGORIES.flatMap((category) =>
      weightedBankOrder(pools[category]).slice(0, quotas[category]),
    ));
  }
  return saveBankPractice(childId, subject, input.mode, picked, input.popup, input.topicId);
}

function saveBankPractice(childId: string, subject: string, mode: BankMode | 'selected', picked: BankRow[], popup = false, topic?: string) {
  const questions = picked.map((row) => ({
    ...JSON.parse(row.question), bankQuestionId: row.id, unitId: row.linked_unit_id, unitName: row.unit_name,
    knowledge: row.knowledge, status: '', userAnswer: '',
  }));
  const id = newId();
  const label = mode === 'exam' ? '题库试卷' : mode === 'review' ? '待复习练习' : mode === 'selected' ? '题库选题练习' : '知识点随机练习';
  db.prepare(
    `INSERT INTO kid_practices(id,child_id,subject,knowledge,title,questions,total,requested_total,unit_id,scope,popup,bank_topic_id)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(id, childId, subject, topic ? picked[0].knowledge : '', `${topic ? picked[0].knowledge : subject} · ${label} · ${picked.length} 题`,
    JSON.stringify(questions), picked.length, picked.length, picked[0].linked_unit_id, `bank-${mode}`, popup ? 1 : 0, topic || '');
  return practiceView(practiceById(childId, id)!);
}

interface BankDocument {
  id: string;
  title: string;
  chunk_count: number;
  bank_target: number;
  source_type: string;
  child_id: string;
  subject: string;
  unit_id: string;
}

const ELIGIBLE_BANK_DOCUMENT = `d.bank_generate=1 AND d.status='ready' AND d.chunk_count>0
  AND d.media_kind='' AND d.allow_citation=1 AND k.kind='student' AND k.child_id<>'' AND k.subject<>''`;

function bankDocument(docId: string): BankDocument | undefined {
  return db.prepare(
    `SELECT d.id, d.title, d.chunk_count, d.bank_target, d.source_type, k.child_id, k.subject, d.unit_id
     FROM documents d JOIN knowledge_bases k ON k.id=d.kb_id
     WHERE d.id=? AND ${ELIGIBLE_BANK_DOCUMENT}`,
  ).get(docId) as BankDocument | undefined;
}

type DocumentBankGenerator = (source: BankDocument, count: number, excerpt: string, previous: string[]) => Promise<PracticeQuestion[]>;

async function generateDocumentBankBatch(source: BankDocument, count: number, excerpt: string, previous: string[]) {
  const child = childById(source.child_id);
  if (!child) return [];
  let questions: PracticeQuestion[] = [];
  await generatePractice({
    child, subject: source.subject, scope: 'special', knowledge: source.title.slice(0, 30),
    unitIds: source.unit_id ? [source.unit_id] : [], count,
    types: ['choice', 'fill', 'judge', 'multi', 'match'],
  }, false, (items) => { questions = items; }, { title: source.title, excerpt, previous, sameType: source.source_type === 'photo-question' });
  return questions;
}

function storeDocumentQuestions(source: BankDocument, questions: PracticeQuestion[], limit: number): number {
  if (!bankDocument(source.id)) return 0;
  const insert = db.prepare(
    `INSERT OR IGNORE INTO kid_question_bank(id,child_id,unit_id,knowledge,fingerprint,document_id,question)
     VALUES(?,?,?,?,?,?,?)`,
  );
  const existing = db.prepare(
    `SELECT 1 FROM kid_question_bank b ${BANK_SOURCE_JOINS}
     WHERE b.child_id=? AND b.fingerprint=? AND ${BANK_SUBJECT}=? LIMIT 1`,
  );
  let added = 0;
  for (const raw of questions) {
    if (added >= limit) break;
    const question = repairMathQuestion(raw);
    const knowledge = question?.knowledge?.normalize('NFKC').trim().slice(0, 80);
    if (!question || !knowledge || question.type === 'short' || validatePracticeQuestion(question)) continue;
    const key = fingerprint(question);
    if (existing.get(source.child_id, key, source.subject)) continue;
    const stored = { ...question, knowledge, status: '', userAnswer: '', unitId: source.unit_id };
    added += insert.run(newId(), source.child_id, `doc:${source.id}`, knowledge, key, source.id, JSON.stringify(stored)).changes;
  }
  return added;
}

function readyBankDocuments(childId: string, subject: string): BankDocument[] {
  return db.prepare(
    `SELECT d.id, d.title, d.chunk_count, d.bank_target, d.source_type, k.child_id, k.subject, d.unit_id
     FROM documents d JOIN knowledge_bases k ON k.id=d.kb_id
     JOIN kid_document_bank_jobs j ON j.doc_id=d.id
     WHERE k.child_id=? AND k.subject=? AND ${ELIGIBLE_BANK_DOCUMENT} AND j.status='done' AND d.source_type<>'photo-question'
       AND (d.unit_id='' OR EXISTS(SELECT 1 FROM units u WHERE u.id=d.unit_id AND (u.done=1 OR u.state='now')))
     ORDER BY d.created_at DESC, d.rowid DESC`,
  ).all(childId, subject) as BankDocument[];
}

export function queueBankExpansion(child: ChildRow, subject: string): void {
  const key = refreshKey(child.id, subject);
  if (expansions.get(key)?.status === 'running') return;
  const bank = questionBankSummary(child.id, subject);
  if (!bank.canExpand) throw new HttpError(400, '请先标记已学完或在学单元，或上传可用于出题的学科资料');
  if (bank.fillingMinimum || manualRefreshes.has(key)) throw new HttpError(409, '该学科正在补题，请完成后再扩充');

  const result = { status: 'running', requested: MANUAL_EXPANSION_SIZE, added: 0 } as NonNullable<typeof bank.expansion>;
  expansions.set(key, result);
  void Promise.resolve().then(async () => {
    result.added = await ensureBankMinimum(child, subject, Date.now(), activeCount(child.id, subject) + result.requested);
  }).catch((error) => {
    console.error('[question-bank] expansion failed', error);
  }).finally(() => {
    result.status = result.added >= result.requested ? 'done' : 'partial';
    setTimeout(() => {
      if (expansions.get(key) === result) expansions.delete(key);
    }, 15 * 60_000).unref();
  });
}

export async function ensureBankMinimum(child: ChildRow, subject: string, now = Date.now(), expansionTarget?: number): Promise<number> {
  const active = activeCount(child.id, subject);
  const target = expansionTarget ?? BANK_REFILL_TARGET;
  const remaining = () => Math.max(0, target - activeCount(child.id, subject));
  const pending = db.prepare('SELECT refill_pending FROM kid_question_bank_floor_jobs WHERE child_id=? AND subject=?')
    .get(child.id, subject) as { refill_pending: number } | undefined;
  if (active >= target) {
    if (pending?.refill_pending) {
      db.prepare('UPDATE kid_question_bank_floor_jobs SET refill_pending=0,retry_at=0 WHERE child_id=? AND subject=? AND running=0')
        .run(child.id, subject);
    }
    return 0;
  }
  if (!expansionTarget && active >= BANK_REFILL_THRESHOLD && !pending?.refill_pending) return 0;
  const units = learnedUnits(child.id, subject);
  const docs = readyBankDocuments(child.id, subject);
  if (!units.length && !docs.length) return 0;
  const claim = db.prepare(
    `INSERT INTO kid_question_bank_floor_jobs(child_id,subject,retry_at,running,run_count,refill_pending)
     VALUES(?,?,?,1,1,1)
     ON CONFLICT(child_id,subject) DO UPDATE SET retry_at=excluded.retry_at,running=1,run_count=run_count+1,refill_pending=1
     WHERE kid_question_bank_floor_jobs.retry_at<=? OR (?=1 AND kid_question_bank_floor_jobs.running=0)
     RETURNING run_count`,
  ).get(child.id, subject, now + 20 * 60_000, now, expansionTarget ? 1 : 0) as { run_count: number } | undefined;
  if (!claim) return 0;
  let added = 0;
  try {
    const local = units.filter((unit) => subject === '数学' && arithmeticTopics([unit], '').length);
    const perUnit = Math.ceil(remaining() / Math.max(1, local.length));
    const insertForUnit = db.transaction((unit: UnitView, questions: PracticeQuestion[], cap: number) => {
      if (!learnedUnits(child.id, subject).some((item) => item.id === unit.id)) return 0;
      return storeUnitQuestions(child.id, subject, unit, questions, Math.min(cap, remaining())).added;
    });
    // Spread the initial top-up over learned units before using spare capacity in the more productive units.
    for (const unit of local) {
      if (!remaining()) break;
      added += insertForUnit(unit, localUnitQuestions(unit, subject, Math.max(96, perUnit * 2)), perUnit);
    }
    for (const unit of local) {
      if (!remaining()) break;
      added += insertForUnit(unit, localUnitQuestions(unit, subject, 180), remaining());
    }
    if (!remaining() || !roleTarget('practice')) return added;

    const modelUnits = units.filter((unit) => !local.includes(unit));
    const unitBatchLimit = docs.length ? 4 : 8;
    let empty = 0;
    for (let batch = 0; modelUnits.length && batch < unitBatchLimit && remaining() && empty < 3; batch += 1) {
      const unit = modelUnits[((claim.run_count - 1) * unitBatchLimit + batch) % modelUnits.length];
      let count = 0;
      try {
        const questions = await generateUnitBankQuestions(child, subject, unit, Math.min(14, remaining()));
        count = insertForUnit(unit, questions, remaining());
      } catch (error) {
        console.warn('[question-bank] floor unit batch failed', error instanceof HttpError ? error.status : 'error');
      }
      added += count;
      empty = count > 0 ? 0 : empty + 1;
    }
    const store = db.transaction((source: BankDocument, questions: PracticeQuestion[]) =>
      storeDocumentQuestions(source, questions, remaining()));
    empty = 0;
    for (let batch = 0; docs.length && batch < 5 && remaining() && empty < 2; batch += 1) {
      const cursor = (claim.run_count - 1) * 5 + batch;
      const source = docs[cursor % docs.length];
      let count = 0;
      try {
        const offset = (Math.floor(cursor / docs.length) % Math.ceil(source.chunk_count / 3)) * 3;
        const chunks = db.prepare('SELECT content FROM chunks WHERE doc_id=? ORDER BY idx LIMIT 3 OFFSET ?')
          .all(source.id, offset) as { content: string }[];
        const excerpt = chunks.map((chunk) => chunk.content).join('\n\n').slice(0, 5000).trim();
        if (!excerpt) { empty += 1; continue; }
        const prior = db.prepare('SELECT question FROM kid_question_bank WHERE document_id=? ORDER BY rowid DESC LIMIT 50')
          .all(source.id) as { question: string }[];
        const previous = prior.map((row) => (JSON.parse(row.question) as PracticeQuestion).q.slice(0, 80));
        const questions = await generateDocumentBankBatch(source, Math.min(14, remaining()), excerpt, previous);
        count = store(source, questions);
      } catch (error) {
        console.warn('[question-bank] floor document batch failed', error instanceof HttpError ? error.status : 'error');
      }
      added += count;
      empty = count > 0 ? 0 : empty + 1;
    }
    return added;
  } finally {
    const short = (!expansionTarget || active < BANK_REFILL_THRESHOLD || pending?.refill_pending)
      && activeCount(child.id, subject) < BANK_REFILL_TARGET;
    db.prepare('UPDATE kid_question_bank_floor_jobs SET running=0,retry_at=?,refill_pending=? WHERE child_id=? AND subject=?')
      .run(short ? Date.now() + 10 * 60_000 : 0, short ? 1 : 0, child.id, subject);
  }
}

export function enqueuePhotoQuestionBank(child: ChildRow, subject: string, imageId: string, text: string): void {
  const kbId = ensureStudentKb(child, subject);
  const content = text.trim().slice(0, 4000);
  if (!content) return;
  const id = createHash('sha256').update(JSON.stringify(['photo-question', child.id, subject, imageId, content])).digest('hex');
  db.transaction(() => {
    const result = db.prepare(`INSERT OR IGNORE INTO documents
      (id,kb_id,title,source_type,source_name,char_count,chunk_count,status,allow_citation,bank_generate,bank_target)
      VALUES(?,?,?,'photo-question','拍照问问题',?,1,'ready',1,1,?)`)
      .run(id, kbId, `拍照问问题 · ${content.replace(/\s+/g, ' ').slice(0, 28)}`, content.length, PHOTO_BANK_TARGET);
    if (result.changes) db.prepare('INSERT INTO chunks(doc_id,kb_id,idx,content) VALUES(?,?,0,?)').run(id, kbId, content);
  })();
  enqueueDocumentBank(id);
}

export async function fillDocumentBank(docId: string, generate: DocumentBankGenerator = generateDocumentBankBatch) {
  const source = bankDocument(docId);
  if (!source) return;
  const target = source.bank_target;
  db.prepare('INSERT OR IGNORE INTO kid_document_bank_jobs(doc_id) VALUES(?)').run(docId);
  if (generate === generateDocumentBankBatch && !roleTarget('practice')) {
    db.prepare("UPDATE kid_document_bank_jobs SET status='partial', retry_at=?, error=? WHERE doc_id=? AND status NOT IN ('done','running','failed')")
      .run(Date.now() + 30 * 60_000, '等待配置出题模型', docId);
    return;
  }
  const now = Date.now();
  const claim = db.prepare(
    `UPDATE kid_document_bank_jobs SET status='running', attempts=attempts+1, retry_at=?, error=''
     WHERE doc_id=? AND status IN ('queued','running','partial') AND attempts<? AND retry_at<=?
     RETURNING added,attempts`,
  ).get(now + 10 * 60_000, docId, DOCUMENT_MAX_ATTEMPTS, now) as { added: number; attempts: number } | undefined;
  if (!claim) return;

  const writeProgress = db.prepare("UPDATE kid_document_bank_jobs SET added=?, status=CASE WHEN ?>=? THEN 'done' ELSE status END WHERE doc_id=?");
  const store = db.transaction((questions: PracticeQuestion[], remaining: number) => {
    const count = storeDocumentQuestions(source, questions, remaining);
    const total = target - remaining + count;
    writeProgress.run(total, total, target, docId);
    return count;
  });
  let added = claim.added;
  let reason = '有效题或不重复的题不足，将继续尝试补齐';
  try {
    let emptyBatches = 0;
    const findChunks = db.prepare('SELECT content FROM chunks WHERE doc_id=? ORDER BY idx LIMIT 3 OFFSET ?');
    const priorQuestions = db.prepare('SELECT question FROM kid_question_bank WHERE document_id=? ORDER BY rowid');
    for (let batch = 0; batch < 8 && added < target && emptyBatches < 2; batch += 1) {
      if (!bankDocument(docId)) break;
      const position = ((claim.attempts - 1) * 8 + batch) % Math.ceil(source.chunk_count / 3);
      const parts = findChunks.all(docId, position * 3) as { content: string }[];
      const excerpt = parts.map((part) => part.content).join('\n\n').trim().slice(0, 5000);
      if (!excerpt) break;
      const existing = priorQuestions.all(docId) as { question: string }[];
      const previous = existing.map((item) => (JSON.parse(item.question) as PracticeQuestion).q.slice(0, 80));
      const remaining = target - added;
      const questions = await generate(source, Math.min(DOCUMENT_BATCH, remaining), excerpt, previous);
      const count = store(questions, remaining);
      added += count;
      emptyBatches = count > 0 ? 0 : emptyBatches + 1;
    }
  } catch (error) {
    reason = '出题模型暂未返回足够的有效题';
    console.warn('[question-bank] document batch paused', error instanceof HttpError ? error.status : 'error');
  }
  const complete = added >= target;
  const exhausted = claim.attempts >= DOCUMENT_MAX_ATTEMPTS;
  db.prepare('UPDATE kid_document_bank_jobs SET status=?, retry_at=?, error=? WHERE doc_id=?')
    .run(complete ? 'done' : exhausted ? 'failed' : 'partial', Date.now() + 5 * 60_000,
      complete ? '' : exhausted ? `已保留可用题，当前资料未能生成 ${target} 道有效且不重复的题` : reason, docId);
}

const documentQueue: { id: string; workspace: Workspace | undefined }[] = [];
const queuedDocuments = new Set<string>();
let processingDocuments = false;

export function enqueueDocumentBank(docId: string) {
  if (!bankDocument(docId)) return;
  db.prepare('INSERT OR IGNORE INTO kid_document_bank_jobs(doc_id) VALUES(?)').run(docId);
  const job = db.prepare(
    "SELECT 1 FROM kid_document_bank_jobs WHERE doc_id=? AND status IN ('queued','running','partial') AND attempts<? AND retry_at<=?",
  ).get(docId, DOCUMENT_MAX_ATTEMPTS, Date.now());
  const key = JSON.stringify([workspaceDirectory(), docId]);
  if (!job || queuedDocuments.has(key)) return;
  queuedDocuments.add(key);
  documentQueue.push({ id: docId, workspace: currentWorkspace() });
  void drainDocumentBanks();
}

async function drainDocumentBanks() {
  if (processingDocuments) return;
  processingDocuments = true;
  try {
    while (documentQueue.length) {
      const next = documentQueue.shift()!;
      await runInWorkspace(next.workspace, async () => {
        try { await fillDocumentBank(next.id); }
        catch (error) { console.error('[question-bank] document queue failed', error); }
        finally { queuedDocuments.delete(JSON.stringify([workspaceDirectory(), next.id])); }
      });
    }
  } finally { processingDocuments = false; }
}

function resumeDocumentBanks() {
  try {
    scanDocumentBankJobs();
  } catch (error) {
    console.error('[question-bank] resume document queue failed', error);
  }
}

function scanDocumentBankJobs() {
  const users = rootDb.prepare('SELECT id FROM users WHERE is_admin=0').all() as { id: string }[];
  for (const user of [null, ...users]) {
    const workspace = user ? workspaceForUser({ id: user.id, isAdmin: false }) : undefined;
    runInWorkspace(workspace, () => {
      db.prepare(
        `UPDATE kid_document_bank_jobs SET status='failed', error='任务中断，已保留已通过校验的题'
         WHERE status='running' AND attempts>=? AND retry_at<=?`,
      ).run(DOCUMENT_MAX_ATTEMPTS, Date.now());
      const rows = db.prepare(
        `SELECT d.id FROM documents d JOIN knowledge_bases k ON k.id=d.kb_id
         LEFT JOIN kid_document_bank_jobs j ON j.doc_id=d.id
         WHERE ${ELIGIBLE_BANK_DOCUMENT}
           AND (j.doc_id IS NULL OR (j.status NOT IN ('done','failed') AND j.attempts<? AND j.retry_at<=?))`,
      ).all(DOCUMENT_MAX_ATTEMPTS, Date.now()) as { id: string }[];
      for (const row of rows) enqueueDocumentBank(row.id);
    });
  }
}

let running = false;
export function startQuestionBankSchedule(): void {
  async function tick() {
    if (running) return;
    running = true;
    try {
      const users = rootDb.prepare('SELECT id FROM users WHERE is_admin=0').all() as { id: string }[];
      for (const user of [null, ...users]) {
        const workspace = user ? workspaceForUser({ id: user.id, isAdmin: false }) : undefined;
        await runInWorkspace(workspace, async () => {
          const pairs = db.prepare(`SELECT child_id,subject FROM units WHERE done=1 OR state='now'
            UNION SELECT k.child_id,k.subject FROM knowledge_bases k JOIN documents d ON d.kb_id=k.id
            JOIN kid_document_bank_jobs j ON j.doc_id=d.id WHERE k.kind='student' AND j.status='done'`)
            .all() as { child_id: string; subject: string }[];
          for (const pair of pairs) {
            const child = childById(pair.child_id);
            if (child) {
              await ensureBankMinimum(child, pair.subject);
              await refreshQuestionBank(child, pair.subject);
            }
          }
        });
      }
    } catch (error) {
      console.warn('[question-bank] schedule pass failed', error instanceof Error ? error.name : 'error');
    } finally {
      running = false;
    }
  }
  setTimeout(resumeDocumentBanks, 3_000).unref();
  setInterval(resumeDocumentBanks, 30_000).unref();
  setTimeout(() => void tick(), 60_000).unref();
  setInterval(() => void tick(), 5 * 60_000).unref();
}
