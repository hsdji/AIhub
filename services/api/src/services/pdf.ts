import puppeteer from 'puppeteer-core';
import { generateIllustration } from './illustrations';

/** 简易 Markdown → HTML，仅覆盖简历常用语法，避免额外依赖 */
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function inlineText(text: string): string {
  return escapeHtml(text)
    // 兼容模型用 <br> 留答题空白：转义后还原成真实换行
    .replace(/&lt;br\s*\/?&gt;/gi, '<br/>')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`(.+?)`/g, '<code>$1</code>');
}

function figureHtml(alt: string, src: string): string {
  // 外链图片在服务器上不可达，统一降级为占位框，避免 PDF 出现空白和 Markdown 原文
  if (!/^data:image\//i.test(src)) {
    return `<figure class="illus illus--missing"><div class="illus-note">插图暂不可用</div></figure>`;
  }
  return `<figure class="illus"><img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}"/></figure>`;
}

/** 答题空白：<!--blank:30mm-->，默认 25mm，支持 mm/cm/行，最多 120mm */
function blankHeight(payload?: string): string {
  const text = (payload ?? '').trim();
  const match = text.match(/^(\d+(?:\.\d+)?)\s*(mm|cm|行|line)?$/i);
  if (!match) return '25mm';
  const value = Number(match[1]);
  const unit = (match[2] ?? 'mm').toLowerCase();
  const mm = unit === 'cm' ? value * 10 : unit === '行' || unit === 'line' ? value * 8 : value;
  return `${Math.round(Math.min(Math.max(mm, 4), 120) * 10) / 10}mm`;
}

function blankHtml(payload?: string): string {
  return `<div class="blank-space" style="height:${blankHeight(payload)}"></div>`;
}

function inline(text: string): string {
  // 图片（内嵌插图/外链）与答题空白指令统一切分，避免被当成普通文本转义
  const token = /!\[([^\]]*)\]\(([^)\s]+)\)|<!--\s*blank(?:\s*:\s*([^>]*))?-->/gi;
  const out: string[] = [];
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = token.exec(text))) {
    out.push(inlineText(text.slice(last, match.index)));
    if (text[match.index] === '!') {
      out.push(figureHtml(match[1] ?? '', match[2] ?? ''));
    } else {
      out.push(`<span class="blank-space" style="height:${blankHeight(match[3])}"></span>`);
    }
    last = token.lastIndex;
  }
  out.push(inlineText(text.slice(last)));
  return out.join('');
}

/** 短算式（口算/计算题）识别：用于把「一题一行」合并成一行多列 */
function isShortMath(text: string): boolean {
  const value = text.trim();
  const length = Array.from(value).length;
  if (length > 26) return false;
  const cjk = (value.match(/[\u4e00-\u9fff]/g) ?? []).length;
  if (cjk > 4) return false;
  return (
    /[=＝]\s*$/.test(value) ||
    /[0-9]\s*[-+＋－×÷xX*/]\s*[0-9]/.test(value) ||
    /[0-9]\s*[○<>＜＞]\s*[0-9]/.test(value) ||
    (/□/.test(value) && /[-+＋－×÷＝=]/.test(value)) ||
    /（\s*）|\(\s*\)/.test(value)
  );
}

interface MathItem {
  num: string;
  text: string;
}

/** 拆出一行内的多道带题号小题，如「1. 9＋6＝　　2. 8＋4＝」 */
function parseMathItems(line: string): MathItem[] {
  const marker = /(?:^|\s)(\d{1,2})\s*[.、)．]\s+/g;
  const matches = [...line.matchAll(marker)];
  const items: MathItem[] = [];
  for (let index = 0; index < matches.length; index += 1) {
    const match = matches[index]!;
    const start = (match.index ?? 0) + match[0].length;
    const end = index + 1 < matches.length ? matches[index + 1]!.index! : line.length;
    const text = line.slice(start, end).trim();
    if (text) items.push({ num: match[1]!, text });
  }
  return items;
}

function mathColumns(items: string[]): number {
  // 按去掉题号与空格后的实际字符宽度选列数：短算式 4 列，稍长 3 列，其余 2 列
  const longest = items.reduce((max, item) => {
    const compact = Array.from(item.replace(/^\s*\d+\s*[.、)．]\s*/, '').replace(/\s+/g, '')).length;
    return Math.max(max, compact);
  }, 0);
  if (longest <= 7) return 4;
  if (longest <= 11) return 3;
  return 2;
}

