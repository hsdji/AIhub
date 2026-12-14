import { z } from 'zod';
import { getSetting } from '../db';

export const chatPolicySchema = z.object({
  historyChars: z.number().int().min(8000).max(200000).default(48000),
  maxToolRounds: z.number().int().min(1).max(12).default(4),
  runTimeoutSeconds: z.number().int().min(30).max(900).default(300),
  deepPlanning: z.boolean().default(true),
  toolsEnabled: z.boolean().default(true),
});
export const defaultChatPolicy = chatPolicySchema.parse({});
export function getChatPolicy() {
  return chatPolicySchema.parse(getSetting('chatPolicy', defaultChatPolicy));
}

/** Keep the newest turns in order. Never send half a response or failed output as evidence. */
export function selectHistory<T extends { role: string; content: string; meta: string }>(
  rows: T[], count: number, chars: number,
): T[] {
  const eligible = rows.filter(row => {
    let meta: { type?: string; status?: string } = {};
    try { meta = JSON.parse(row.meta || '{}'); } catch { /* legacy metadata */ }
    return (row.role === 'user' || row.role === 'assistant') && row.content.trim() &&
      meta.type !== 'exec' && !['running', 'failed', 'interrupted', 'stopped'].includes(meta.status || '');
  });
  const picked: T[] = [];
  let used = 0;
  for (const row of eligible.slice(-count).reverse()) {
    if (used + row.content.length > chars && picked.length) break;
    const content = row.content.slice(-chars);
    picked.unshift({ ...row, content });
    used += content.length;
  }
  while (picked.length > 1 && picked[0].role === 'assistant') picked.shift();
  return picked;
}

export function parseToolArguments(raw: string): Record<string, unknown> {
  const value: unknown = JSON.parse(raw.trim() || '{}');
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('工具参数必须是 JSON 对象，请按工具定义修正后重试');
  }
  return value as Record<string, unknown>;
}
