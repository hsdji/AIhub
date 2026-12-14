import { db, newId } from '../db';
import { HttpError } from '../http';
import { completeJson } from './llm';
import { studentKbs } from './children';
import {
  MASTERY_MASTERED_AT,
  MASTERY_SAMPLE_SIZE,
  MASTERY_UNRESOLVED_PENALTY,
  MASTERY_WEAK_BELOW,
} from './modelroles';

/**
 * 教材单元进度：一个学科一套单元，回答「学到哪儿了」。
 *
 * 两条来源：
 * - textbook：从孩子自己上传的教材里认出目录，家长勾选确认后才写入（重新识别只补新增，不整表覆盖已练过的记录）；
 * - skeleton：没有教材（或没认出目录）时，按年级常见学习顺序给一套骨架，宁可范围粗一点也不能不能用。
 *
 * 掌握度口径（与学习报告共用）：最近 20 题正确率为主，每道未订正错题扣 2 个百分点，练完即时更新，不做隔天重算。
 */

export type UnitState = 'now' | 'ok' | 'weak' | 'doing' | 'todo';
export type PracticeScope = 'pages' | 'now' | 'weak' | 'mix' | 'mistake' | 'special' | 'bank-exam' | 'bank-practice' | 'bank-review' | 'bank-selected';

export const SCOPE_LABEL: Record<PracticeScope, string> = {
  mix: '已学完 + 正在学',
  now: '当前在学习的',
  mistake: '订正错题',
  weak: '薄弱点',
  special: '专项练习',
  pages: '按页进度（已学完 + 学习中）',
  'bank-exam': '题库试卷',
  'bank-practice': '知识点随机练习',
  'bank-selected': '题库选题练习',
  'bank-review': '待复习练习',
};

export const UNIT_STATE_LABEL: Record<UnitState, string> = {
  now: '在学',
  ok: '已掌握',
  weak: '练得不够',
  doing: '在推进',
  todo: '还没开始',
};

export interface UnitRow {
  id: string;
  child_id: string;
  subject: string;
  name: string;
  order_idx: number;
  state: string;
  mastery: number;
  source: string;
  /** 教材目录识别出来的书名/版次，界面上解释「这套单元是哪来的」 */
  source_label: string;
  confirmed: number;
  attempts: number;
  last_practice_at: string;
  /** 家长手动标「已学完」：不代表掌握度，出题复习范围会带上它 */
  done: number;
  created_at: string;
  updated_at: string;
}

export interface UnitView {
  id: string;
  name: string;
  orderIdx: number;
  state: UnitState;
  stateLabel: string;
  mastery: number;
  source: 'textbook' | 'skeleton';
  sourceLabel: string;
  confirmed: boolean;
  attempts: number;
  openMistakes: number;
  lastPracticeAt: string;
  /** 家长手动标过「已学完」 */
  done: boolean;
}

/* ------------------------------ 年级骨架 ------------------------------ */

