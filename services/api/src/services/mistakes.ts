import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { db, newId, workspaceDirectory } from '../db';
import { HttpError } from '../http';
import { completeJson } from './llm';

/**
 * 错题本：一道错题记录题干、作答、正确答案与解析，并用 mastery / next_review_at
 * 驱动复习闭环。错题可以归属某个知识库（kb_id），练习判错、照片识别都能一键入库。
 */

export type MistakeStatus = 'open' | 'reviewing' | 'mastered';
export const MISTAKE_STATUSES: MistakeStatus[] = ['open', 'reviewing', 'mastered'];

/** 连续答对后的复习间隔（天），答错则清零重来 */
const REVIEW_INTERVALS = [1, 2, 4, 7, 15, 30, 60];

export interface MistakeRecord {
  id: string;
  kb_id: string;
  subject: string;
  topic: string;
  question: string;
  options: string;
  student_answer: string;
  answer: string;
  analysis: string;
  difficulty: number;
  tags: string;
  source: string;
  source_ref: string;
  image: string;
  wrong_count: number;
  review_count: number;
  mastery: number;
  status: string;
  next_review_at: string;
  last_review_at: string;
  created_at: string;
  updated_at: string;
}

export interface Mistake {
  id: string;
  kbId: string;
  kbName: string;
  subject: string;
  topic: string;
  question: string;
  options: string[];
  studentAnswer: string;
  answer: string;
  analysis: string;
  difficulty: number;
  tags: string[];
  source: string;
  sourceRef: string;
  hasImage: boolean;
  wrongCount: number;
  reviewCount: number;
  mastery: number;
  status: MistakeStatus;
  nextReviewAt: string;
  lastReviewAt: string;
  due: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface MistakeInput {
  kbId?: string;
  subject?: string;
  topic?: string;
  question?: string;
  options?: string[];
  studentAnswer?: string;
  answer?: string;
  analysis?: string;
  difficulty?: number;
  tags?: string[];
  source?: string;
  sourceRef?: string;
}

function jsonList(value: string): string[] {
  try {
    const parsed = JSON.parse(value || '[]');
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string' && Boolean(item.trim())).slice(0, 20)
      : [];
  } catch {
    return [];
  }
}

function clampDifficulty(value: unknown): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : 3;
  return Math.min(5, Math.max(1, n));
}

function clampMastery(value: number): number {
  return Math.min(100, Math.max(0, Math.round(value)));
}

