import { db, newId } from '../db';

/** 问作业动画讲解：只做确定能讲清楚的几类题，识别不到就不出动画按钮 */
export type AnimTpl = 'make10' | 'break10' | 'mul' | 'pairsum';

export interface PairSumNode {
  label: string;
  value: number;
}

export type AnimSpec =
  | { tpl: 'make10'; a: number; b: number }
  | { tpl: 'break10'; total: number; minus: number }
  | { tpl: 'mul'; a: number; b: number }
  | {
      tpl: 'pairsum';
      nodes: PairSumNode[];
      pairs: { topLeft: number; topRight: number; bottom: number };
      total: number;
    };

export const ANIM_TPL_LABEL: Record<AnimTpl, string> = {
  make10: '凑十法',
  break10: '破十法',
  mul: '乘法阵列',
  pairsum: '两两和',
};

export const ANIM_TPLS = Object.keys(ANIM_TPL_LABEL) as AnimTpl[];

function normalize(text: string): string {
  return text
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/[＋]/g, '+')
    .replace(/[－—–−]/g, '-')
    .replace(/[×✕✖＊*]/g, '×')
    .replace(/[＝]/g, '=')
    .replace(/／/g, '/');
}

function compactOf(text: string): string {
  return normalize(text).replace(/\s+/g, '').toLowerCase();
}

/** 三个字母两两相加：a+b=15、b+c=12、a+c=13 → 求 a/b/c */
function detectPairSum(compact: string): AnimSpec | null {
  const pairs = new Map<string, number>();
  const letters = new Set<string>();
  const eq = /([a-z])\+([a-z])=(\d{1,3})/g;
  let match: RegExpExecArray | null;
  while ((match = eq.exec(compact))) {
    const [, left, right, raw] = match;
    if (left === right) continue;
    const sum = Number(raw);
    if (!Number.isInteger(sum) || sum <= 0 || sum > 999) continue;
    const key = [left, right].sort().join('');
    if (pairs.has(key) && pairs.get(key) !== sum) continue;
    pairs.set(key, sum);
    letters.add(left);
    letters.add(right);
  }
  if (letters.size < 3 || pairs.size < 3) return null;

  const list = Array.from(letters).sort();
  // 三个字母里任取一个当顶点，另外两个按字母序当左右底角
  for (const top of list) {
    const rest = list.filter((item) => item !== top);
    if (rest.length !== 2) continue;
    const [left, right] = rest;
    const pairOf = (x: string, y: string) => pairs.get([x, y].sort().join(''));
    const topLeft = pairOf(top, left);
    const topRight = pairOf(top, right);
    const bottom = pairOf(left, right);
    if (topLeft === undefined || topRight === undefined || bottom === undefined) continue;
    if ((topLeft + topRight + bottom) % 2 !== 0) continue;
    const total = (topLeft + topRight + bottom) / 2;
    const values = [total - bottom, total - topRight, total - topLeft];
    if (values.some((value) => !Number.isInteger(value) || value <= 0)) continue;
    return {
      tpl: 'pairsum',
      nodes: [
        { label: top, value: values[0] },
        { label: left, value: values[1] },
        { label: right, value: values[2] },
      ],
      pairs: { topLeft, topRight, bottom },
      total,
    };
  }
  return null;
}

/** 显式算式：4×3、13-5、8+5；字母两两和优先，避免把 a+b=15 当成加法动画 */
function detectExplicit(compact: string): AnimSpec | null {
  const mul = compact.match(/(?:^|[^\d])([2-9])[×x]([2-9])(?![\d])/);
  if (mul) return { tpl: 'mul', a: Number(mul[1]), b: Number(mul[2]) };

  const sub = /(?:^|[^\d])(1[0-9])-([1-9])(?![\d])/g;
  let match: RegExpExecArray | null;
  while ((match = sub.exec(compact))) {
    const total = Number(match[1]);
    const minus = Number(match[2]);
    if (total % 10 < minus) return { tpl: 'break10', total, minus };
  }

  const add = /(?:^|[^\d])([1-9])\+([1-9])(?![\d])/g;
  while ((match = add.exec(compact))) {
    const a = Number(match[1]);
    const b = Number(match[2]);
    if (a + b > 10) return { tpl: 'make10', a, b };
  }
  return null;
}

const ADD_WORDS = /(一共|总共|又给|又买|又来了|又来了|合起来|相加|多少[颗支本个张只条件道])/;
const SUB_WORDS = /(还剩|剩下|吃了|用掉|拿走|送给|借走|少了|吃掉)/;

/** 去掉题号、年级、范围内这类“不是数量的数字”，避免把第 3 题当成加数 */
function stripNoise(compact: string): string {
  return compact
    .replace(/第\d{1,3}题/g, '')
    .replace(/^\d{1,2}[.、:：)]/, '')
    .replace(/[1-6]年级/g, '')
    .replace(/20以内|100以内/g, '');
}

function numbersIn(text: string): number[] {
  const found = text.match(/\d+/g) || [];
  return found.map(Number);
}

/** 低年级应用题：只在“两个数 + 关键词”都对得上时才套模板，宁可不出也不乱出 */
function detectWordProblem(compact: string): AnimSpec | null {
  const cleaned = stripNoise(compact);
  const nums = numbersIn(cleaned);
  const small = Array.from(new Set(nums.filter((n) => n >= 1 && n <= 9)));

  if (SUB_WORDS.test(cleaned)) {
    const totals = nums.filter((n) => n >= 11 && n <= 18);
    if (totals.length === 1 && small.length === 1) {
      const total = totals[0];
      const minus = small[0];
      if (total % 10 < minus) return { tpl: 'break10', total, minus };
    }
  }

  if (ADD_WORDS.test(cleaned) && small.length === 2) {
    const [a, b] = small;
    if (a + b > 10 && a + b <= 18) return { tpl: 'make10', a, b };
  }
  return null;
}

/**
 * 从题目文本（含照片识别文字）猜一个动画模板。
 * 只覆盖首批四类：凑十法、破十法、乘法阵列、两两和；识别不到返回 null。
 */
export function detectAnim(...texts: (string | undefined | null)[]): AnimSpec | null {
  const raw = texts.filter((text): text is string => Boolean(text && text.trim())).join('\n');
  if (!raw.trim()) return null;
  const compact = compactOf(raw);
  return detectPairSum(compact) || detectExplicit(compact) || detectWordProblem(compact);
}

/** 记录一次“看完了讲解主体”的观看，报告里按孩子汇总；每次打开最多记一次由前端保证 */
export function recordAnimView(input: {
  childId: string;
  sessionId?: string;
  messageId?: string;
  tpl: AnimTpl;
}): void {
  db.prepare(
    `INSERT INTO kid_anim_views (id, child_id, session_id, message_id, tpl)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(newId(), input.childId, input.sessionId || '', input.messageId || '', input.tpl);
}

/** 校验这条动画属于该孩子的某次讲题，防止前端乱传 id */
export function animMessageBelongsToChild(messageId: string, childId: string): boolean {
  const row = db
    .prepare(
      `SELECT m.id FROM tutor_messages m
         JOIN tutor_sessions s ON s.id = m.session_id
        WHERE m.id = ? AND s.child_id = ? AND m.role = 'assistant'`,
    )
    .get(messageId, childId) as { id: string } | undefined;
  return Boolean(row);
}