const SKELETON: Record<string, Record<string, string[]>> = {
  学前: {
    语文: ['声母与韵母', '整体认读音节', '常用生字（一）', '常用生字（二）', '儿歌与短句'],
    数学: ['数一数与比较多少', '1~5 的认识', '5~10 的认识', '图形与方位', '分类与排序'],
    英语: ['26 个字母', '字母与常见单词', '日常问候', '颜色与数字', '动物与声音'],
  },
  一年级: {
    语文: ['识字（一）', '汉语拼音', '识字（二）', '课文（一）', '课文（二）', '口语交际与看图写话'],
    数学: ['准备课：数一数', '位置', '1~5 的认识和加减法', '认识图形（一）', '6~10 的认识和加减法', '11~20 各数的认识', '认识钟表'],
    英语: ['字母与书写', '问候与自我介绍', '颜色与形状', '数字 1~10', '文具与身体', '动物与食物'],
  },
  二年级: {
    语文: ['识字（一）', '阅读（一）', '识字（二）', '阅读（二）', '阅读（三）', '古诗与童话'],
    数学: ['数据收集与整理', '100 以内的加法与减法', '图形的变化', '表内乘法（一）', '认识人民币', '表内乘法（二）', '分一分与除法', '观察物体'],
    英语: ['字母与语音', '课堂用语', '家庭成员', '衣物与颜色', '食物与水果', '动物与描述'],
  },
  三年级: {
    语文: ['阅读（一）', '古诗与童话', '阅读（二）', '观察与发现', '阅读（三）', '中华传统文化', '寓言与道理'],
    数学: ['时分秒', '万以内的加法和减法（一）', '测量', '万以内的加法和减法（二）', '倍的认识', '多位数乘一位数', '长方形和正方形', '分数的初步认识'],
    英语: ['问候与介绍', '文具与物品', '身体与感觉', '动物与数量', '食物与饮料', '颜色与喜好'],
  },
  四年级: {
    语文: ['自然之美', '观察与提问', '连续观察', '故事与道理', '生活万花筒', '成长故事'],
    数学: ['大数的认识', '公顷和平方千米', '角的度量', '三位数乘两位数', '平行四边形和梯形', '除数是两位数的除法', '统计'],
    英语: ['教室与学校', '书包与文具', '家与房间', '食物', '职业', '方位'],
  },
  五年级: {
    语文: ['童年往事', '阅读与提高', '民间故事', '爱国情怀', '说明文', '读书与写作'],
    数学: ['观察物体', '因数与倍数', '长方体和正方体', '分数的意义和性质', '图形的运动', '分数的加法和减法', '折线统计图'],
    英语: ['日期与星期', '课程与喜好', '天气与季节', '位置与问路', '食物与点餐', '能力与活动'],
  },
  六年级: {
    语文: ['触摸自然', '革命岁月', '童年与小说', '环境与健康', '亲近鲁迅', '艺术与传承'],
    数学: ['分数乘法', '位置与方向', '分数除法', '比', '圆', '百分数', '扇形统计图'],
    英语: ['交通与规则', '问路与地点', '假期计划', '笔友与语言', '职业与梦想', '情绪与健康'],
  },
};

/** 认不出的年级或自由填写的年级（如「三年级二班」）走这套粗排，避免出现「没有单元就出不了题」 */
const GENERIC_SKELETON = ['第 1 段 · 基础认知', '第 2 段 · 重点内容', '第 3 段 · 巩固提高', '第 4 段 · 综合复习'];

export function gradeKey(grade: string): string {
  const value = (grade || '').trim();
  if (/学前|幼儿园|大班|中班/.test(value)) return '学前';
  const match = value.match(/([一二三四五六])年级/) || value.match(/^([1-6])/);
  if (match) {
    const digit = /([1-6])/.exec(match[0])?.[1];
    const han = /[一二三四五六]/.exec(match[0])?.[0];
    const map: Record<string, string> = { 一: '一年级', 二: '二年级', 三: '三年级', 四: '四年级', 五: '五年级', 六: '六年级' };
    if (han && map[han]) return map[han];
    const byDigit: Record<string, string> = { '1': '一年级', '2': '二年级', '3': '三年级', '4': '四年级', '5': '五年级', '6': '六年级' };
    if (digit && byDigit[digit]) return byDigit[digit];
  }
  if (/低|1|2|3/.test(value)) return '二年级';
  return '三年级';
}

/** 这门学科在这个年级的骨架单元；小众学科（科学、硬笔书法等）给通用 4 段 */
export function skeletonUnits(grade: string, subject: string): string[] {
  const band = SKELETON[gradeKey(grade)];
  const list = band?.[subject.trim()];
  return list && list.length ? list : GENERIC_SKELETON;
}

function unitLabel(name: string, index: number): string {
  const clean = name.replace(/\s+/g, '');
  return /^第.单元|^Unit/i.test(clean) ? clean : `第 ${index + 1} 单元 · ${clean}`;
}

/* ------------------------------ 读取 ------------------------------ */

function rowToView(row: UnitRow, openMistakes: number): UnitView {
  const state = (['now', 'ok', 'weak', 'doing', 'todo'].includes(row.state) ? row.state : 'todo') as UnitState;
  return {
    id: row.id,
    name: row.name,
    orderIdx: row.order_idx,
    state,
    stateLabel: UNIT_STATE_LABEL[state],
    mastery: row.mastery,
    source: row.source === 'textbook' ? 'textbook' : 'skeleton',
    sourceLabel: row.source_label || '',
    confirmed: row.confirmed === 1,
    attempts: row.attempts,
    openMistakes,
    lastPracticeAt: row.last_practice_at,
    done: row.done === 1,
  };
}