/** 与 SQLite datetime('now') 同格式的 UTC 时间串，便于直接字符串比较 */
function stampAt(date: Date): string {
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

export function nowStamp(): string {
  return stampAt(new Date());
}

function plusDays(days: number): string {
  return stampAt(new Date(Date.now() + days * 86_400_000));
}

/** 掌握度推进规则：答对按间隔递进并加满进度，答错清零并次日复习 */
function scheduleAfterReview(row: MistakeRecord, ok: boolean): { mastery: number; reviewCount: number; nextReviewAt: string; status: MistakeStatus } {
  if (ok) {
    const reviewCount = row.review_count + 1;
    const step = Math.min(reviewCount, REVIEW_INTERVALS.length);
    const mastery = clampMastery((reviewCount / REVIEW_INTERVALS.length) * 100);
    const status: MistakeStatus = mastery >= 100 ? 'mastered' : 'reviewing';
    return { mastery, reviewCount, nextReviewAt: plusDays(REVIEW_INTERVALS[step - 1]), status };
  }
  return {
    mastery: clampMastery(Math.min(row.mastery, 20)),
    reviewCount: 0,
    nextReviewAt: plusDays(1),
    status: 'open',
  };
}

function toMistake(row: MistakeRecord): Mistake {
  const now = nowStamp();
  return {
    id: row.id,
    kbId: row.kb_id,
    kbName: '',
    subject: row.subject,
    topic: row.topic,
    question: row.question,
    options: jsonList(row.options),
    studentAnswer: row.student_answer,
    answer: row.answer,
    analysis: row.analysis,
    difficulty: row.difficulty,
    tags: jsonList(row.tags),
    source: row.source,
    sourceRef: row.source_ref,
    hasImage: Boolean(row.image),
    wrongCount: row.wrong_count,
    reviewCount: row.review_count,
    mastery: row.mastery,
    status: (MISTAKE_STATUSES.includes(row.status as MistakeStatus) ? row.status : 'open') as MistakeStatus,
    nextReviewAt: row.next_review_at,
    lastReviewAt: row.last_review_at,
    due: row.status !== 'mastered' && (!row.next_review_at || row.next_review_at <= now),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const SELECT = `SELECT m.*, k.name AS kb_name FROM mistakes m
  LEFT JOIN knowledge_bases k ON k.id = m.kb_id`;

interface ListRow extends MistakeRecord {
  kb_name: string;
}

function toListRow(row: ListRow): Mistake {
  return { ...toMistake(row), kbName: row.kb_name || '' };
}

export interface MistakeFilter {
  kbId?: string;
  status?: MistakeStatus | 'all';
  subject?: string;
  tag?: string;
  query?: string;
  dueOnly?: boolean;
  sort?: 'recent' | 'due' | 'mastery' | 'wrong';
  limit?: number;
  offset?: number;
}

export function listMistakes(filter: MistakeFilter): { items: Mistake[]; total: number } {
  const where: string[] = [];
  const params: unknown[] = [];
  if (filter.kbId) {
    where.push('m.kb_id = ?');
    params.push(filter.kbId);
  }
  if (filter.status && filter.status !== 'all') {
    where.push('m.status = ?');
    params.push(filter.status);
  }
  if (filter.subject) {
    where.push('m.subject = ?');
    params.push(filter.subject);
  }
  if (filter.tag) {
    where.push("m.tags LIKE ?");
    params.push(`%"${filter.tag}"%`);
  }
  if (filter.query?.trim()) {
    where.push('(m.question LIKE ? OR m.analysis LIKE ? OR m.topic LIKE ? OR m.tags LIKE ?)');
    const like = `%${filter.query.trim().slice(0, 60)}%`;
    params.push(like, like, like, like);
  }
  if (filter.dueOnly) {
    where.push("m.status <> 'mastered' AND (m.next_review_at = '' OR m.next_review_at <= ?)");
    params.push(nowStamp());
  }
  const order =
    filter.sort === 'due'
      ? "CASE WHEN m.next_review_at = '' THEN '9999' ELSE m.next_review_at END ASC, m.mastery ASC"
      : filter.sort === 'mastery'
        ? 'm.mastery ASC, m.wrong_count DESC'
        : filter.sort === 'wrong'
          ? 'm.wrong_count DESC, m.updated_at DESC'
          : 'm.updated_at DESC';
  const clause = where.length ? ` WHERE ${where.join(' AND ')}` : '';
  const total = (
    db.prepare(`SELECT COUNT(*) AS n FROM mistakes m${clause}`).get(...params) as { n: number }
  ).n;
  const limit = Math.min(200, Math.max(1, filter.limit ?? 50));
  const offset = Math.max(0, filter.offset ?? 0);
  const rows = db
    .prepare(`${SELECT}${clause} ORDER BY ${order} LIMIT ? OFFSET ?`)
    .all(...params, limit, offset) as ListRow[];
  return { items: rows.map(toListRow), total };
}

export function getMistake(id: string): Mistake {
  const row = db.prepare(`${SELECT} WHERE m.id = ?`).get(id) as ListRow | undefined;
  if (!row) throw new HttpError(404, '错题不存在');
  return toListRow(row);
}

export function mistakeDirectory(): string {
  const directory = path.join(workspaceDirectory(), 'mistakes');
  fs.mkdirSync(directory, { recursive: true });
  return directory;
}

export function mistakeImagePath(id: string, image: string): string {
  return path.join(mistakeDirectory(), `${id}${path.extname(image) || '.jpg'}`);
}

function normalizeQuestion(question: string): string {
  const clean = (question || '').replace(/\r/g, '').trim();
  if (!clean) throw new HttpError(400, '题干不能为空');
  if (clean.length > 6000) throw new HttpError(400, '题干过长（最多 6000 字）');
  return clean;
}

/** 去重键：抹掉空白与常见标点差异，让「同一道题」重复录入时合并为一条 */
function normKey(question: string): string {
  return question.replace(/[\s\u3000]/g, '').replace(/[，。、；：！？,.;:!?'"“”‘’()（）【】\[\]]/g, '').slice(0, 500);
}

export function createMistake(input: MistakeInput): Mistake {
  const question = normalizeQuestion(input.question || '');
  if (input.kbId && !db.prepare('SELECT id FROM knowledge_bases WHERE id = ?').get(input.kbId)) {
    throw new HttpError(400, '知识库不存在');
  }
  const id = newId();
  db.prepare(
    `INSERT INTO mistakes (id, kb_id, subject, topic, question, norm_key, options, student_answer, answer, analysis,
       difficulty, tags, source, source_ref, mastery, status, next_review_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'open', ?)`,
  ).run(
    id,
    input.kbId || '',
    (input.subject || '').trim().slice(0, 40),
    (input.topic || '').trim().slice(0, 80),
    question,
    normKey(question),
    JSON.stringify((input.options || []).map((item) => String(item).slice(0, 400)).filter(Boolean).slice(0, 8)),
    (input.studentAnswer || '').slice(0, 2000),
    (input.answer || '').slice(0, 2000),
    (input.analysis || '').slice(0, 4000),
    clampDifficulty(input.difficulty),
    JSON.stringify(Array.from(new Set((input.tags || []).map((tag) => tag.trim().slice(0, 20)).filter(Boolean))).slice(0, 10)),
    (input.source || 'manual').slice(0, 20),
    (input.sourceRef || '').slice(0, 80),
    nowStamp(),
  );
  return getMistake(id);
}

/** 同一题干在同一个知识库里已存在时累加错次，而不是重复建条目 */
export function recordMistakeOccurrence(input: MistakeInput): { mistake: Mistake; merged: boolean } {
  const question = normalizeQuestion(input.question || '');
  const existing = db
    .prepare('SELECT id FROM mistakes WHERE kb_id = ? AND norm_key = ? ORDER BY created_at DESC LIMIT 1')
    .get(input.kbId || '', normKey(question)) as { id: string } | undefined;
  if (existing) {
    db.prepare(
      `UPDATE mistakes SET wrong_count = wrong_count + 1,
         status = CASE WHEN status = 'mastered' THEN 'reviewing' ELSE status END,
         mastery = 0, next_review_at = ?, last_review_at = ?, student_answer = ?,
         answer = CASE WHEN answer = '' THEN ? ELSE answer END,
         analysis = CASE WHEN analysis = '' THEN ? ELSE analysis END,
         updated_at = datetime('now') WHERE id = ?`,
    ).run(
      nowStamp(),
      nowStamp(),
      (input.studentAnswer || '').slice(0, 2000),
      (input.answer || '').slice(0, 2000),
      (input.analysis || '').slice(0, 4000),
      existing.id,
    );
    return { mistake: getMistake(existing.id), merged: true };
  }
  return { mistake: createMistake(input), merged: false };
}

export function updateMistake(id: string, input: Partial<MistakeInput> & { status?: MistakeStatus }): Mistake {
  const row = db.prepare('SELECT id FROM mistakes WHERE id = ?').get(id) as { id: string } | undefined;
  if (!row) throw new HttpError(404, '错题不存在');
  const sets: string[] = [];
  const params: unknown[] = [];
  const put = (column: string, value: unknown) => {
    sets.push(`${column} = ?`);
    params.push(value);
  };
  if (typeof input.kbId === 'string') {
    if (input.kbId && !db.prepare('SELECT id FROM knowledge_bases WHERE id = ?').get(input.kbId)) {
      throw new HttpError(400, '知识库不存在');
    }
    put('kb_id', input.kbId.trim());
  }
  if (typeof input.subject === 'string') put('subject', input.subject.trim().slice(0, 40));
  if (typeof input.topic === 'string') put('topic', input.topic.trim().slice(0, 80));
  if (typeof input.question === 'string') {
    const question = normalizeQuestion(input.question);
    put('question', question);
    put('norm_key', normKey(question));
  }
  if (Array.isArray(input.options))
    put('options', JSON.stringify(input.options.map((item) => String(item).slice(0, 400)).filter(Boolean).slice(0, 8)));
  if (typeof input.studentAnswer === 'string') put('student_answer', input.studentAnswer.slice(0, 2000));
  if (typeof input.answer === 'string') put('answer', input.answer.slice(0, 2000));
  if (typeof input.analysis === 'string') put('analysis', input.analysis.slice(0, 4000));
  if (typeof input.difficulty === 'number') put('difficulty', clampDifficulty(input.difficulty));
  if (Array.isArray(input.tags))
    put('tags', JSON.stringify(Array.from(new Set(input.tags.map((tag) => tag.trim().slice(0, 20)).filter(Boolean))).slice(0, 10)));
  if (input.status && MISTAKE_STATUSES.includes(input.status)) {
    put('status', input.status);
    if (input.status === 'mastered') {
      put('mastery', 100);
      put('next_review_at', plusDays(REVIEW_INTERVALS[REVIEW_INTERVALS.length - 1]));
    }
  }
  if (!sets.length) return getMistake(id);
  sets.push("updated_at = datetime('now')");
  db.prepare(`UPDATE mistakes SET ${sets.join(', ')} WHERE id = ?`).run(...params, id);
  return getMistake(id);
}

export function deleteMistake(id: string): void {
  const row = db.prepare('SELECT id, image FROM mistakes WHERE id = ?').get(id) as
    | { id: string; image: string }
    | undefined;
  if (!row) throw new HttpError(404, '错题不存在');
  db.prepare('DELETE FROM mistakes WHERE id = ?').run(id);
  db.prepare("DELETE FROM note_links WHERE target_type = 'mistake' AND target_id = ?").run(id);
  if (row.image) fs.rmSync(mistakeImagePath(id, row.image), { force: true });
}

export function reviewMistake(id: string, ok: boolean): Mistake {
  const row = db.prepare('SELECT * FROM mistakes WHERE id = ?').get(id) as MistakeRecord | undefined;
  if (!row) throw new HttpError(404, '错题不存在');
  const next = scheduleAfterReview(row, ok);
  db.prepare(
    `UPDATE mistakes SET mastery = ?, review_count = ?, status = ?, next_review_at = ?,
       wrong_count = wrong_count + ?, last_review_at = ?, updated_at = datetime('now') WHERE id = ?`,
  ).run(next.mastery, next.reviewCount, next.status, next.nextReviewAt, ok ? 0 : 1, nowStamp(), id);
  return getMistake(id);
}

/** 练习出题用的薄弱点：按错次排序，未被练透的优先 */
export function weakMistakes(kbIds: string[], limit = 12): Mistake[] {
  const ph = kbIds.length
    ? `AND (m.kb_id IN (${kbIds.map(() => '?').join(',')}) OR m.kb_id = '')`
    : '';
  const rows = db
    .prepare(
      `SELECT m.*, k.name AS kb_name FROM mistakes m
         LEFT JOIN knowledge_bases k ON k.id = m.kb_id
        WHERE m.status <> 'mastered' ${ph}
        ORDER BY m.wrong_count DESC, m.updated_at DESC LIMIT ?`,
    )
    .all(...kbIds, Math.min(30, Math.max(1, limit))) as ListRow[];
  return rows.map(toListRow);
}

export function dueMistakes(limit = 20): Mistake[] {
  const rows = db
    .prepare(
      `SELECT m.*, k.name AS kb_name FROM mistakes m
         LEFT JOIN knowledge_bases k ON k.id = m.kb_id
        WHERE m.status <> 'mastered' AND (m.next_review_at = '' OR m.next_review_at <= ?)
        ORDER BY CASE WHEN m.next_review_at = '' THEN 0 ELSE 1 END, m.next_review_at ASC, m.mastery ASC
        LIMIT ?`,
    )
    .all(nowStamp(), Math.min(100, Math.max(1, limit))) as ListRow[];
  return rows.map(toListRow);
}

/** 筛选条与顶部统计：按状态/学科/标签聚合，供错题本页和看板复用 */
export function mistakeStats() {
  const byStatus = db
    .prepare('SELECT status, COUNT(*) AS n FROM mistakes GROUP BY status')
    .all() as { status: string; n: number }[];
  const bySubject = db
    .prepare(
      `SELECT subject, COUNT(*) AS n FROM mistakes WHERE subject <> ''
        GROUP BY subject ORDER BY n DESC LIMIT 12`,
    )
    .all() as { subject: string; n: number }[];
  const due = (
    db
      .prepare(
        "SELECT COUNT(*) AS n FROM mistakes WHERE status <> 'mastered' AND (next_review_at = '' OR next_review_at <= ?)",
      )
      .get(nowStamp()) as { n: number }
  ).n;
  const total = (db.prepare('SELECT COUNT(*) AS n FROM mistakes').get() as { n: number }).n;
  const mastered = (
    db.prepare("SELECT COUNT(*) AS n FROM mistakes WHERE status = 'mastered'").get() as { n: number }
  ).n;
  const subjects = Array.from(
    new Set([
      ...bySubject.map((row) => row.subject),
      ...(db.prepare("SELECT DISTINCT subject FROM mistakes WHERE subject <> ''").all() as { subject: string }[]).map((row) => row.subject),
    ]),
  );
  const tags = new Set<string>();
  (db.prepare('SELECT tags FROM mistakes').all() as { tags: string }[]).forEach((row) =>
    jsonList(row.tags).forEach((tag) => tags.add(tag)),
  );
  return {
    total,
    due,
    mastered,
    masteryRate: total ? Math.round((mastered / total) * 100) : 0,
    statuses: MISTAKE_STATUSES.map((status) => ({
      status,
      count: byStatus.find((row) => row.status === status)?.n || 0,
    })),
    subjects: bySubject,
    subjectOptions: subjects,
    tags: Array.from(tags).slice(0, 30),
  };
}

/** 按知识库聚合错题数，知识库列表页据此显示「N 道错题」 */
export function mistakeCountsByKb(): Record<string, number> {
  const rows = db
    .prepare('SELECT kb_id, COUNT(*) AS n FROM mistakes WHERE kb_id <> ? GROUP BY kb_id')
    .all('') as { kb_id: string; n: number }[];
  const map: Record<string, number> = {};
  rows.forEach((row) => {
    map[row.kb_id] = row.n;
  });
  return map;
}

/* ---------------------------- 照片 / 文字录题 ---------------------------- */

/** 保存错题配图（拍照录入用），文件名固定 <id><ext>，与 image 列记录的后缀对应 */
export function saveMistakeImage(id: string, ext: string, buffer: Buffer): Mistake {
  if (!db.prepare('SELECT id FROM mistakes WHERE id = ?').get(id)) throw new HttpError(404, '错题不存在');
  const suffix = (ext || '').startsWith('.') ? ext : ext ? `.${ext}` : '.jpg';
  const name = `${id}${suffix}`;
  fs.writeFileSync(mistakeImagePath(id, name), buffer);
  const previous = (db.prepare('SELECT image FROM mistakes WHERE id = ?').get(id) as { image: string }).image;
  if (previous && previous !== name) {
    try {
      fs.unlinkSync(mistakeImagePath(id, previous));
    } catch {
      // 旧图清理失败不影响主流程
    }
  }
  db.prepare("UPDATE mistakes SET image = ?, updated_at = datetime('now') WHERE id = ?").run(name, id);
  return getMistake(id);
}

export function mistakeImageFile(id: string): string | null {
  const row = db.prepare('SELECT image FROM mistakes WHERE id = ?').get(id) as
    | { image: string }
    | undefined;
  if (!row?.image) return null;
  const file = mistakeImagePath(id, row.image);
  return fs.existsSync(file) ? file : null;
}

const SCAN_SYSTEM = `你是老师的错题录入助手。用户给你一段从作业、试卷或照片里得到的文字，请从中挑出「做错的题」，只输出一个 JSON 对象，不要解释或代码围栏。
JSON 结构必须严格如下：
{
  "mistakes": [
    {
      "subject": "学科，2-6 字，如 数学 / 语文 / 英语",
      "topic": "知识点或题型，10 字内",
      "question": "完整题干（保留原文，包含选项）",
      "options": ["A. …", "B. …"],
      "studentAnswer": "学生的错误作答，看不清就填空字符串",
      "answer": "正确答案",
      "analysis": "一句话讲解错在哪里、怎么做",
      "difficulty": 1到5的整数,
      "tags": ["关键词"]
    }
  ]
}
要求：没有做错痕迹的题目不要输出；不要编造题干；全部中文；确实找不到错题时 mistakes 为空数组。`;

const scannedSchema = z.object({
  mistakes: z
    .array(
      z.object({
        subject: z.string().default(''),
        topic: z.string().default(''),
        question: z.string().default(''),
        options: z.array(z.string()).default([]),
        studentAnswer: z.string().default(''),
        answer: z.string().default(''),
        analysis: z.string().default(''),
        difficulty: z.number().default(3),
        tags: z.array(z.string()).default([]),
      }),
    )
    .default([]),
});

/**
 * 从一段（OCR 或手粘的）文字里提取错题入库。重复题干按去重键合并，只累加错次。
 * 返回逐条结果，便于前端展示「已录入 / 已合并」而不是笼统一句成功。
 */
export async function extractMistakes(
  text: string,
  opts: { kbId?: string; model?: string; signal?: AbortSignal; source?: string } = {},
): Promise<{ items: Mistake[]; merged: number; skipped: number }> {
  const clean = (text || '').trim();
  if (!clean) throw new HttpError(400, '没有可识别的文字，请拍得更清楚一些或直接手动填写');
  const parsed = scannedSchema.parse(
    await completeJson(
      [
        { role: 'system', content: SCAN_SYSTEM },
        { role: 'user', content: `原文如下：\n\n${clean.slice(0, 12000)}` },
      ],
      { maxTokens: 4000, model: opts.model, kind: 'mistake-scan', signal: opts.signal },
    ),
  );
  const items: Mistake[] = [];
  let merged = 0;
  let skipped = 0;
  for (const raw of parsed.mistakes.slice(0, 20)) {
    const question = raw.question.trim();
    if (question.length < 4) {
      skipped += 1;
      continue;
    }
    const result = recordMistakeOccurrence({
      kbId: opts.kbId || '',
      subject: raw.subject,
      topic: raw.topic,
      question,
      options: raw.options,
      studentAnswer: raw.studentAnswer,
      answer: raw.answer,
      analysis: raw.analysis,
      difficulty: raw.difficulty,
      tags: raw.tags,
      source: opts.source || 'scan',
    });
    if (result.merged) merged += 1;
    items.push(result.mistake);
  }
  if (!items.length && skipped) throw new HttpError(422, '没有从这段文字里认出完整的错题，请补充题干后重试');
  return { items, merged, skipped };
}

