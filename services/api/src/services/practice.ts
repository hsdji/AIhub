import { z } from 'zod';
import { db, newId } from '../db';
import { HttpError } from '../http';
import { completeJson } from './llm';
import { dueMistakes, recordMistakeOccurrence, weakMistakes, type Mistake } from './mistakes';
import { retrieveChunks } from './rag';
import { saveExportPdf } from './exports';
import { renderMarkdownPdf } from './pdf';

/**
 * 针对性练习：把知识库检索到的资料 + 错题本的薄弱点一起交给模型出题，
 * 交卷后自动判分，答错的题回写错题本，形成「学 → 练 → 错 → 再学」闭环。
 */

export const QUESTION_TYPES = ['choice', 'multi', 'fill', 'judge', 'short'] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];

const TYPE_LABEL: Record<QuestionType, string> = {
  choice: '单选题',
  multi: '多选题',
  fill: '填空题',
  judge: '判断题',
  short: '简答题',
};

export interface PracticeQuestion {
  id: string;
  setId: string;
  idx: number;
  type: QuestionType;
  stem: string;
  options: string[];
  answer: string;
  analysis: string;
  knowledge: string;
  difficulty: number;
  mistakeId: string;
  answered: string;
  /** -1 未判定 / 0 错 / 1 对；简答题交卷后由用户手动确认 */
  isCorrect: number;
}

export interface PracticeSet {
  id: string;
  title: string;
  kbIds: string[];
  stage: string;
  focus: string;
  summary: string;
  source: string;
  questionCount: number;
  score: number;
  correctCount: number;
  answeredCount: number;
  status: string;
  error: string;
  createdAt: string;
  updatedAt: string;
  questions: PracticeQuestion[];
}

interface SetRow {
  id: string;
  title: string;
  kb_ids: string;
  stage: string;
  focus: string;
  summary: string;
  source: string;
  question_count: number;
  score: number;
  correct_count: number;
  answered_count: number;
  status: string;
  error: string;
  created_at: string;
  updated_at: string;
}

interface QuestionRow {
  id: string;
  set_id: string;
  idx: number;
  type: string;
  stem: string;
  options: string;
  answer: string;
  analysis: string;
  knowledge: string;
  difficulty: number;
  mistake_id: string;
  answered: string;
  is_correct: number;
}