/** 单元行 → 视图：出题范围只需要名字、掌握度与状态，错题数由调用方按需传 */
export function rowToUnitView(row: UnitRow, openMistakes = 0): UnitView {
  return rowToView(row, openMistakes);
}

function openMistakeCounts(childId: string, subject: string): Map<string, number> {
  const rows = db
    .prepare(
      'SELECT unit_id, COUNT(*) AS n FROM kid_mistakes WHERE child_id = ? AND subject = ? AND resolved = 0 AND unit_id <> ? GROUP BY unit_id',
    )
    .all(childId, subject, '') as { unit_id: string; n: number }[];
  return new Map(rows.map((row) => [row.unit_id, row.n]));
}

export function unitRows(childId: string, subject: string): UnitRow[] {  return db
    .prepare('SELECT * FROM units WHERE child_id = ? AND subject = ? ORDER BY order_idx ASC, created_at ASC')
    .all(childId, subject) as UnitRow[];
}

/** 没有单元记录时按年级骨架补一套，保证「没教材也能出题、也有进度坐标」 */
export function ensureSkeletonUnits(childId: string, subject: string, grade: string): number {
  const existing = (db.prepare('SELECT COUNT(*) AS n FROM units WHERE child_id = ? AND subject = ?').get(childId, subject) as { n: number }).n;
  if (existing) return 0;
  const insert = db.prepare(
    "INSERT INTO units (id, child_id, subject, name, order_idx, state, mastery, source, confirmed) VALUES (?, ?, ?, ?, ?, 'todo', 0, 'skeleton', 0)",
  );
  const names = skeletonUnits(grade, subject);
  db.transaction(() => {
    names.forEach((name, index) => insert.run(newId(), childId, subject, unitLabel(name, index), index));
  })();
  return names.length;
}

export interface UnitOverview {
  subject: string;
  items: UnitView[];
  source: 'textbook' | 'skeleton' | 'none';
  sourceLabel: string;
  confirmed: boolean;
  current: UnitView | null;
  weakest: UnitView | null;
  mastered: number;
  /** 家长标「已学完」的单元数（和练出来的 mastered 分开算） */
  doneCount: number;
  total: number;
  avgMastery: number;
}

export function unitOverview(childId: string, subject: string, grade = ''): UnitOverview {
  if (grade) ensureSkeletonUnits(childId, subject, grade);
  const rows = unitRows(childId, subject);
  const mistakes = openMistakeCounts(childId, subject);
  const items = rows.map((row) => rowToView(row, mistakes.get(row.id) || 0));
  const current = items.find((item) => item.state === 'now')
    || items.find((item) => item.state === 'weak')
    || items.filter((item) => item.state !== 'todo').slice(-1)[0]
    || null;
  const weakest = items
    .filter((item) => item.attempts > 0 && item.state !== 'ok')
    .sort((a, b) => a.mastery - b.mastery)[0]
    || null;
  const attempted = items.filter((item) => item.attempts > 0);
  const avg = attempted.length
    ? Math.round(attempted.reduce((sum, item) => sum + item.mastery, 0) / attempted.length)
    : 0;
  const hasTextbook = items.some((item) => item.source === 'textbook');
  const textbookLabel = items.find((item) => item.sourceLabel)?.sourceLabel || '';
  return {
    subject,
    items,
    source: items.length ? (hasTextbook ? 'textbook' : 'skeleton') : 'none',
    sourceLabel: items.length
      ? hasTextbook
        ? textbookLabel
          ? `${textbookLabel} · 家长已确认`
          : '教材目录识别 · 家长已确认'
        : '年级常见学习顺序（没有教材时的兜底）'
      : '还没有单元，传教材点「识别目录」或直接按年级骨架生成',
    confirmed: items.some((item) => item.confirmed),
    current,
    weakest,
    mastered: items.filter((item) => item.state === 'ok').length,
    doneCount: items.filter((item) => item.done).length,
    total: items.length,
    avgMastery: avg,
  };
}

/** 出题范围用的单元集合 */
export function scopeUnits(childId: string, subject: string, scope: PracticeScope, grade = ''): UnitView[] {
  const { items } = unitOverview(childId, subject, grade);
  if (scope === 'mistake' || scope === 'special') return [];
  const current = items.filter((item) => item.state === 'now');
  if (scope === 'now') return current;
  if (scope === 'weak') {
    return items
      .filter((item) => item.openMistakes > 0 || (item.attempts > 0 && item.mastery < 75))
      .sort((a, b) => a.mastery - b.mastery || b.openMistakes - a.openMistakes);
  }
  return [...current, ...items.filter((item) => item.done && item.state !== 'now')];
}

