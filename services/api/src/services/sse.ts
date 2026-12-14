import type { ReadableStream } from 'node:stream/web';
/** Incremental SSE framing: supports CRLF, split UTF-8, comments and EOF. */
export async function* readSse(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let data: string[] = [];
  function line(value: string): string | undefined {
    if (!value) {
      if (!data.length) return;
      const event = data.join('\n'); data = []; return event;
    }
    if (value.startsWith('data:')) data.push(value.slice(5).replace(/^ /, ''));
  }
  try {
    for (;;) {
      const { done, value } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      // Keep a trailing CR until the next chunk so CRLF is consumed together.
      let match: RegExpExecArray | null;
      while ((match = /\r\n|\n|\r(?!$)/.exec(buffer))) {
        const event = line(buffer.slice(0, match.index));
        buffer = buffer.slice(match.index + match[0].length);
        if (event !== undefined) yield event;
      }
      if (done) {
        if (buffer) { const event = line(buffer.replace(/\r$/, '')); if (event !== undefined) yield event; }
        const event = line(''); if (event !== undefined) yield event;
        break;
      }
    }
  } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
}
