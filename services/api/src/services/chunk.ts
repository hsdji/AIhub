/** Split text into overlapping, structure-aware chunks. */
export function chunkText(text: string, size = 800, overlap = 120): string[] {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\u0000/g, '').replace(/[ \t]+\n/g, '\n').trim();
  if (!normalized) return [];
  if (normalized.length <= size) return [normalized];

  const paragraphs = normalized.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const pieces: string[] = [];

  for (const paragraph of paragraphs) {
    if (paragraph.length <= size) {
      pieces.push(paragraph);
      continue;
    }
    // Long paragraph: split on sentence boundaries, then hard-split if needed.
    const sentences = paragraph.split(/(?<=[。！？!?；;\.])\s*/).filter(Boolean);
    let buf = '';
    for (const sentence of sentences) {
      if ((buf + sentence).length > size && buf) {
        pieces.push(buf.trim());
        buf = '';
      }
      if (sentence.length > size) {
        for (let i = 0; i < sentence.length; i += size) {
          pieces.push(sentence.slice(i, i + size));
        }
      } else {
        buf += sentence;
      }
    }
    if (buf.trim()) pieces.push(buf.trim());
  }

  const chunks: string[] = [];
  let current = '';
  for (const piece of pieces) {
    if (!current) {
      current = piece;
    } else if (current.length + piece.length + 2 <= size) {
      current += `\n\n${piece}`;
    } else {
      chunks.push(current);
      const tail = overlap > 0 ? current.slice(Math.max(0, current.length - overlap)) : '';
      current = tail ? `${tail}\n\n${piece}` : piece;
      // Guard against overlap chaining past the limit.
      if (current.length > size * 1.5) current = current.slice(-size);
    }
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks.filter((c) => c.trim().length > 0).slice(0, 2000);
}