/** 当前在学单元名（讲题与出题的范围标签都用它） */
export function currentUnitName(childId: string, subject: string, grade = ''): string {
  return unitOverview(childId, subject, grade).current?.name || '';
}

/* ------------------------------ 写入 ------------------------------ */

/** 家长手输一个单元（「这周错的那类」这种标签也算），排在最后，来源标 manual */
export function addUnit(childId: string, subject: string, name: string, grade = ''): UnitView {
  const clean = (name || '').replace(/\s+/g, '').slice(0, 40);
  if (!clean) throw new HttpError(400, '单元名称不能为空');
  ensureSkeletonUnits(childId, subject, grade);
  if (db.prepare('SELECT 1 FROM units WHERE child_id = ? AND subject = ? AND name = ?').get(childId, subject, clean)) {
    throw new HttpError(409, `已经有「${clean}」这个单元了`);
  }
  const next = db
    .prepare('SELECT COALESCE(MAX(order_idx), -1) + 1 AS n FROM units WHERE child_id = ? AND subject = ?')
    .get(childId, subject) as { n: number };
  const id = newId();
  db.prepare(
    `INSERT INTO units (id, child_id, subject, name, order_idx, state, mastery, source, source_label, confirmed)
     VALUES (?, ?, ?, ?, ?, 'todo', 0, 'manual', '', 1)`,
  ).run(id, childId, subject, clean, next.n);
  return rowToView(unitRowById(id)!, 0);
}

/** 改单元的学习顺序：只在同一学科内排，界面上拖一下或点「前移/后移」 */
export function reorderUnits(childId: string, subject: string, names: string[]): UnitView[] {
  const list = names.map((name) => (name || '').replace(/\s+/g, '')).filter(Boolean);
  if (!list.length) throw new HttpError(400, '没有可排序的单元');
  const update = db.prepare("UPDATE units SET order_idx = ?, updated_at = datetime('now') WHERE child_id = ? AND subject = ? AND name = ?");
  db.transaction(() => {
    list.forEach((name, index) => update.run(index, childId, subject, name));
  })();
  const mistakes = openMistakeCounts(childId, subject);
  return unitRows(childId, subject).map((row) => rowToView(row, mistakes.get(row.id) || 0));
}

export function renameUnit(childId: string, unitId: string, name: string): UnitView {
  const clean = (name || '').replace(/\s+/g, '').slice(0, 40);
  if (!clean) throw new HttpError(400, '单元名称不能为空');
  const row = db.prepare('SELECT * FROM units WHERE id = ? AND child_id = ?').get(unitId, childId) as UnitRow | undefined;
  if (!row) throw new HttpError(404, '这个单元不存在');
  if (db.prepare('SELECT 1 FROM units WHERE child_id = ? AND subject = ? AND name = ? AND id <> ?').get(childId, row.subject, clean, unitId)) {
    throw new HttpError(409, `已经有「${clean}」这个单元了`);
  }
  db.prepare("UPDATE units SET name = ?, updated_at = datetime('now') WHERE id = ?").run(clean, unitId);
  return rowToView(unitRowById(unitId)!, openMistakeCounts(childId, row.subject).get(unitId) || 0);
}

export function unitRowById(id: string): UnitRow | undefined {
  return db.prepare('SELECT * FROM units WHERE id = ?').get(id) as UnitRow | undefined;
}

/**
 * 材料/错题挂单元时的校验：单元必须属于这个资料库对应的「孩子 × 学科」。
 * 传空就是「不挂」——不挂的材料照常参与讲解，只是不进单元统计。
 */
export function unitIdForKb(kbId: string, unitId: string): string {
  const clean = (unitId || '').trim().slice(0, 64);
  if (!clean) return '';
  const kb = db
    .prepare("SELECT child_id, subject, kind FROM knowledge_bases WHERE id = ?")
    .get(kbId) as { child_id: string; subject: string; kind: string } | undefined;
  if (!kb) throw new HttpError(404, '资料库不存在');
  if (kb.kind !== 'student') throw new HttpError(400, '只有孩子学科资料库里的材料能挂单元');
  const row = unitRowById(clean);
  if (!row || row.child_id !== kb.child_id || row.subject !== kb.subject) {
    throw new HttpError(400, '这个单元不属于当前学科，先在「单元进度」里建好再选');
  }
  return row.id;
}

