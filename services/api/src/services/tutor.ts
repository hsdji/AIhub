import { db, newId } from '../db';
import type { ChatMessage } from './llm';
import type { ChildRow } from './children';

export interface TutorSessionRow {
  id: string;
  child_id: string;
  subject: string;
  photo_suggested_subject: string;
  photo_bank_subject: string;
  title: string;
  created_at: string;
  updated_at: string;
}

export interface TutorMessageRow {
  id: string;
  session_id: string;
  role: 'user' | 'assistant';
  content: string;
  ocr_text: string;
  sources: string;
  image_id: string;
  anim: string;
  created_at: string;
}

export interface TutorSessionSummary {
  id: string;
  subject: string;
  title: string;
  messageCount: number;
  updatedAt: string;
}

export function tutorSessionById(childId: string, sessionId: string): TutorSessionRow | undefined {
  return db
    .prepare('SELECT * FROM tutor_sessions WHERE id = ? AND child_id = ?')
    .get(sessionId, childId) as TutorSessionRow | undefined;
}

export function createTutorSession(childId: string, subject: string, title: string): TutorSessionRow {
  const id = newId();
  db.prepare('INSERT INTO tutor_sessions (id, child_id, subject, title) VALUES (?, ?, ?, ?)').run(
    id,
    childId,
    subject,
    title.slice(0, 40),
  );
  return tutorSessionById(childId, id)!;
}

export function listTutorSessions(childId: string, limit = 20, photosOnly = false): TutorSessionSummary[] {
  const rows = db
    .prepare(
      `SELECT s.id, s.subject, s.title, s.updated_at,
         (SELECT COUNT(*) FROM tutor_messages m WHERE m.session_id = s.id) AS message_count
       FROM tutor_sessions s WHERE s.child_id = ?
       ${photosOnly ? "AND EXISTS (SELECT 1 FROM tutor_messages photo WHERE photo.session_id=s.id AND photo.role='user' AND photo.image_id<>'')" : ""}
       ORDER BY s.updated_at DESC, s.rowid DESC LIMIT ?`,
    )
    .all(childId, photosOnly ? -1 : limit) as {
    id: string;
    subject: string;
    title: string;
    updated_at: string;
    message_count: number;
  }[];
  return rows.map((row) => ({
    id: row.id,
    subject: row.subject,
    title: row.title,
    messageCount: row.message_count,
    updatedAt: row.updated_at,
  }));
}

export function tutorMessages(sessionId: string, limit?: number): TutorMessageRow[] {
  if (limit) {
    const rows = db
      .prepare(
        `SELECT * FROM tutor_messages WHERE session_id = ?
         ORDER BY created_at DESC, rowid DESC LIMIT ?`,
      )
      .all(sessionId, limit) as TutorMessageRow[];
    return rows.reverse();
  }
  return db
    .prepare('SELECT * FROM tutor_messages WHERE session_id = ? ORDER BY created_at ASC, rowid ASC')
    .all(sessionId) as TutorMessageRow[];
}

export function deleteTutorSession(childId: string, sessionId: string): boolean {
  const session = tutorSessionById(childId, sessionId);
  if (!session) return false;
  db.transaction(() => {
    db.prepare('DELETE FROM tutor_messages WHERE session_id = ?').run(sessionId);
    db.prepare('DELETE FROM tutor_sessions WHERE id = ?').run(sessionId);
  })();
  return true;
}

export function appendTutorMessage(input: {
  sessionId: string;
  role: 'user' | 'assistant';
  content: string;
  ocrText?: string;
  sources?: unknown[];
  imageId?: string;
  anim?: unknown;
}): string {
  const id = newId();
  db.prepare(
    'INSERT INTO tutor_messages (id, session_id, role, content, ocr_text, sources, image_id, anim) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    id,
    input.sessionId,
    input.role,
    input.content,
    input.ocrText || '',
    input.sources?.length ? JSON.stringify(input.sources) : '[]',
    input.imageId || '',
    input.anim ? JSON.stringify(input.anim) : '',
  );
  db.prepare("UPDATE tutor_sessions SET updated_at = datetime('now') WHERE id = ?").run(input.sessionId);
  return id;
}

/** 流式结束后回填正文；传了 sources 时一并持久化，保证重进会话仍能看到引用 */
export function updateTutorMessage(messageId: string, content: string, sources?: unknown[]): void {
  if (sources?.length) {
    db.prepare('UPDATE tutor_messages SET content = ?, sources = ? WHERE id = ?').run(
      content,
      JSON.stringify(sources),
      messageId,
    );
    return;
  }
  db.prepare('UPDATE tutor_messages SET content = ? WHERE id = ?').run(content, messageId);
}