function renderMathGrid(items: string[]): string {
  const columns = mathColumns(items);
  return `<div class="math-grid" style="grid-template-columns:repeat(${columns},1fr)">${items
    .map((item) => `<div class="math-item">${inline(item)}</div>`)
    .join('')}</div>`;
}

function splitCells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

function isDelimiterRow(cells: string[]): boolean {
  return cells.length > 0 && cells.every((cell) => /^:?-{1,}:?$/.test(cell));
}

function cellAlignments(cells: string[]): string[] {
  return cells.map((cell) => {
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    return left ? 'left' : '';
  });
}

/** 解析 <!--tianzi:...--> 的载荷：纯数字表示格子数量，否则每个汉字一格并作为示范字 */
function tianziCells(payload: string): string[] {
  const text = payload.trim();
  if (!text) return [];
  if (/^\d+$/.test(text)) {
    return Array.from({ length: Math.min(Number(text), 80) }, () => '');
  }
  return Array.from(text)
    .filter((char) => char.trim().length > 0)
    .slice(0, 80);
}

/** A4 内容宽 180mm，8 个 20mm 方格正好排满一行 */
const TZ_PER_ROW = 8;

function cellSpan(char: string): string {
  return `<span class="tz-cell">${char ? escapeHtml(char) : ''}</span>`;
}

function tianziRowHtml(cells: string[], fill: boolean): string {
  return `<div class="tz-row${fill ? ' tz-row--fill' : ' tz-row--inline'}">${cells.map(cellSpan).join('')}</div>`;
}

function renderTianzi(payload: string): string {
  const cells = tianziCells(payload);
  if (!cells.length) return '';
  // 不足一行：保持 20mm 方格原尺寸（用于题中空格），不拉伸
  if (cells.length < TZ_PER_ROW) return tianziRowHtml(cells, false);
  // 成行书写格：每行固定 8 格并补满末行，保证每行都是满行
  const rows: string[] = [];
  for (let start = 0; start < cells.length; start += TZ_PER_ROW) {
    const slice = cells.slice(start, start + TZ_PER_ROW);
    while (slice.length < TZ_PER_ROW) slice.push('');
    rows.push(tianziRowHtml(slice, true));
  }
  return rows.join('');
}

function tianziGroupHtml(labelHtml: string, cells: string[]): string {
  if (!cells.length) return '';
  return `<div class="tz-group"><div class="tz-label">${labelHtml}</div><div class="tz-row tz-row--inline">${cells.map(cellSpan).join('')}</div></div>`;
}

/**
 * 看拼音写词语等成组书写格：
 * <!--tianzi-groups:chūn tiān|xiǎo niǎo|huā duǒ-->，一组 = 拼音标签 + 若干空田字格。
 * 同一行自动排列多组，避免一组占一整行。可用 label=词语 显式指定格子数。
 */
function renderTianziGroups(payload: string): string {
  const groups = payload
    .split('|')
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 48)
    .map((item) => {
      const separator = item.indexOf('=');
      const rawLabel = (separator >= 0 ? item.slice(0, separator) : item).trim();
      const word = (separator >= 0 ? item.slice(separator + 1) : '').trim();
      // 去掉题号，题号不计入音节数
      const label = rawLabel.replace(/^\s*\d+\s*[.、)．]\s*/, '');
      const syllables = label.split(/\s+/).filter(Boolean).length;
      const count = Math.min(Math.max(word ? Array.from(word).length : syllables, 1), 8);
      return tianziGroupHtml(
        escapeHtml(rawLabel),
        Array.from({ length: count }, () => ''),
      );
    });
  if (!groups.length) return '';
  return `<div class="tz-groups">${groups.join('')}</div>`;
}

function tianziDirectivePayload(text: string): string | null {
  const match = text.trim().match(/^<!--\s*tianzi\s*:\s*([^>]*)-->$/i);
  return match ? match[1]! : null;
}