/** 家长手输错题时也可以指定单元：只按孩子校验，学科以错题自己为准 */
export function unitIdForChild(childId: string, subject: string, unitId: string): string {
  const clean = (unitId || '').trim().slice(0, 64);
  if (!clean) return '';
  const row = unitRowById(clean);
  if (!row || row.child_id !== childId) throw new HttpError(400, '这个单元不存在');
  if (subject && row.subject !== subject.trim()) {
    throw new HttpError(400, `「${row.name}」是${row.subject}的单元，和这条记录的学科不一致`);
  }
  return row.id;
}

/** 删除单元：只是不再算进出题范围，练习与错题记录保留（v1 不做「并入某单元」） */
export function deleteUnit(childId: string, unitId: string): void {
  const row = db.prepare('SELECT * FROM units WHERE id = ? AND child_id = ?').get(unitId, childId) as UnitRow | undefined;
  if (!row) throw new HttpError(404, '这个单元不存在');
  db.transaction(() => {
    db.prepare("UPDATE documents SET unit_id = '' WHERE unit_id = ?").run(unitId);
    db.prepare("UPDATE kid_mistakes SET unit_id = '' WHERE unit_id = ?").run(unitId);
    db.prepare('DELETE FROM units WHERE id = ?').run(unitId);
  })();
}

/**
 * 家长手动标「已学完」/ 取消：done 只影响出题复习范围，不覆盖掌握度。
 * 把正在学的单元标成已学完时，顺手把「在学」挪到下一课（按课本顺序往后找，找不到就回最早没学完的那课），
 * 这样出题时「正在学」不会停在一节已经学完的课上。
 */
export function setUnitDone(childId: string, unitId: string, done: boolean): { advancedTo: string } {
  const row = db.prepare('SELECT * FROM units WHERE id = ? AND child_id = ?').get(unitId, childId) as UnitRow | undefined;
  if (!row) throw new HttpError(404, '这个单元不存在');
  db.prepare("UPDATE units SET done = ?, updated_at = datetime('now') WHERE id = ?").run(done ? 1 : 0, unitId);
  if (!done || row.state !== 'now') return { advancedTo: '' };
  const next = db
    .prepare(
      `SELECT * FROM units
        WHERE child_id = ? AND subject = ? AND id <> ? AND done = 0
        ORDER BY CASE WHEN order_idx > ? THEN 0 ELSE 1 END, order_idx ASC
        LIMIT 1`,
    )
    .get(childId, row.subject, unitId, row.order_idx) as UnitRow | undefined;
  if (!next) return { advancedTo: '' };
  setCurrentUnit(childId, next.id);
  return { advancedTo: next.name };
}

/** 指定在学单元：一个学科同时只有一个在学，其余按掌握度重新归档 */
export function setCurrentUnit(childId: string, unitId: string): void {
  const row = db.prepare('SELECT * FROM units WHERE id = ? AND child_id = ?').get(unitId, childId) as UnitRow | undefined;
  if (!row) throw new HttpError(404, '这个单元不存在');
  db.transaction(() => {
    db.prepare("UPDATE units SET state = 'now', updated_at = datetime('now') WHERE id = ?").run(unitId);
    db.prepare(
      `UPDATE units SET state = CASE
          WHEN mastery >= ? AND attempts > 0 THEN 'ok'
          WHEN attempts > 0 THEN 'doing'
          ELSE 'todo' END, updated_at = datetime('now')
        WHERE child_id = ? AND subject = ? AND id <> ?`,
    ).run(MASTERY_MASTERED_AT, childId, row.subject, unitId);
    db.prepare(
      "UPDATE units SET state = 'weak', updated_at = datetime('now') WHERE child_id = ? AND subject = ? AND id <> ? AND attempts > 0 AND mastery < ?",
    ).run(childId, row.subject, unitId, MASTERY_WEAK_BELOW);
  })();
}

export interface CandidateUnit {
  name: string;
  order: number;
  keep: boolean;
  reason: string;
}