function stringList(value: string): string[] {
  try {
    const parsed = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed.map(String).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function toQuestion(row: QuestionRow): PracticeQuestion {
  return {
    id: row.id,
    setId: row.set_id,
    idx: row.idx,
    type: (QUESTION_TYPES.includes(row.type as QuestionType) ? row.type : 'choice') as QuestionType,
    stem: row.stem,
    options: stringList(row.options),
    answer: row.answer,
    analysis: row.analysis,
    knowledge: row.knowledge,
    difficulty: row.difficulty,
    mistakeId: row.mistake_id,
    answered: row.answered,
    isCorrect: row.is_correct,
  };
}

function toSet(row: SetRow, questions: PracticeQuestion[]): PracticeSet {
  return {
    id: row.id,
    title: row.title,
    kbIds: stringList(row.kb_ids),
    stage: row.stage,
    focus: row.focus,
    summary: row.summary || '',
    source: row.source,
    questionCount: row.question_count,
    score: row.score,
    correctCount: row.correct_count,
    answeredCount: row.answered_count,
    status: row.status,
    error: row.error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    questions,
  };
}

function questionsOf(setId: string): PracticeQuestion[] {
  const rows = db
    .prepare('SELECT * FROM practice_questions WHERE set_id = ? ORDER BY idx ASC')
    .all(setId) as QuestionRow[];
  return rows.map(toQuestion);
}

export function getSet(id: string): PracticeSet {
  const row = db.prepare('SELECT * FROM practice_sets WHERE id = ?').get(id) as SetRow | undefined;
  if (!row) throw new HttpError(404, '练习不存在');
  return toSet(row, questionsOf(id));
}

export function listSets(filter: { kbId?: string; limit?: number } = {}): PracticeSet[] {
  const rows = (
    filter.kbId
      ? db
          .prepare('SELECT * FROM practice_sets WHERE kb_ids LIKE ? ORDER BY created_at DESC LIMIT ?')
          .all(`%${filter.kbId}%`, Math.min(100, filter.limit ?? 30))
      : db.prepare('SELECT * FROM practice_sets ORDER BY created_at DESC LIMIT ?').all(
          Math.min(100, filter.limit ?? 30),
        )
  ) as SetRow[];
  return rows.map((row) => toSet(row, []));
}

/** 单题定位：题目转错题、按题找讲解视频、APP 单题页都用它 */
export function findQuestion(questionId: string): { question: PracticeQuestion; set: PracticeSet } | null {
  const row = db.prepare('SELECT * FROM practice_questions WHERE id = ?').get(questionId) as QuestionRow | undefined;
  if (!row) return null;
  const setRow = db.prepare('SELECT * FROM practice_sets WHERE id = ?').get(row.set_id) as SetRow | undefined;
  if (!setRow) return null;
  return { question: toQuestion(row), set: toSet(setRow, []) };
}

export function getQuestion(questionId: string): { question: PracticeQuestion; set: PracticeSet } {
  const found = findQuestion(questionId);
  if (!found) throw new HttpError(404, '题目不存在');
  return found;
}

export function deleteSet(id: string): void {
  if (!db.prepare('SELECT id FROM practice_sets WHERE id = ?').get(id)) throw new HttpError(404, '练习不存在');
  db.prepare('DELETE FROM practice_sets WHERE id = ?').run(id);
  db.prepare("DELETE FROM note_links WHERE target_type = 'practice' AND target_id = ?").run(id);
}

const rawQuestionSchema = z.object({
  type: z.string().default('choice'),
  stem: z.string().default(''),
  options: z.array(z.union([z.string(), z.number()])).default([]),
  answer: z.string().default(''),
  analysis: z.string().default(''),
  knowledge: z.string().default(''),
  difficulty: z.coerce.number().default(3),
  fromMistake: z.coerce.number().default(0),
});

const rawSetSchema = z.object({
  title: z.string().default(''),
  summary: z.string().default(''),
  questions: z.array(rawQuestionSchema).default([]),
});

const GENERATE_SYSTEM = `你是一名擅长中小学与成人职业培训的命题老师。请依据给定资料与错题薄弱点，出一套「有针对性」的练习题，只输出一个 JSON 对象，不要解释、前后缀或 Markdown 代码围栏。
JSON 结构必须严格如下：
{
  "title": "这套练习的简短标题",
  "summary": "一句话说明考察范围与重点",
  "questions": [
    {
      "type": "choice | multi | fill | judge | short 之一",
      "stem": "题干，中文，独立可读",
      "options": ["A. …", "B. …"]（选择题/判断题必填，判断固定为 ["正确","错误"]，填空/简答填空缺省给 []）,
      "answer": "标准答案：选择题只写选项字母（多选如 ABD），填空题多个空用 ｜ 分隔，判断题写 正确 或 错误，简答题写要点",
      "analysis": "解析：为什么是这个答案，易错点在哪",
      "knowledge": "考察的知识点名称",
      "difficulty": 1 到 5 的整数,
      "fromMistake": 该题针对的是第几道错题（1 开始，非错题针对则填 0）
    }
  ]
}
要求：
1. 题目必须能被给定资料支撑，不要出资料里没有依据的题；
2. 错题列出的薄弱知识点要优先覆盖，并给出变式题而不是照抄原题；
3. 题干避免「根据资料/上述」这类无法独立阅读的表述；
4. 全部文本使用中文，难度按学段贴合，数量严格等于要求条数。`;

/** 归一化比较用：NFKC 统一全半角，去掉空白与中英文标点，大小写无关（判分与去重共用） */
export function normText(value: string): string {
  return (value || '')
    .normalize('NFKC')
    .replace(/[\s\u3000]/g, '')
    .replace(/[。．.，,；;：:！!？?、（）()【】\[\]"'“”‘’'']/g, '')
    .replace(/[｜|]/g, '')
    .toLowerCase();
}

/**
 * 写单词（尤其英语）按「写得出来就算对」：
 * 大小写、空格、连字符、撇号、全半角都不计较（ice-cream / ice cream / Ice cream 视为同一个词）。
 */
export function normWord(value: string): string {
  return normText(value).replace(/[-–—_]/g, '');
}

function lettersOf(value: string): string {
  return Array.from(new Set((value.toUpperCase().match(/[A-H]/g) || []))).sort().join('');
}

const OPTION_LETTERS = 'ABCDEFGH';
const OPTION_PREFIX = /^\s*[（(]?\s*([A-Ha-h])\s*[)）.．、:：\s　]/;

/** 去掉选项文本自带的「A. / （A）」前缀，剩下真正的选项内容 */
export function optionBody(option: string): string {
  return (option || '').normalize('NFKC').replace(OPTION_PREFIX, '').trim();
}

/** 按题面顺序给出「A. 选项内容」，用于导出与前端展示，避免前缀重复 */
export function optionLabel(options: string[], index: number): string {
  const letter = OPTION_LETTERS[index] || String(index + 1);
  return `${letter}. ${optionBody(options[index] || '')}`;
}

/** 把作答（或答案键）解析成选项序号集合：兼容「B」「B. 迫不及待」「迫不及待」「A、C」「A｜C」等写法 */
export function indexesOfResponse(value: string, options: string[]): number[] | null {
  if (!options.length) return null;
  const raw = (value || '').normalize('NFKC').trim();
  if (!raw) return null;
  // 「｜」既是提示词建议的多选分隔符，也是填空「同一空多种写法」的分隔符，
  // 拆选项时必须认它，否则「A｜C」「2｜4」会被整串丢掉（审计里的多选失败用例）。
  const tokens = raw.split(/[，,、;；｜|\n]+/).map((item) => item.trim()).filter(Boolean);
  if (!tokens.length) return null;
  const picked: number[] = [];
  for (const token of tokens) {
    const body = normText(optionBody(token));
    const byText = body
      ? options.findIndex((option) => normText(optionBody(option)) === body || normText(option) === body)
      : -1;
    if (byText >= 0) {
      picked.push(byText);
      continue;
    }
    // 只剩字母（含标点）时按字母序号处理
    if (!/^[A-Ha-h\s.．、)）(（]+$/.test(token)) return null;
    const letters = token.toUpperCase().match(/[A-H]/g) || [];
    if (!letters.length) return null;
    for (const letter of letters) {
      const index = letter.charCodeAt(0) - 65;
      if (index >= options.length) return null;
      picked.push(index);
    }
  }
  const unique = [...new Set(picked)].sort((a, b) => a - b);
  return unique.length ? unique : null;
}

/** 答案键的可读形式：选择题把「B」补成「B. 迫不及待」 */
export function answerDisplay(question: PracticeQuestion): string {
  const base = (question.answer || '').trim();
  if (!base) return '略';
  // 比大小题答案就是符号本身，直接显示「答案：<」，不补成「B. <」
  const normalized = normText(base);
  if (normalized.length === 1 && ['>', '<', '='].includes(normalized)) return normalized;
  if (question.type === 'choice' || question.type === 'multi') {
    const indexes = indexesOfResponse(base, question.options);
    if (indexes && indexes.every((index) => index < question.options.length)) {
      return `${base}（${indexes.map((index) => optionLabel(question.options, index)).join('；')}）`;
    }
  }
  return base;
}

const JUDGE_TRUE = ['正确', '对', '是', '√', 'true', 't', 'y', 'yes'];
const JUDGE_FALSE = ['错误', '错', '否', '×', 'x', 'false', 'f', 'n', 'no'];

export function judgeValue(value: string): '' | 'true' | 'false' {
  const key = normText(value);
  if (JUDGE_TRUE.includes(key)) return 'true';
  if (JUDGE_FALSE.includes(key)) return 'false';
  return '';
}

/** 「左—右」配对串：连线题的答案与作答都用「山—shān，水—shuǐ」这种写法 */
export function pairListOf(value: string): { left: string; right: string }[] {
  const out: { left: string; right: string }[] = [];
  for (const token of (value || '').split(/[，,、;；\n]+/).map((item) => item.trim()).filter(Boolean)) {
    let left = '';
    let right = '';
    const emDash = token.split(/[—–→=]+/);
    if (emDash.length >= 2) {
      left = emDash[0];
      right = emDash.slice(1).join('—');
    } else {
      const hyphen = token.split(/\s*-\s*/);
      if (hyphen.length >= 2) {
        left = hyphen[0];
        right = hyphen.slice(1).join('-');
      }
    }
    left = left.trim();
    right = right.trim();
    if (left && right) out.push({ left, right });
  }
  return out;
}

/** 判分只依赖这几个字段，儿童侧练习（题目存在 JSON 里）也能复用同一套规则 */
export type GradeableQuestion = Omit<Pick<PracticeQuestion, 'type' | 'options' | 'answer'>, 'type'> & {
  /** 儿童侧多出来的「连线」题型，通用练习引擎不会产出 */
  type: QuestionType | 'match';
  /** 连线题：左列、右列（渲染用），配对关系在 answer 里 */
  left?: string[];
  right?: string[];
  /** 填空题：每个空一组可接受写法；多空题的答案用「，」分空 */
  blanks?: string[][];
};

/** 单题判分：填空允许多个可接受答案，简答留给用户确认（返回 -1） */
export function gradeAnswer(question: GradeableQuestion, response: string): number {
  const user = (response || '').trim();
  if (!user) return 0;
  const expected = (question.answer || '').trim();
  if (!expected) return -1;
  switch (question.type) {
    case 'choice':
    case 'multi': {
      // 前端提交的是选项原文，模型/错题给的是字母键：两边都先归一到选项序号
      const userIdx = indexesOfResponse(user, question.options);
      const expectedIdx = indexesOfResponse(expected, question.options);
      if (userIdx && expectedIdx) return userIdx.join(',') === expectedIdx.join(',') ? 1 : 0;
      const userLetters = lettersOf(user);
      const expectedLetters = lettersOf(expected);
      if (userLetters && expectedLetters) return userLetters === expectedLetters ? 1 : 0;
      return normText(user) === normText(expected) ? 1 : 0;
    }
    case 'judge': {
      // 判断题可能是「正确/错误」文本，也可能是 A/B 字母键，统一折算成真假
      const resolve = (value: string): '' | 'true' | 'false' => {
        const direct = judgeValue(value);
        if (direct) return direct;
        const indexes = indexesOfResponse(value, question.options);
        if (indexes && indexes.length === 1) {
          return judgeValue(question.options[indexes[0]] || '') || (indexes[0] === 0 ? 'true' : 'false');
        }
        return '';
      };
      const u = resolve(user);
      const e = resolve(expected);
      if (u && e) return u === e ? 1 : 0;
      return normText(user) === normText(expected) ? 1 : 0;
    }
    case 'match': {
      // 每一组「左—右」都要对得上，多连、少连、连错都算错
      const expectedPairs = pairListOf(expected);
      const userPairs = pairListOf(user);
      if (!expectedPairs.length || !userPairs.length) return 0;
      if (expectedPairs.length !== userPairs.length) return 0;
      const userMap = new Map(userPairs.map((pair) => [normText(pair.left), normText(pair.right)]));
      return expectedPairs.every((pair) => userMap.get(normText(pair.left)) === normText(pair.right)) ? 1 : 0;
    }
    case 'fill': {
      // 多空题：前端把每个空用「，」拼起来提交，逐空比对；写单词按 normWord 宽松比对
      const blanks = (question.blanks || []).filter((blank) => blank.length);
      if (blanks.length > 1) {
        const parts = user.split(/[，,、;；]/).map(normWord).filter(Boolean);
        if (parts.length !== blanks.length) return 0;
        return parts.every((part, index) => blanks[index].some((alt) => normWord(alt) === part)) ? 1 : 0;
      }
      // 单个空：可接受写法用 ｜ | ； ; 分隔；不能按 / 拆，分数与日期会被拆坏
      const accepted = (blanks[0] && blanks[0].length ? blanks[0] : expected.split(/[｜|;；]/)).map(normWord).filter(Boolean);
      const u = normWord(user);
      if (!accepted.length) return -1;
      if (accepted.some((item) => item === u)) return 1;
      // 长句子填空允许「答得更完整/少写一点」，但要至少 3 个字，避免「14」被当成「4」判对
      if (accepted.length === 1 && u.length >= 3 && (u.includes(accepted[0]) || accepted[0].includes(u))) return 1;
      return 0;
    }
    default:
      return -1;
  }
}

function updateSetStats(setId: string): void {
  const rows = db
    .prepare('SELECT is_correct FROM practice_questions WHERE set_id = ?')
    .all(setId) as { is_correct: number }[];
  const answered = rows.filter((row) => row.is_correct >= 0).length;
  const correct = rows.filter((row) => row.is_correct === 1).length;
  db.prepare(
    `UPDATE practice_sets SET answered_count = ?, correct_count = ?, score = ?, updated_at = datetime('now') WHERE id = ?`,
  ).run(
    answered,
    correct,
    answered ? Math.round((correct / answered) * 100) : -1,
    setId,
  );
}

export interface GenerateInput {
  kbIds: string[];
  stage?: string;
  focus?: string;
  count?: number;
  difficulty?: number;
  useMistakes?: boolean;
  types?: QuestionType[];
  model?: string;
  title?: string;
  /** 附加参考资料（例如用户粘进来的课文、讲义），与知识库检索结果一起送入模型 */
  extraText?: string;
  /** 客户端断开时中止模型调用 */
  signal?: AbortSignal;
}

const MAX_CONTEXT_CHARS = 14000;

/** 生成一套针对性练习题（同步返回，前端可 loading） */
export async function generatePracticeSet(input: GenerateInput): Promise<PracticeSet> {
  const kbIds = Array.from(new Set((input.kbIds || []).filter(Boolean))).slice(0, 6);
  const focus = (input.focus || '').trim().slice(0, 300);
  const count = Math.min(30, Math.max(1, Math.round(input.count ?? 10)));
  const extra = (input.extraText || '').trim().slice(0, 8000);
  if (!kbIds.length && !extra) throw new HttpError(400, '请选择知识库，或提供用于出题的资料');

  const id = newId();
  const setInsert = db.prepare(
    `INSERT INTO practice_sets (id, title, kb_ids, stage, focus, source, question_count, status)
     VALUES (?, ?, ?, ?, ?, ?, 0, 'generating')`,
  );
  setInsert.run(id, (input.title || '').trim().slice(0, 80) || focus || '针对性练习', JSON.stringify(kbIds), (input.stage || '').slice(0, 20), focus, 'ai');

  try {
    const mistakes = input.useMistakes === false ? [] : weakMistakes(kbIds, 14);
    const queries = [
      focus || '重点知识点梳理',
      ...Array.from(new Set(mistakes.map((m) => m.topic || m.subject).filter((t) => t.length >= 2))).slice(0, 4),
    ];
    let context = '';
    if (kbIds.length) {
      const chunks = await retrieveChunks(kbIds, queries[0] || '重点', { topK: 12 });
      const used = new Set(chunks.map((c) => c.chunkId));
      for (const q of queries.slice(1)) {
        const more = await retrieveChunks(kbIds, q, { topK: 6 });
        more.forEach((c) => {
          if (!used.has(c.chunkId)) {
            used.add(c.chunkId);
            chunks.push(c);
          }
        });
      }
      context = chunks
        .slice(0, 16)
        .map((c, i) => `[${i + 1}] ${c.kbName} / ${c.docTitle}\n${c.content.slice(0, 1200)}`)
        .join('\n\n');
    }
    const parts: string[] = [];
    if (context) parts.push(`【知识库资料】\n${context.slice(0, MAX_CONTEXT_CHARS)}`);
    if (extra) parts.push(`【用户提供的资料】\n${extra}`);
    parts.push(
      mistakes.length
        ? `【错题本薄弱点（据此重点出题，fromMistake 填对应序号）】\n${mistakes
            .slice(0, 12)
            .map(
              (m, i) =>
                `${i + 1}. [${m.subject || '未分类'}${m.topic ? ` · ${m.topic}` : ''}] ${m.question.slice(0, 200)}｜错 ${m.wrongCount} 次`,
            )
            .join('\n')}`
        : '【错题本薄弱点】\n（暂无错题记录，请按资料重点出题）',
    );
    const types = (input.types || []).filter((type) => QUESTION_TYPES.includes(type));
    parts.push(
      `【出题要求】\n数量：${count} 道；学段：${input.stage || '自行判断'}；主题：${focus || '按资料综合出题'}；整体难度：${input.difficulty || 3}/5${
        types.length ? `；题型限定：${types.map((t) => TYPE_LABEL[t]).join('、')}` : '；题型：单选/填空/判断为主，可含少量多选与简答'
      }`,
    );

    const parsed = rawSetSchema.parse(
      await completeJson(
        [
          { role: 'system', content: GENERATE_SYSTEM },
          { role: 'user', content: parts.join('\n\n') },
        ],
        { maxTokens: Math.min(9000, 900 + count * 260), temperature: 0.4, kind: 'practice', signal: input.signal },
      ),
    );

    const insert = db.prepare(
      `INSERT INTO practice_questions (id, set_id, idx, type, stem, options, answer, analysis, knowledge, difficulty, mistake_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '')`,
    );
    let idx = 0;
    db.transaction(() => {
      db.prepare('DELETE FROM practice_questions WHERE set_id = ?').run(id);
      for (const raw of parsed.questions) {
        const stem = (raw.stem || '').trim().slice(0, 1500);
        if (!stem) continue;
        const type = QUESTION_TYPES.includes(raw.type as QuestionType) ? (raw.type as QuestionType) : 'choice';
        const options = raw.options.map((item) => String(item).trim().slice(0, 300)).filter(Boolean).slice(0, 8);
        idx += 1;
        insert.run(
          newId(),
          id,
          idx,
          type,
          stem,
          JSON.stringify(options),
          String(raw.answer || '').trim().slice(0, 1000),
          String(raw.analysis || '').trim().slice(0, 2000),
          String(raw.knowledge || '').trim().slice(0, 80),
          Math.min(5, Math.max(1, Math.round(raw.difficulty || 3))),
        );
        if (idx >= count) break;
      }
    })();

    if (!idx) throw new HttpError(502, '模型没有返回可用题目，请重试或调整主题');
    const title = (input.title || '').trim().slice(0, 80) || parsed.title.trim().slice(0, 80) || focus || '针对性练习';
    db.prepare(
      `UPDATE practice_sets SET title = ?, question_count = ?, status = 'ready', error = '',
       summary = ?, updated_at = datetime('now') WHERE id = ?`,
    ).run(title, idx, (parsed.summary || '').slice(0, 300), id);
    return getSet(id);
  } catch (err) {
    const message = err instanceof Error ? err.message : '生成失败';
    db.prepare("UPDATE practice_sets SET status = 'failed', error = ? WHERE id = ?").run(message.slice(0, 300), id);
    throw new HttpError(502, message);
  }
}

/** 错题重练：直接把错题组成题集，不消耗模型额度，适合每日复习 */
export function createSetFromMistakes(opts: { kbId?: string; limit?: number; title?: string }): PracticeSet {
  const limit = Math.min(50, Math.max(1, opts.limit ?? 10));
  const kbId = (opts.kbId || '').trim();
  const items = dueMistakes(kbId ? limit * 4 : limit)
    .filter((item) => !kbId || item.kbId === kbId)
    .slice(0, limit);
  if (!items.length) throw new HttpError(400, '当前没有待复习的错题');
  const id = newId();
  const title = (opts.title || '').trim().slice(0, 80) || `错题重练 · ${new Date().toLocaleDateString('zh-CN')}`;
  // 错题可能来自多个知识库：去重后全部记录，重练时按同一批资料检索
  const kbIds = [...new Set(items.map((item) => (item.kbId || '').trim()).filter(Boolean))];
  db.prepare(
    `INSERT INTO practice_sets (id, title, kb_ids, stage, focus, source, question_count, status)
     VALUES (?, ?, ?, '', '错题重练', 'mistakes', ?, 'ready')`,
  ).run(id, title, JSON.stringify(kbIds), items.length);
  const insert = db.prepare(
    `INSERT INTO practice_questions (id, set_id, idx, type, stem, options, answer, analysis, knowledge, difficulty, mistake_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  db.transaction(() => {
    items.forEach((mistake, index) => {
      const options = mistake.options.length ? mistake.options : [];
      const type: QuestionType = options.length >= 2 ? 'choice' : mistake.answer ? 'fill' : 'short';
      insert.run(
        newId(),
        id,
        index + 1,
        type,
        mistake.question.slice(0, 1500),
        JSON.stringify(options),
        mistake.answer.slice(0, 1000),
        mistake.analysis.slice(0, 2000),
        (mistake.topic || mistake.subject || '').slice(0, 80),
        mistake.difficulty,
        mistake.id,
      );
    });
  })();
  return getSet(id);
}

export interface GradeInput {
  answers: { questionId: string; answer: string }[];
  /** 简答题的人工判定：questionId -> 是否正确 */
  manual?: { questionId: string; correct: boolean }[];
  addToMistakes?: boolean;
}

export interface GradeResult {
  score: number;
  correct: number;
  answered: number;
  total: number;
  wrong: PracticeQuestion[];
  pending: PracticeQuestion[];
  addedMistakes: number;
}

/** 交卷判分：自动判客观题，错题回写错题本（可按需关闭） */
export function gradeSet(setId: string, input: GradeInput): GradeResult {
  const set = getSet(setId);
  if (!set.questions.length) throw new HttpError(400, '这套练习没有题目');
  const byId = new Map(set.questions.map((question) => [question.id, question]));
  const manual = new Map((input.manual || []).map((item) => [item.questionId, item.correct]));
  const answered = new Map((input.answers || []).map((item) => [item.questionId, item.answer]));
  const update = db.prepare('UPDATE practice_questions SET answered = ?, is_correct = ? WHERE id = ?');
  let addedMistakes = 0;

  db.transaction(() => {
    for (const [questionId, response] of answered) {
      const question = byId.get(questionId);
      if (!question) continue;
      const result = manual.has(questionId) ? (manual.get(questionId) ? 1 : 0) : gradeAnswer(question, response);
      update.run(String(response || '').slice(0, 2000), result, questionId);
      if (result === 0 && input.addToMistakes !== false) {
        const { mistake } = recordMistakeOccurrence({
          kbId: set.kbIds[0] || '',
          subject: question.knowledge || set.stage || '综合',
          topic: question.knowledge || set.focus || '',
          question: question.stem,
          options: question.options,
          studentAnswer: response,
          answer: question.answer,
          analysis: question.analysis,
          difficulty: question.difficulty,
          tags: ['练习错题'],
          source: 'practice',
          sourceRef: set.id,
        });
        db.prepare('UPDATE practice_questions SET mistake_id = ? WHERE id = ?').run(mistake.id, questionId);
        addedMistakes += 1;
      }
    }
    for (const [questionId, correct] of manual) {
      if (answered.has(questionId)) continue;
      const question = byId.get(questionId);
      if (!question) continue;
      update.run(question.answered, correct ? 1 : 0, questionId);
    }
  })();

  updateSetStats(setId);
  const fresh = getSet(setId);
  return {
    score: fresh.score,
    correct: fresh.correctCount,
    answered: fresh.answeredCount,
    total: fresh.questionCount,
    wrong: fresh.questions.filter((question) => question.isCorrect === 0),
    pending: fresh.questions.filter((question) => question.isCorrect === -1 && question.type === 'short'),
    addedMistakes,
  };
}

/** 关联错题id（判错回写后），便于练习详情跳到错题本 */
export function bindQuestionMistake(questionId: string, mistakeId: string): void {
  db.prepare('UPDATE practice_questions SET mistake_id = ? WHERE id = ?').run(mistakeId.slice(0, 80), questionId);
}

export function practiceStats() {
  const sets = (db.prepare('SELECT score, question_count, answered_count FROM practice_sets').all() as {
    score: number;
    question_count: number;
    answered_count: number;
  }[]);
  const done = sets.filter((row) => row.score >= 0);
  const totals = (db
    .prepare(
      `SELECT type, COUNT(*) AS n, SUM(CASE WHEN is_correct = 1 THEN 1 ELSE 0 END) AS correct,
              SUM(CASE WHEN is_correct >= 0 THEN 1 ELSE 0 END) AS answered
       FROM practice_questions GROUP BY type`,
    )
    .all() as { type: string; n: number; correct: number; answered: number }[]);
  const knowledge = (db
    .prepare(
      `SELECT knowledge, SUM(CASE WHEN is_correct = 0 THEN 1 ELSE 0 END) AS wrong, COUNT(*) AS n
       FROM practice_questions WHERE knowledge <> '' GROUP BY knowledge ORDER BY wrong DESC, n DESC LIMIT 10`,
    )
    .all() as { knowledge: string; wrong: number; n: number }[]);
  return {
    sets: sets.length,
    questions: sets.reduce((sum, row) => sum + row.question_count, 0),
    avgScore: done.length ? Math.round(done.reduce((sum, row) => sum + row.score, 0) / done.length) : -1,
    byType: totals.map((row) => ({
      type: row.type,
      label: TYPE_LABEL[row.type as QuestionType] || row.type,
      count: row.n,
      answered: row.answered,
      correct: row.correct,
    })),
    weakKnowledge: knowledge.filter((row) => row.wrong > 0),
  };
}

/** 练习卷 / 答案卷的 Markdown，走既有 PDF 管线 */
export function setMarkdown(set: PracticeSet, opts: { answers?: boolean } = {}): string {
  const lines: string[] = [];
  lines.push(`# ${set.title}`);
  const meta = [
    set.stage ? `学段：${set.stage}` : '',
    set.focus ? `主题：${set.focus}` : '',
    `共 ${set.questions.length} 题`,
    set.createdAt ? `生成时间：${set.createdAt}` : '',
  ].filter(Boolean);
  if (meta.length) lines.push(`> ${meta.join('　|　')}`);
  lines.push('');
  const grouped = new Map<QuestionType, PracticeQuestion[]>();
  set.questions.forEach((question) => {
    const list = grouped.get(question.type) || [];
    list.push(question);
    grouped.set(question.type, list);
  });
  let number = 0;
  for (const type of QUESTION_TYPES) {
    const list = grouped.get(type);
    if (!list?.length) continue;
    lines.push(`## ${TYPE_LABEL[type]}（共 ${list.length} 题）`);
    lines.push('');
    for (const question of list) {
      number += 1;
      const blanks = type === 'fill' ? ' ' + '＿＿＿'.repeat(Math.max(1, question.answer.split(/[｜|/／]/).length)) : '';
      lines.push(`${number}. ${question.stem}${blanks}${type === 'short' ? '（2 分）' : ''}`);
      question.options.forEach((option, index) => lines.push(`   - ${optionLabel(question.options, index)}`));
      if (!opts.answers && type === 'short') lines.push('   - 答：＿＿＿＿＿＿＿＿＿＿＿＿');
      if (opts.answers) {
        lines.push('');
        lines.push(`   - **答案**：${answerDisplay(question)}`);
        if (question.analysis) lines.push(`   - **解析**：${question.analysis}`);
        if (question.knowledge) lines.push(`   - **知识点**：${question.knowledge}`);
      }
      lines.push('');
    }
  }
  return lines.join('\n');
}

export async function exportSetPdf(setId: string, withAnswers: boolean): Promise<string> {
  const set = getSet(setId);
  if (!set.questions.length) throw new HttpError(400, '这套练习没有题目');
  const buffer = await renderMarkdownPdf(setMarkdown(set, { answers: withAnswers }), set.title);
  return saveExportPdf(buffer);
}