/** 「词语 + 下一行田字格」连续出现时，把词语本身当作分组标签 */
function tianziGroupLabel(text: string): string | null {
  const label = text.trim();
  if (!label || label.length > 60) return null;
  if (/^(#{1,4}\s|```|<!--|===pagebreak===)/i.test(label)) return null;
  if (/^(---+|\*\*\*+)$/.test(label)) return null;
  if (label.includes('|')) return null;
  return label.replace(/^\s*[-*+]\s+/, '');
}

/** 四线三格：整行贯通的长格带，可选示范文字 */
function renderSizi(text: string): string {
  const label = escapeHtml(text.replace(/\s+/g, ' ').trim());
  return `<div class="sz-row"><span class="sz-text">${label}</span></div>`;
}

export function markdownToHtml(markdown: string): string {
  // 制表符按 4 格展开：HTML 里连续的空白字符会被折叠，转成空格后配合 pre-wrap 才能还原对齐
  const lines = markdown.replace(/\r\n/g, '\n').replace(/\t/g, '    ').split('\n');
  const out: string[] = [];
  let list: 'ul' | 'ol' | null = null;
  const closeList = () => {
    if (list) {
      out.push(`</${list}>`);
      list = null;
    }
  };

  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index] ?? '';
    const line = raw.trimEnd();
    if (!line.trim()) {
      closeList();
      continue;
    }
    const fence = line.trim().match(/^```([A-Za-z0-9_-]*)\s*$/);
    if (fence) {
      closeList();
      const lang = fence[1]!.toLowerCase();
      const buf: string[] = [];
      index += 1;
      while (index < lines.length && !/^```\s*$/.test((lines[index] ?? '').trim())) {
        buf.push(lines[index] ?? '');
        index += 1;
      }
      if (lang === 'tianzi') {
        const markup = renderTianzi(buf.join(' '));
        if (markup) out.push(markup);
      } else if (lang === 'tianzi-groups' || lang === 'tianzi_groups') {
        const markup = renderTianziGroups(buf.join(' '));
        if (markup) out.push(markup);
      } else if (lang === 'sizi') {
        out.push(renderSizi(buf.join(' ')));
      } else if (lang === 'html') {
        // 允许模型直接给出 HTML 片段（执行内联脚本），用于复杂的自定义排版
        out.push(buf.join('\n'));
      } else {
        out.push(`<pre><code>${escapeHtml(buf.join('\n'))}</code></pre>`);
      }
      continue;
    }
    if (/^\s*(---+|\*\*\*+)\s*$/.test(line)) {
      closeList();
      out.push('<hr/>');
      continue;
    }
    // 分页符：单独一行 <!--pagebreak-->（或 ===pagebreak===）在此处另起新页
    if (/^\s*(<!--\s*pagebreak\s*-->|===pagebreak===)\s*$/i.test(line.trim())) {
      closeList();
      out.push('<div class="page-break"></div>');
      continue;
    }
    // 答题空白：<!--blank:30mm-->，生成真正的竖向留白
    const blankDirective = line.trim().match(/^<!--\s*blank(?:\s*:\s*([^>]*))?-->$/i);
    if (blankDirective) {
      closeList();
      out.push(blankHtml(blankDirective[1]));
      continue;
    }
    // 兼容旧试卷用整行 <br> 堆叠留白：换算成真实空白高度（每个 <br> 约 6mm）
    const brOnly = line.trim().match(/^(?:<br\s*\/?>\s*)+$/i);
    if (brOnly) {
      const count = (brOnly[0].match(/<br/gi) ?? []).length;
      closeList();
      out.push(`<div class="blank-space" style="height:${Math.min(Math.max(count * 6, 4), 120)}mm"></div>`);
      continue;
    }
    // 田字格 / 四线三格：单独一行指令，渲染成真正的方格，而不是表格或 □
    const tianziGroups = line.trim().match(/^<!--\s*tianzi[-_]groups\s*:\s*([^>]*)-->$/i);
    if (tianziGroups) {
      closeList();
      const markup = renderTianziGroups(tianziGroups[1]!);
      if (markup) out.push(markup);
      continue;
    }
    const tianzi = line.trim().match(/^<!--\s*tianzi\s*:\s*([^>]*)-->$/i);
    if (tianzi) {
      closeList();
      const markup = renderTianzi(tianzi[1]!);
      if (markup) out.push(markup);
      continue;
    }
    const sizi = line.trim().match(/^<!--\s*sizi(?:\s*:\s*([^>]*))?-->$/i);
    if (sizi) {
      closeList();
      out.push(renderSizi(sizi[1] ?? ''));
      continue;
    }
    // 兼容模型仍按「词语一行 + 田字格一行」输出的旧格式：
    // 连续出现两组以上时，合并成同一行的分组书写格
    if (tianziDirectivePayload(lines[index + 1] ?? '') !== null && tianziGroupLabel(line)) {
      const pairs: { label: string; payload: string }[] = [];
      let cursor = index;
      while (cursor < lines.length) {
        const payload = tianziDirectivePayload(lines[cursor + 1] ?? '');
        const label = tianziGroupLabel(lines[cursor] ?? '');
        if (payload === null || !label) break;
        pairs.push({ label, payload });
        cursor += 2;
        while (cursor < lines.length && !(lines[cursor] ?? '').trim()) cursor += 1;
      }
      if (pairs.length >= 2) {
        closeList();
        const groups = pairs
          .map((pair) => tianziGroupHtml(inline(pair.label), tianziCells(pair.payload)))
          .filter(Boolean);
        if (groups.length) out.push(`<div class="tz-groups">${groups.join('')}</div>`);
        index = cursor - 1;
        continue;
      }
    }
    const heading = line.match(/^(#{1,4})\s+(.*)$/);
    if (heading) {
      closeList();
      const level = heading[1]!.length;
      out.push(`<h${level}>${inline(heading[2]!)}</h${level}>`);
      continue;
    }
    const bullet = line.match(/^\s*[-*+]\s+(.*)$/);
    if (bullet) {
      if (list !== 'ul') {
        closeList();
        out.push('<ul>');
        list = 'ul';
      }
      out.push(`<li>${inline(bullet[1]!)}</li>`);
      continue;
    }
    // 口算/计算题：连续多道短算式合并成一行多列，避免每题独占一行
    const lineMath = parseMathItems(line);
    if (lineMath.length && lineMath.every((item) => isShortMath(item.text))) {
      const items: MathItem[] = [];
      let cursor = index;
      while (cursor < lines.length) {
        let probe = cursor;
        while (probe < lines.length && !(lines[probe] ?? '').trim()) probe += 1;
        const parsed = parseMathItems((lines[probe] ?? '').trim());
        if (!parsed.length || !parsed.every((item) => isShortMath(item.text))) break;
        items.push(...parsed);
        cursor = probe + 1;
      }
      if (items.length >= 2) {
        closeList();
        out.push(renderMathGrid(items.map((item) => `${item.num}. ${item.text}`)));
        index = cursor - 1;
        continue;
      }
    }
    const ordered = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (ordered) {
      if (list !== 'ol') {
        closeList();
        out.push('<ol>');
        list = 'ol';
      }
      out.push(`<li>${inline(ordered[1]!)}</li>`);
      continue;
    }
    const quote = line.match(/^\s*>\s?(.*)$/);
    if (quote) {
      closeList();
      out.push(`<blockquote>${inline(quote[1]!)}</blockquote>`);
      continue;
    }
    // GFM 表格：本行含 |，且下一行是 |---|---| 分隔行
    const delimiter = splitCells(lines[index + 1] ?? '');
    if (line.includes('|') && isDelimiterRow(delimiter)) {
      closeList();
      const head = splitCells(line);
      const align = cellAlignments(delimiter);
      const columns = Math.max(head.length, delimiter.length);
      const rowHtml = (cells: string[], tag: 'th' | 'td') =>
        `<tr>${Array.from({ length: columns }, (_, column) => {
          const text = cells[column] ?? '';
          const alignment = align[column];
          const cls = alignment ? ` class="ta-${alignment}"` : '';
          return `<${tag}${cls}>${text ? inline(text) : '&nbsp;'}</${tag}>`;
        }).join('')}</tr>`;
      const body: string[][] = [];
      let cursor = index + 2;
      while (cursor < lines.length && (lines[cursor] ?? '').trim() && (lines[cursor] ?? '').includes('|')) {
        body.push(splitCells(lines[cursor] ?? ''));
        cursor += 1;
      }
      // 兜底：整张表都是空白单元格时，视为想在纸上画书写格，按行画田字格
      const blank = (text: string) => !text.replace(/[\s\u3000]/g, '');
      if ([...head, ...body.flat()].every(blank)) {
        const cells = Array.from({ length: columns }, () => '');
        const fill = columns >= 6;
        for (let row = 0; row < 1 + body.length; row += 1) {
          out.push(tianziRowHtml(cells, fill));
        }
        index = cursor - 1;
        continue;
      }
      out.push('<table>');
      // 表头全空时只是占位行，省略 thead，避免空白标题行占掉答题空间
      if (!head.every(blank)) out.push(`<thead>${rowHtml(head, 'th')}</thead>`);
      if (body.length) out.push(`<tbody>${body.map((cells) => rowHtml(cells, 'td')).join('')}</tbody>`);
      out.push('</table>');
      index = cursor - 1;
      continue;
    }
    closeList();
    // 兜底：模型仍在用 □ 占位时，按占位符数量画田字格
    if (/^[\s□■◻◼]+$/.test(line) && /[□■◻◼]/.test(line)) {
      const count = (line.match(/[□■◻◼]/g) ?? []).length;
      const markup = renderTianzi(String(count));
      if (markup) {
        out.push(markup);
        continue;
      }
    }
    out.push(`<p>${inline(line)}</p>`);
  }
  closeList();
  return out.join('\n');
}

export const PRINT_CSS = `
* { box-sizing: border-box; }
body {
  margin: 0;
  font-family: "Noto Sans CJK SC", "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif;
  font-size: 12.5px;
  line-height: 1.72;
  color: #1f2937;
}
h1 { font-size: 23px; margin: 0 0 8px; text-align: center; letter-spacing: 1px; color: #0f172a; }
h2 {
  font-size: 15px;
  margin: 18px 0 6px;
  padding-bottom: 4px;
  border-bottom: 1px solid #d7dde9;
  color: #0f172a;
}
h3 { font-size: 13.5px; margin: 10px 0 4px; color: #111827; }
h4 { font-size: 13px; margin: 8px 0 4px; }
p { margin: 4px 0; }
/* 保留模型输出的空格/制表符对齐（试卷卷头、题号间距） */
p, li, td, th, blockquote { white-space: pre-wrap; overflow-wrap: anywhere; }
ul, ol { margin: 4px 0; padding-left: 20px; }
li { margin: 2px 0; }
hr { border: none; border-top: 1px solid #e5e7eb; margin: 10px 0; }
strong { font-weight: 600; color: #111827; }
code {
  font-family: ui-monospace, "SFMono-Regular", Menlo, monospace;
  background: #f3f4f6;
  padding: 0 3px;
  border-radius: 3px;
  font-size: 12px;
}
pre {
  margin: 6px 0;
  padding: 8px 10px;
  background: #f6f8fa;
  border: 1px solid #e5e7eb;
  border-radius: 4px;
  font-family: ui-monospace, "SFMono-Regular", Menlo, monospace;
  font-size: 11.5px;
  line-height: 1.5;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
pre code { background: none; padding: 0; font-size: inherit; }
blockquote {
  margin: 6px 0;
  padding-left: 10px;
  border-left: 3px solid #cbd5e1;
  color: #475569;
}
/* 表格：等宽单元格 + 通栏，空单元格留出可书写的格子 */
table {
  width: 100%;
  margin: 8px 0;
  border-collapse: collapse;
  table-layout: fixed;
}
th, td {
  height: 26px;
  padding: 4px 6px;
  border: 1px solid #94a3b8;
  text-align: center;
  vertical-align: middle;
  font-size: 12px;
}
th { background: #f1f5f9; font-weight: 600; }
tr { break-inside: avoid; page-break-inside: avoid; }
thead { display: table-header-group; }
.ta-left { text-align: left; }
.ta-right { text-align: right; }
.ta-center { text-align: center; }
/* 田字格：20mm 方格 + 居中实线十字；每行 8 格排满内容宽 */
.tz-row {
  display: flex;
  margin: 4mm 0;
  break-inside: avoid;
  page-break-inside: avoid;
}
.tz-row--inline { flex-wrap: wrap; gap: 3mm; }
/* 每行 8 格固定 20mm，剩余宽度均分到格间，整行始终排满 */
.tz-row--fill { width: 100%; justify-content: space-between; }
.tz-cell {
  width: 20mm;
  height: 20mm;
  flex: 0 0 20mm;
  border: 0.4mm solid #333;
  box-sizing: border-box;
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  font-family: "KaiTi", "楷体", "Noto Serif CJK SC", serif;
  font-size: 14mm;
  line-height: 1;
  color: #e8a0a0;
  break-inside: avoid;
  page-break-inside: avoid;
}
.tz-cell::before {
  content: "";
  position: absolute;
  left: 50%;
  top: 0;
  bottom: 0;
  border-left: 0.2mm solid #b9b9b9;
  transform: translateX(-50%);
}
.tz-cell::after {
  content: "";
  position: absolute;
  top: 50%;
  left: 0;
  right: 0;
  border-top: 0.2mm solid #b9b9b9;
  transform: translateY(-50%);
}
/* 看拼音写词语等成组书写格：同一行自动排多组 */
.tz-groups {
  display: flex;
  flex-wrap: wrap;
  gap: 3mm;
  margin: 3mm 0 5mm;
  break-inside: avoid;
  page-break-inside: avoid;
}
/* 组内两格贴紧一些，一行可排 4 组两字词语 */
.tz-group .tz-row--inline { gap: 1.5mm; }
.tz-group {
  break-inside: avoid;
  page-break-inside: avoid;
}
.tz-label {
  margin-bottom: 1.2mm;
  font-size: 11px;
  line-height: 1.4;
  text-align: center;
  white-space: nowrap;
  color: #1f2937;
}
/* 四线三格：整行贯通的长格带 */
.sz-row {
  position: relative;
  height: 24mm;
  margin: 5mm 0;
  padding: 8mm 4mm 0;
  background-image:
    linear-gradient(#333, #333),
    linear-gradient(#999, #999),
    linear-gradient(#999, #999),
    linear-gradient(#333, #333);
  background-size: 100% 0.4mm, 100% 0.25mm, 100% 0.25mm, 100% 0.4mm;
  background-position: 0 0, 0 8mm, 0 16mm, 0 100%;
  background-repeat: no-repeat;
  font-family: "KaiTi", "楷体", "Comic Sans MS", serif;
  font-size: 8mm;
  line-height: 8mm;
  color: #e8a0a0;
  break-inside: avoid;
  page-break-inside: avoid;
}
.sz-text { position: relative; z-index: 1; letter-spacing: 2mm; }
/* 答题空白：真实占位高度，不依赖 <br> 堆叠 */
.blank-space {
  display: block;
  width: 100%;
  break-inside: avoid;
  page-break-inside: avoid;
}
/* 插图：内嵌 data URI，限高避免整页被图片占满 */
.illus {
  margin: 4mm 0;
  text-align: center;
  break-inside: avoid;
  page-break-inside: avoid;
}
.illus img {
  max-width: 100%;
  max-height: 88mm;
  object-fit: contain;
}
.illus--missing {
  border: 0.3mm dashed #cbd5e1;
  border-radius: 3mm;
  padding: 10mm 4mm;
}
.illus-note { color: #94a3b8; font-size: 11px; }
/* 口算题网格：短算式一行排 2~4 道 */
.math-grid {
  display: grid;
  column-gap: 5mm;
  row-gap: 2.5mm;
  margin: 3mm 0;
}
.math-item {
  min-height: 7mm;
  line-height: 1.8;
  break-inside: avoid;
  page-break-inside: avoid;
}
/* 分页符：科目/章节单独成页 */
.page-break {
  break-after: page;
  page-break-after: always;
  height: 0;
}
`;

/** 模型直接输出完整 HTML 文档（或 ```html 包裹）时，原样渲染，不再按 Markdown 转义 */
function htmlDocumentOf(content: string): string | null {
  let text = content.trim();
  const fenced = text.match(/^```html\s*\n([\s\S]*?)\n```\s*$/i);
  if (fenced) text = fenced[1]!.trim();
  if (!/^(<!doctype\s+html|<html[\s>])/i.test(text)) return null;
  if (!/<meta[^>]+charset/i.test(text) && /<head[^>]*>/i.test(text)) {
    text = text.replace(/<head[^>]*>/i, (match) => `${match}<meta charset="utf-8"/>`);
  }
  return text;
}

const MAX_ILLUSTRATIONS = 3;

async function illustrationMarkdown(
  alt: string,
  description: string,
  signal?: AbortSignal,
): Promise<string> {
  const image = await generateIllustration(description, signal);
  if (!image) return `![${alt}](missing)`;
  return `![${alt}](data:${image.mime};base64,${image.base64})`;
}

/**
 * 把试卷里的插图指令/外链图片替换成可内嵌的 data URI：
 * - <!--illustration:画面描述--> 调用文生图生成真实插图
 * - ![描述](https://外链) 改用描述生成插图（服务器访问不了外网图片）
 * 失败或超量时降级成占位框。
 */
export async function resolveIllustrations(markdown: string, signal?: AbortSignal): Promise<string> {
  if (!/<!--\s*illustration\s*:|!\[[^\]]*\]\(https?:/i.test(markdown)) return markdown;

  let text = markdown;
  let count = 0;

  const directive = /<!--\s*illustration\s*:\s*([^>]*)-->/gi;
  const parts: string[] = [];
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = directive.exec(text))) {
    parts.push(text.slice(last, match.index));
    const description = (match[1] ?? '').trim();
    if (description && count < MAX_ILLUSTRATIONS) {
      count += 1;
      parts.push(await illustrationMarkdown('插图', description, signal));
    } else {
      parts.push('![插图](missing)');
    }
    last = directive.lastIndex;
  }
  parts.push(text.slice(last));
  text = parts.join('');

  const image = /!\[([^\]]*)\]\(([^)\s]+)\)/g;
  const out: string[] = [];
  last = 0;
  while ((match = image.exec(text))) {
    const alt = (match[1] ?? '').trim();
    const src = match[2] ?? '';
    out.push(text.slice(last, match.index));
    if (/^data:image\//i.test(src) || src === 'missing' || count >= MAX_ILLUSTRATIONS) {
      out.push(match[0]);
    } else {
      count += 1;
      out.push(
        await illustrationMarkdown(
          alt || '插图',
          alt || '与题目内容相符的儿童生活场景',
          signal,
        ),
      );
    }
    last = image.lastIndex;
  }
  out.push(text.slice(last));
  return out.join('');
}

