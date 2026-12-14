/**
 * AI 回复末尾的练习标记：[[练习:数学|两位数加减法|5]]
 * 只在孩子专属对话里生效；家长普通对话原样显示。
 * 兼容全角分隔符、多余空白和省略题量的写法；题量在客户端夹到 3~10。
 */

export interface ChatPracticeCard {
  subject: string;
  unit: string;
  count: number;
}

const MARKER = /\[\[\s*练习\s*[:：]\s*([^|｜\]\n]{0,20})[|｜]([^|｜\]\n]{0,40}?)(?:[|｜]\s*(\d{1,2})\s*)?\]\]/g;

export function splitPracticeMarker(raw: string): { text: string; card: ChatPracticeCard | null } {
  const source = raw || '';
  const matches = Array.from(source.matchAll(MARKER));
  let text = source;
  let card: ChatPracticeCard | null = null;
  const last = matches[matches.length - 1];
  if (last && typeof last.index === 'number') {
    const subject = (last[1] || '').trim();
    const unit = (last[2] || '').trim();
    const parsed = Number.parseInt(last[3] || '', 10);
    const count = Math.min(10, Math.max(3, Number.isFinite(parsed) ? parsed : 5));
    card = { subject: subject || '数学', unit, count };
    text = source.slice(0, last.index) + source.slice(last.index + last[0].length);
  }
  // 流式输出还没吐完的「[[…」尾巴先藏起来，不闪标记原文
  const open = text.lastIndexOf('[[');
  if (open >= 0 && !text.slice(open).includes(']]')) text = text.slice(0, open);
  return { text: text.trim(), card };
}
