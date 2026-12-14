import { db } from '../db';
import { HttpError } from '../http';
import { completeThinkingOff, type ChatMessage } from './llm';

/** 上下文压缩口径：保留最近 10 轮原文（问答各一条算一轮），更早的并进摘要 */
export const KEEP_ROUNDS = 10;
const KEEP_MESSAGES = KEEP_ROUNDS * 2;
/** 一次压缩最多读这么多字的旧对话，超出的留到下次继续压 */
const SUMMARY_BUDGET_CHARS = 12_000;

interface MessageRow {
  rowid: number;
  role: string;
  content: string;
  meta: string;
}

interface SummaryRow {
  summary: string;
  summary_upto: number;
  summary_updated_at: string;
}

/** 同一个会话同时只跑一次压缩：自动触发和手动点击撞上时直接复用结果 */
const running = new Set<string>();

function summaryRow(conversationId: string): SummaryRow | undefined {
  return db
    .prepare('SELECT summary, summary_upto, summary_updated_at FROM conversations WHERE id = ?')
    .get(conversationId) as SummaryRow | undefined;
}

export function conversationSummary(conversationId: string) {
  const row = summaryRow(conversationId);
  return {
    summary: row?.summary || '',
    upto: row?.summary_upto || 0,
    updatedAt: row?.summary_updated_at || '',
  };
}

/** 和 selectHistory 同一套过滤：失败的、生成中的、终端命令消息都不进摘要 */
function isSummarizable(row: MessageRow): boolean {
  let meta: { type?: string; status?: string } = {};
  try {
    meta = JSON.parse(row.meta || '{}');
  } catch {
    // legacy metadata
  }
  return (
    (row.role === 'user' || row.role === 'assistant') &&
    Boolean(row.content.trim()) &&
    meta.type !== 'exec' &&
    !['running', 'failed', 'interrupted', 'stopped'].includes(meta.status || '')
  );
}

async function summarizeWithModel(prompt: string, model?: string): Promise<string> {
  const messages: ChatMessage[] = [
    { role: 'system', content: '你负责压缩历史对话，只输出摘要正文，不输出解释和标题。' },
    { role: 'user', content: prompt },
  ];
  // 「家长侧问答与报告」用途优先；没配这一行时退回会话自己的模型，摘要失败不影响聊天
  try {
    const text = await completeThinkingOff(messages, {
      role: 'parent',
      model,
      maxTokens: 700,
      temperature: 0.2,
      kind: 'chat-summary',
    });
    return text.trim().slice(0, 2000);
  } catch (err) {
    if (!(err instanceof HttpError) || err.status !== 400) throw err;
    const text = await completeThinkingOff(messages, {
      model,
      maxTokens: 700,
      temperature: 0.2,
      kind: 'chat-summary',
    });
    return text.trim().slice(0, 2000);
  }
}

/**
 * 把「最近 10 轮之外」的新消息并进摘要，边界（summary_upto）落库。
 * 返回 compressed=false 表示还没有需要压缩的内容。
 */
export async function compressConversation(
  conversationId: string,
  opts: { model?: string } = {},
): Promise<{ summary: string; compressed: boolean; upto: number; busy?: boolean }> {
  if (running.has(conversationId)) {
    return { ...conversationSummary(conversationId), compressed: false, busy: true };
  }
  running.add(conversationId);
  try {
    const conv = summaryRow(conversationId);
    if (!conv) throw new HttpError(404, '会话不存在');
    const rows = db
      .prepare('SELECT rowid, role, content, meta FROM messages WHERE conversation_id = ? ORDER BY rowid ASC')
      .all(conversationId) as MessageRow[];
    const usable = rows.filter(isSummarizable);
    // 保留最近 10 轮原文；比它更早、且摘要还没覆盖到的消息才需要压缩
    const keep = usable.slice(-KEEP_MESSAGES);
    const keepFrom = keep.length ? keep[0].rowid : Number.MAX_SAFE_INTEGER;
    const older = usable.filter((row) => row.rowid > conv.summary_upto && row.rowid < keepFrom);
    if (!older.length) {
      return { summary: conv.summary, compressed: false, upto: conv.summary_upto };
    }
    const picked: MessageRow[] = [];
    let used = 0;
    for (const row of older) {
      const text = row.content.trim();
      if (picked.length && used + text.length > SUMMARY_BUDGET_CHARS) break;
      picked.push(row);
      used += text.length;
    }
    const upto = picked[picked.length - 1].rowid;
    const transcript = picked
      .map((row) => `${row.role === 'user' ? '家长/孩子' : '助手'}：${row.content.trim().slice(0, 1200)}`)
      .join('\n');
    const prompt = [
      '把下面这段对话压缩成一段前情摘要，供之后继续对话时使用。',
      conv.summary ? `【已有摘要（和新内容合并，不要重复罗列）】\n${conv.summary}` : '',
      `【新增对话】\n${transcript}`,
      '要求：400 字以内；保留确定的事实、孩子的情况、家长的决定与偏好、尚未解决的问题；用第三人称陈述；不要编造；只输出摘要正文。',
    ]
      .filter(Boolean)
      .join('\n\n');
    const summary = await summarizeWithModel(prompt, opts.model);
    if (!summary) throw new HttpError(502, '摘要模型没有返回内容');
    db.prepare(
      "UPDATE conversations SET summary = ?, summary_upto = ?, summary_updated_at = datetime('now') WHERE id = ?",
    ).run(summary, upto, conversationId);
    return { summary, compressed: true, upto };
  } finally {
    running.delete(conversationId);
  }
}

/** 回答落库后异步压缩孩子专属对话；普通对话不自动压，需要时手动点「压缩上下文」 */
export function scheduleAutoCompress(conversationId: string, model?: string): void {
  const conv = db.prepare('SELECT child_id FROM conversations WHERE id = ?').get(conversationId) as
    | { child_id: string }
    | undefined;
  if (!conv?.child_id) return;
  void compressConversation(conversationId, { model }).catch((err) => {
    console.warn(
      '[chat-summary] auto compress failed: %s',
      err instanceof Error ? err.message : err,
    );
  });
}

/**
 * 编辑/重发删掉了摘要边界之前的消息（甚至边界所在的消息）时，摘要已经和原文对不上，
 * 直接清空，下一次按新对话重新累积，避免模型拿到过时的“前情”。
 */
export function resetSummaryIfInvalid(conversationId: string, deletedFromRowid: number): void {
  db.prepare(
    "UPDATE conversations SET summary = '', summary_upto = 0, summary_updated_at = '' WHERE id = ? AND summary_upto >= ?",
  ).run(conversationId, deletedFromRowid);
}