export interface RenderPdfOptions {
  signal?: AbortSignal;
  /** 插图生成较慢，渲染前先通知调用方（例如在聊天里提示进度） */
  onNotice?: (message: string) => void;
}

/** 用无头 Chromium 把 Markdown 渲染成 A4 PDF */
export async function renderMarkdownPdf(
  markdown: string,
  title: string,
  options: RenderPdfOptions = {},
): Promise<Buffer> {
  const document = htmlDocumentOf(markdown);
  // 完整 HTML 文档原样渲染；Markdown 才解析插图指令并生成真实图片
  let content = markdown;
  if (!document && /<!--\s*illustration\s*:|!\[[^\]]*\]\(https?:/i.test(content)) {
    options.onNotice?.('正在生成试卷插图，约需 1-3 分钟…');
    content = await resolveIllustrations(content, options.signal);
  }
  const html = document ?? `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"/><title>${escapeHtml(title)}</title><style>${PRINT_CSS}</style></head>
<body>${markdownToHtml(content)}</body>
</html>`;

  // setContent 是纯静态 HTML，没有网络请求。waitUntil: networkidle0 在部分
  // Chromium 环境里会因为 load 事件与监听器安装的竞态永远等不到而 30s 超时，
  // 因此改为 domcontentloaded，并阻断全部请求 + 放宽超时，失败再重试一次。
  const renderOnce = async (): Promise<Buffer> => {
    const browser = await puppeteer.launch({
      executablePath: process.env.CHROME_PATH || '/usr/bin/chromium',
      headless: true,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu',
        '--font-render-hinting=none',
      ],
    });
    try {
      const page = await browser.newPage();
      await page.setRequestInterception(true);
      page.on('request', (req) => {
        // 内嵌图片是 data: URI，不经过网络，放行；其余外部请求全部阻断
        if (/^(data:|blob:|about:)/i.test(req.url())) {
          void req.continue().catch(() => undefined);
          return;
        }
        void req.abort().catch(() => undefined);
      });
      await page.setContent(html, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      // 等内嵌图片解码完成，避免 PDF 出现空白图位
      await page
        .evaluate(
            'Promise.all(Array.from(document.images).filter(function (img) { return !img.complete; }).map(function (img) { return new Promise(function (resolve) { img.addEventListener("load", resolve); img.addEventListener("error", resolve); }); })).then(function () { return true; })',
        )
        .catch(() => undefined);
      return Buffer.from(
        await page.pdf({
          format: 'A4',
          printBackground: true,
          margin: { top: '14mm', bottom: '14mm', left: '15mm', right: '15mm' },
          timeout: 60_000,
        }),
      );
    } finally {
      await browser.close();
    }
  };

  try {
    return await renderOnce();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (!/timeout|timed out|Target closed|Session closed/i.test(message)) throw err;
    return renderOnce();
  }
}

/** 简历导出：与通用 Markdown 导出共用渲染逻辑 */
export async function renderResumePdf(markdown: string, title: string): Promise<Buffer> {
  return renderMarkdownPdf(markdown, title);
}