export interface ScanResult {
  subject: string;
  items: CandidateUnit[];
  sourceLabel: string;
  docTitles: string[];
  documentId?: string;
  note: string;
  existing: number;
}

const SKIP_HINT = /(总复习|复习与检测|附录|后记|封面|封底|目录|致小朋友|家长的话|参考答案)/;

/**
 * 从孩子上传的材料里认目录：只读原文分块，不走向量，家长确认前一个字都不写库。
 * 返回候选清单（默认勾掉总复习/附录这类），由界面点「就用这版」才调 applyUnits。
 */
export async function scanTextbookUnits(
  childId: string,
  childName: string,
  subject: string,
  docIds: string[] = [],
): Promise<ScanResult> {
  const kb = studentKbs(childId, subject)[0];
  if (!kb) throw new HttpError(400, `「${subject}」还没有资料库，先上传教材或练习册再识别目录`);
  const docs = (
    docIds.length
      ? db
          .prepare(
            `SELECT id, title, material_type FROM documents
              WHERE kb_id = ? AND id IN (${docIds.map(() => '?').join(',')}) AND media_kind = ''`,
          )
          .all(kb.id, ...docIds)
      : db
          .prepare(
            "SELECT id, title, material_type FROM documents WHERE kb_id = ? AND media_kind = '' AND status = 'ready' ORDER BY created_at DESC LIMIT 5",
          )
          .all(kb.id)
  ) as { id: string; title: string; material_type: string }[];
  if (!docs.length) throw new HttpError(400, '这个学科还没有可识别的文字材料（音视频不参与目录识别）');

  const excerpts: string[] = [];
  docs.forEach((doc) => {
    const chunks = db
      .prepare('SELECT content FROM chunks WHERE doc_id = ? ORDER BY idx ASC LIMIT 8')
      .all(doc.id) as { content: string }[];
    const text = chunks.map((chunk) => chunk.content).join('\n').replace(/\s+\n/g, '\n').slice(0, 2600);
    if (text.trim()) excerpts.push(`【${doc.title}】\n${text}`);
  });
  if (!excerpts.length) throw new HttpError(400, '这些材料里没读到正文，先确认已入库再试一次');

  const prompt = [
    `下面是 ${childName} 的「${subject}」教材或练习册开头几页原文。请认出这本书的单元目录。`,
    '要求：',
    '1. 只列真正的单元/章节标题，按书里的先后顺序；单元名保留书里的写法，不要加页码。',
    '2. 认不出目录时 units 返回空数组，并在 note 里说明原因，不要编造。',
    '3. source_label 写「书名 · 出版社或版次（若原文里有）」，没有就只写书名。',
    '',
    excerpts.join('\n\n---\n\n').slice(0, 9000),
    '',
    '只输出 JSON：{"units":["第一单元 xxx","第二单元 xxx"],"source_label":"…","note":"…"}',
  ].join('\n');

  let units: string[] = [];
  let sourceLabel = '';
  let note = '';
  try {
    const parsed = (await completeJson(
      [
        { role: 'system', content: '你只输出严格 JSON，字段齐全，不输出解释文字。' },
        { role: 'user', content: prompt },
      ],
      { temperature: 0.1, maxTokens: 1200, kind: 'kid-unit-scan', role: 'practice' },
    )) as { units?: unknown; source_label?: unknown; note?: unknown };
    units = Array.isArray(parsed.units)
      ? parsed.units.map((item) => String(item).replace(/\s+/g, '').slice(0, 40)).filter(Boolean)
      : [];
    sourceLabel = String(parsed.source_label || '').trim().slice(0, 60);
    note = String(parsed.note || '').trim().slice(0, 120);
  } catch (err) {
    throw new HttpError(502, err instanceof Error ? `目录识别失败：${err.message}` : '目录识别失败，请稍后再试');
  }
  if (!units.length) {
    return {
      subject,
      items: [],
      sourceLabel: sourceLabel || docs.map((doc) => doc.title).join('、').slice(0, 60),
      docTitles: docs.map((doc) => doc.title),
    documentId: docs.length === 1 ? docs[0].id : undefined,
      note: note || '没有从这些材料里认出目录，可能是扫描件或目录页不在开头。可以先按年级骨架出题。',
      existing: unitRows(childId, subject).length,
    };
  }

  const seen = new Set<string>();
  const items: CandidateUnit[] = [];
  units.forEach((name, index) => {
    if (seen.has(name)) return;
    seen.add(name);
    const skip = SKIP_HINT.test(name);
    items.push({ name, order: index, keep: !skip, reason: skip ? '看着不像单元（复习、附录一类）' : '' });
  });
  return {
    subject,
    items,
    sourceLabel: sourceLabel || docs.map((doc) => doc.title).join('、').slice(0, 60),
    docTitles: docs.map((doc) => doc.title),
    documentId: docs.length === 1 ? docs[0].id : undefined,
    note: note || `认出 ${items.length} 项，勾选后点「就用这版」才写入；不勾选的一律不采用。`,
    existing: unitRows(childId, subject).length,
  };
}

