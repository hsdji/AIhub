const ANSWER_HEADING = /^#{1,6}\s*(?:参考答案|答案与解析|参考答案与解析|评分标准|答案解析|答案)/;

/** Answers legitimately group several blanks under one numbered line; never validate them as questions. */
function questionPortion(content: string): string {
  const lines = content.split('\n');
  const answerStart = lines.findIndex((line) => ANSWER_HEADING.test(line.trim()));
  const end = answerStart >= 0 ? answerStart : lines.length;
  return lines.slice(0, end).join('\n');
}

/** Questions are often packed several per line, e.g. `1. 2＋3＝  2. 5＋4＝`. */
function numberedItems(section: string): number {
  const numbers = new Set<string>();
  for (const match of section.matchAll(/(?:^|[\s　])(\d{1,3})\s*[.、．)）]\s*\S/gm)) numbers.add(match[1]);
  return numbers.size;
}

/** Numbered items plus real answer slots (brackets, underscores, tianzi cells). */
function answerSlots(section: string): number {
  const brackets = (section.match(/[（(][\s　]*[)）]/g) ?? []).length;
  const underscores = (section.match(/_{3,}/g) ?? []).length;
  let tianzi = 0;
  for (const match of section.matchAll(/<!--tianzi(?:-groups)?:\s*([^>]*?)-->/g)) {
    const body = match[1];
    const cells = /^\s*\d+\s*$/.test(body) ? Number(body.trim()) : body.split('|').filter((item) => item.trim()).length;
    tianzi += Number.isFinite(cells) ? cells : 0;
  }
  return Math.max(numberedItems(section), brackets, underscores, tianzi);
}

/** Check explicit promises in exam question sections; this is not a general factual-quality judge. */
export function documentIssue(content: string, query: string): string | null {
  if (!content.trim()) return '文档正文为空';
  if (!/试卷|测试卷|测验卷|考试卷/.test(query + '\n' + content.slice(0, 200))) return null;
  const lines = questionPortion(content).split('\n');
  for (let index = 0; index < lines.length; index++) {
    // Example: 每空 2 分，共 16 分 promises eight answers, not one.
    const score = lines[index].match(/每(?:小题|题|空)\s*(\d+(?:\.\d+)?)\s*分[^\n]{0,30}?共\s*(\d+(?:\.\d+)?)\s*分/);
    if (!score) continue;
    const expected = Number(score[2]) / Number(score[1]);
    if (!Number.isInteger(expected) || expected < 2 || expected > 100) continue;
    let end = index + 1;
    while (end < lines.length && !/^\s*#{1,6}\s|^\s*[一二三四五六七八九十]+[、．]/.test(lines[end])) end++;
    const section = lines.slice(index + 1, end).join('\n');
    // Table layouts are not reliably countable; tianzi directives use `|` as a word separator.
    const tableRows = section.replace(/<!--tianzi(?:-groups)?:[^>]*-->/g, '');
    if (/^\s*\|.+\|\s*$/m.test(tableRows)) continue;
    const slots = answerSlots(section);
    // Only flag severe truncation; a section header's score promise is often approximate
    // (a 每空 1 分，共 12 分 section may legitimately contain eight answer cells).
    if (slots > 0 && slots * 2 <= expected) {
      return `题目数量不完整：该部分标注 ${expected} 题，实际仅生成 ${slots} 题`;
    }
  }
  return null;
}

/**
 * Continuations occasionally restart from the top instead of resuming the tail.
 * Detect that before merging, otherwise the draft is duplicated section by section.
 */
export function repeatedContinuation(existing: string, appended: string): boolean {
  if (!existing.trim() || !appended.trim()) return false;
  const normalize = (text: string) =>
    text.split('\n').map((line) => line.trim()).filter((line) => line.length >= 8);
  const seenLines = new Set(normalize(existing));
  const newLines = normalize(appended);
  if (newLines.length >= 3) {
    const repeatedLines = newLines.filter((line) => seenLines.has(line)).length;
    if (repeatedLines / newLines.length >= 0.5) return true;
  }
  const isHeading = (line: string) => /^#{1,6}\s+\S/.test(line);
  const allLines = (text: string) => text.split('\n').map((line) => line.trim()).filter(Boolean);
  const seenHeadings = new Set(allLines(existing).filter(isHeading));
  const newHeadings = allLines(appended).filter(isHeading);
  if (newHeadings.length >= 2) {
    const repeatedHeadings = newHeadings.filter((line) => seenHeadings.has(line)).length;
    if (repeatedHeadings / newHeadings.length >= 0.5) return true;
  }
  return false;
}

export function canExportDocument(opts: {
  content: string; finishReason: string; error: string; aborted: boolean; issue: string | null;
}): boolean {
  return Boolean(opts.content.trim()) && opts.finishReason === 'stop' && !opts.error && !opts.aborted && !opts.issue;
}