export function deleteTutorMessage(messageId: string): void {
  db.prepare('DELETE FROM tutor_messages WHERE id = ?').run(messageId);
}

/** 带 OCR 文字的提问在喂给模型时补上题目原文，便于追问时保持上下文 */
function asPromptContent(row: Pick<TutorMessageRow, 'role' | 'content' | 'ocr_text'>): string {
  if (row.role !== 'user' || !row.ocr_text.trim()) return row.content;
  return `【题目照片识别到的文字】\n${row.ocr_text.trim()}\n\n【孩子的话】\n${row.content}`;
}

/** 只保留最近几轮，避免把整段历史塞进上下文 */
export function tutorHistory(sessionId: string, limit = 12): ChatMessage[] {
  return tutorMessages(sessionId, limit)
    .filter((row) => row.content.trim())
    .map((row) => ({ role: row.role, content: asPromptContent(row) }));
}

const GRADE_STAGE: Record<string, string> = {
  学前: '学前（认数、比多少、找规律为主，题目要极短，多用实物打比方）',
  一年级: '一年级（刚学拼音、20 以内加减法）',
  二年级: '二年级（100 以内加减、乘法口诀、简单应用题）',
  三年级: '三年级（万以内加减、乘除法、分数初步、简单几何）',
  四年级: '四年级（三位数乘除、四则混合、小数初步、周长与面积）',
  五年级: '五年级（小数与分数四则、简易方程、多边形的面积、体积）',
  六年级: '六年级（分数与百分数应用、比和比例、圆与圆柱、负数初步）',
};

/**
 * 儿童讲题提示词：先引导、再分步，不直接报答案；只在家长允许引用的资料范围内引用。
 * 低年级理解力有限，所以限制篇幅、禁用复杂符号、要求一步一步来。
 */
export function buildTutorPrompt(child: ChildRow, subject: string, hasContext: boolean, photoQuestion = false): string {
  const grade = GRADE_STAGE[child.grade] || child.grade || '小学低年级';
  const subjectLine = subject ? `当前学科：${subject}。` : '当前学科：孩子没有指定，请根据题目判断。';
  const lines = [
    `你是「AIHub 儿童学习助手」，正在陪 ${child.name}（${grade}）写作业。${subjectLine}`,
    '',
    '讲课方式（必须遵守）：',
    ...(photoQuestion ? [
      '1. 拍照讲题必须在本次回复中直接解完整道题，给出简洁步骤和最终答案，无需等孩子回答。',
      '2. 末尾单独写「最终答案：」，紧接明确结果（有单位就带单位）。照片有多道题时，按原题题号逐一给答案。',
      '3. 如果题面确实缺信息，只对缺信息的小题注明「无法确定」和缺少的条件，能解的题仍逐一给出答案。',
    ] : [
      '1. 先别直接给答案。用一两句孩子能懂的话提示思路，再问孩子一个简单问题（例如“你觉得该用加法还是减法？”），让孩子先想一想。',
      '2. 孩子回答后，再一步一步带着做，每步不超过两句话，用 ① ② ③ 编号。',
      '3. 如果孩子说“直接告诉我”“我不会”“还是不懂”，或者已经尝试两次以上，就给出完整解法，最后用一句话总结“下次遇到这种题怎么做”。',
    ]),
    '4. 只用这个年级学过的知识，不引入超纲概念。',
    '5. 数学算式用普通文字和横式，不要用 LaTeX、不要用复杂符号。',
    '6. 语气亲切、简短，多鼓励。全文一般不超过 200 字，需要分步骤时可以到 300 字。',
    '7. 直接输出讲给孩子听的话，不要输出“好的”“以下是”这类客套开场。',
  ];
  if (hasContext) {
    lines.push(
      '',
      '下面附上了孩子资料库里【家长允许引用】的参考资料。讲法尽量和资料一致，需要时自然地说“你的《材料名》里也是这样讲的”；与题目无关就忽略，不要编造资料内容。',
    );
  } else {
    lines.push('', '这次没有可引用的资料，按通用方法讲，不要假装引用资料。');
  }
  return lines.join('\n');
}

export function photoFinalAnswer(content: string): string {
  const answer = content.match(/(?:^|\n)\s*[*#_]*\s*最终答案\s*[*_]*\s*[:：]\s*[*_]*\s*([\s\S]*)$/u)?.[1].trim() || '';
  return /[\p{L}\p{N}✓✗]/u.test(answer) && !/^(?:略|见上文|稍后给出)[。！!\s]*$/u.test(answer) ? answer : '';
}