/**
 * 采用家长确认过的目录：同名单元保留原记录（掌握度、练习次数都不丢），
 * 新增的按顺序插入，清单里没有的删掉（对应练习与错题记录保留，只是不再算进范围）。
 */
export function applyUnits(
  childId: string,
  subject: string,
  payload: { items: { name: string; order?: number }[]; current?: string; sourceLabel?: string; documentId?: string },
): { added: number; kept: number; removed: number; currentUnit: string } {
  const picked = (payload.items || [])
    .map((item) => ({ name: (item.name || '').replace(/\s+/g, '').slice(0, 40), order: item.order }))
    .filter((item) => item.name);
  if (!picked.length) throw new HttpError(400, '至少要保留一个单元，否则出题没有范围');
  if (picked.length > 40) throw new HttpError(400, '一次最多采用 40 个单元，先精简一下');

  const existing = new Map(unitRows(childId, subject).map((row) => [row.name, row]));
  const wanted = new Set(picked.map((item) => item.name));
  const label = (payload.sourceLabel || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  const insert = db.prepare(
    "INSERT INTO units (id, child_id, subject, name, order_idx, state, mastery, source, source_label, confirmed) VALUES (?, ?, ?, ?, ?, 'todo', 0, 'textbook', ?, 1)",
  );
  const touch = db.prepare(
    "UPDATE units SET order_idx = ?, source = 'textbook', source_label = ?, confirmed = 1, updated_at = datetime('now') WHERE id = ?",
  );
  let added = 0;
  let kept = 0;
  let removed = 0;
  let currentUnit = '';
  db.transaction(() => {
    picked.forEach((item, index) => {
      const row = existing.get(item.name);
      if (row) {
        touch.run(index, label, row.id);
        kept += 1;
      } else {
        insert.run(newId(), childId, subject, item.name, index, label);
        added += 1;
      }
    });
    // 清单里没有的单元不再算进出题范围；它名下的练习与错题记录保留，只是脱钩
    const shared = payload.documentId
      ? new Set((db.prepare('SELECT DISTINCT unit_id FROM document_units WHERE doc_id <> ?')
          .all(payload.documentId) as { unit_id: string }[]).map((row) => row.unit_id))
      : new Set<string>();
    const gone = unitRows(childId, subject).filter((row) => !wanted.has(row.name) && !shared.has(row.id));
    gone.forEach((row) => {
      db.prepare("UPDATE documents SET unit_id = '' WHERE unit_id = ?").run(row.id);
      db.prepare("UPDATE kid_mistakes SET unit_id = '' WHERE unit_id = ?").run(row.id);
      db.prepare('DELETE FROM units WHERE id = ?').run(row.id);
    });
    removed = gone.length;
    const currentName = (payload.current || '').replace(/\s+/g, '');
    const targetName = wanted.has(currentName)
      ? currentName
      : unitRows(childId, subject).find((row) => row.state === 'now' && wanted.has(row.name))?.name || picked[0].name;
    const hit = db
      .prepare('SELECT * FROM units WHERE child_id = ? AND subject = ? AND name = ?')
      .get(childId, subject, targetName) as UnitRow | undefined;
    if (hit) setCurrentUnit(childId, hit.id);
    // 旧版骨架单元没有来源标签，采用教材目录后统一补上，界面上才说得清这套单元是哪本书
    db
      .prepare(
        "UPDATE units SET source_label = CASE WHEN source_label = '' THEN ? ELSE source_label END WHERE child_id = ? AND subject = ?",
      )
      .run(label, childId, subject);
    currentUnit = hit?.name || picked[0].name;
  })();
  return { added, kept, removed, currentUnit };
}

/* ------------------------------ 掌握度 ------------------------------ */

export interface PracticeSample {
  status: string;
  unitId: string;
  knowledge: string;
}

/** 这个孩子这个学科最近做过的题（按练习批次倒序，最多取 40 批） */
function recentSamples(childId: string, subject: string, unitId: string): PracticeSample[] {
  const rows = db
    .prepare(
      'SELECT questions FROM kid_practices WHERE child_id = ? AND subject = ? AND unit_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 40',
    )
    .all(childId, subject, unitId) as { questions: string }[];
  const samples: PracticeSample[] = [];
  rows.forEach((row) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(row.questions || '[]');
    } catch {
      return;
    }
    if (!Array.isArray(parsed)) return;
    parsed.forEach((item) => {
      const q = item as { status?: string; unitId?: string; knowledge?: string };
      if (q.status === 'right' || q.status === 'wrong') {
        samples.push({ status: q.status, unitId, knowledge: q.knowledge || '' });
      }
    });
  });
  return samples.slice(0, MASTERY_SAMPLE_SIZE);
}

/**
 * 单元掌握度：最近 20 题正确率 − 未订正错题 × 2 个百分点，取 0~100。
 * 没练过就是 0，状态标「还没开始」，不会被误算成薄弱。
 */
export function recomputeUnit(childId: string, unitId: string): { mastery: number; state: UnitState } {
  const row = unitRowById(unitId);
  if (!row || row.child_id !== childId) throw new HttpError(404, '这个单元不存在');
  const samples = recentSamples(childId, row.subject, unitId);
  const openMistakes = (
    db.prepare('SELECT COUNT(*) AS n FROM kid_mistakes WHERE child_id = ? AND unit_id = ? AND resolved = 0').get(childId, unitId) as { n: number }
  ).n;
  const correct = samples.filter((item) => item.status === 'right').length;
  let mastery = 0;
  if (samples.length) {
    const accuracy = (correct / samples.length) * 100;
    mastery = Math.max(0, Math.min(100, Math.round(accuracy - openMistakes * MASTERY_UNRESOLVED_PENALTY)));
  }
  let state: UnitState = 'todo';
  if (row.state === 'now') state = 'now';
  else if (!samples.length) state = 'todo';
  else if (mastery >= MASTERY_MASTERED_AT) state = 'ok';
  else if (mastery < MASTERY_WEAK_BELOW) state = 'weak';
  else state = 'doing';
  db.prepare("UPDATE units SET mastery = ?, state = ?, updated_at = datetime('now') WHERE id = ?").run(mastery, state, unitId);
  return { mastery, state };
}

/** 一组练习打完（或错题被订正）后调用：更新统计并即时重算掌握度 */
export function noteUnitPractice(childId: string, unitId: string): void {
  const row = unitRowById(unitId);
  if (!row || row.child_id !== childId) return;
  db.prepare(
    `UPDATE units SET attempts = attempts + 1, last_practice_at = datetime('now') WHERE id = ?`,
  ).run(unitId);
  recomputeUnit(childId, unitId);
}

/** 批量重算（错题订正、改名后调用），只算有记录的单元 */
export function recomputeSubjectUnits(childId: string, subject: string): void {
  unitRows(childId, subject).forEach((row) => recomputeUnit(childId, row.id));
}

/**
 * 学习报告里的「学到哪儿了」：单元进度与知识点掌握度是两个口径，这里只出前者。
 * 只读：不铺年级骨架，否则被删掉的学科只要还留在报告统计里，就会被写回一批孤儿单元。
 */
export function unitProgressForReport(childId: string, subject: string) {
  const overview = unitOverview(childId, subject, '');
  return {
    subject,
    source: overview.source,
    sourceLabel: overview.sourceLabel,
    current: overview.current ? { name: overview.current.name, mastery: overview.current.mastery } : null,
    mastered: overview.mastered,
    total: overview.total,
    avgMastery: overview.avgMastery,
    weakest: overview.weakest ? { name: overview.weakest.name, mastery: overview.weakest.mastery, openMistakes: overview.weakest.openMistakes } : null,
    items: overview.items.map((item) => ({
      name: item.name,
      state: item.state,
      stateLabel: item.stateLabel,
      mastery: item.mastery,
      attempts: item.attempts,
      openMistakes: item.openMistakes,
    })),
  };
}
