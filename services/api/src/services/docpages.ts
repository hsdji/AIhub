import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { db, workspaceDirectory } from '../db';
import { HttpError } from '../http';

/**
 * 材料逐页文本与「学到哪儿」。
 *
 * 学生资料库里的教材在解析时按页落库（doc_pages），家长在源资料预览里逐页标
 * now（学习中）/ done（已学完）；多页可以同时 now，不互斥。
 * 出题范围 = 已学完 + 学习中页的正文；没标的页不参与；质量太低的页跳过并在练习前提示。
 */

export type PageStatus = 'todo' | 'now' | 'done';
export const PAGE_STATUSES: PageStatus[] = ['todo', 'now', 'done'];

export const PAGE_STATUS_LABEL: Record<PageStatus, string> = {
  todo: '未学习',
  now: '学习中',
  done: '已学完',
};

/** 一页去掉空白后不足这么多字，视为没识别出可用文字，出题时跳过 */
const LOW_TEXT_CHARS = 20;

export interface DocPageRow {
  doc_id: string;
  page_no: number;
  text: string;
  chars: number;
  quality: string;
  status: string;
  updated_at: string;
}

export interface PageTextInput {
  pageNo: number;
  text: string;
}

export function pageQualityOf(text: string): 'ok' | 'low' {
  const compact = (text || '').replace(/\s+/g, '');
  return compact.length >= LOW_TEXT_CHARS ? 'ok' : 'low';
}

/**
 * 解析出分页后整表替换；页号不变时保留家长已标的进度（重新索引不丢）。
 * 页号严格按顺序 1..n（空白页也保留占位，保证页号与原 PDF 页码对得上）。
 */
export function replaceDocPages(docId: string, pages: PageTextInput[], keepStatus = true): void {
  const clean = pages.slice(0, 400).map((page) => (page.text || '').trim());
  if (!clean.length) return;
  const prev = new Map<number, string>();
  if (keepStatus) {
    const rows = db
      .prepare('SELECT page_no, status FROM doc_pages WHERE doc_id = ?')
      .all(docId) as { page_no: number; status: string }[];
    rows.forEach((row) => prev.set(row.page_no, row.status));
  }
  const insert = db.prepare(
    'INSERT OR REPLACE INTO doc_pages (doc_id, page_no, text, chars, quality, status, updated_at) VALUES (?, ?, ?, ?, ?, ?, datetime(\'now\'))',
  );
  db.transaction(() => {
    db.prepare('DELETE FROM doc_pages WHERE doc_id = ?').run(docId);
    clean.forEach((text, index) => {
      const number = index + 1;
      insert.run(docId, number, text, text.length, pageQualityOf(text), prev.get(number) || 'todo');
    });
  })();
}

/**
 * 老材料（本功能上线前解析完、原文件已删）没有分页：用整篇正文建 1 页，
 * 至少能标「学到哪儿」；界面上会说明重新上传一次才能逐页。
 */
export function ensureSinglePage(docId: string, text: string): boolean {
  const existing = db.prepare('SELECT COUNT(*) AS n FROM doc_pages WHERE doc_id = ?').get(docId) as { n: number };
  if (existing.n > 0) return false;
  const clean = (text || '').trim();
  if (!clean) return false;
  db.prepare(
    'INSERT INTO doc_pages (doc_id, page_no, text, chars, quality, status) VALUES (?, 1, ?, ?, ?, \'todo\')',
  ).run(docId, clean, clean.length, pageQualityOf(clean));
  return true;
}

export function listDocPages(docId: string): DocPageRow[] {
  return db
    .prepare('SELECT * FROM doc_pages WHERE doc_id = ? ORDER BY page_no ASC')
    .all(docId) as DocPageRow[];
}

export function docPage(docId: string, pageNo: number): DocPageRow | undefined {
  return db
    .prepare('SELECT * FROM doc_pages WHERE doc_id = ? AND page_no = ?')
    .get(docId, pageNo) as DocPageRow | undefined;
}

export interface PageSummary {
  total: number;
  done: number;
  now: number;
  todo: number;
  low: number;
  /** 已标过的页数（现在学 + 已学完），练习中心的出题范围看这个 */
  marked: number;
}

function summaryOf(rows: { status: string; quality: string }[]): PageSummary {
  const summary: PageSummary = { total: rows.length, done: 0, now: 0, todo: 0, low: 0, marked: 0 };
  rows.forEach((row) => {
    if (row.status === 'done') summary.done += 1;
    else if (row.status === 'now') summary.now += 1;
    else summary.todo += 1;
    if (row.quality === 'low') summary.low += 1;
  });
  summary.marked = summary.done + summary.now;
  return summary;
}

export function docPageSummary(docId: string): PageSummary {
  const rows = db
    .prepare('SELECT status, quality FROM doc_pages WHERE doc_id = ?')
    .all(docId) as { status: string; quality: string }[];
  return summaryOf(rows);
}

/** 一个学科（可多个学生库）的页进度汇总：练习中心显示「已学完 2 页 · 学习中 2 页」 */
export function pageSummaryForKbs(kbIds: string[]): PageSummary {
  if (!kbIds.length) return summaryOf([]);
  const ph = kbIds.map(() => '?').join(',');
  const rows = db
    .prepare(
      `SELECT p.status, p.quality
         FROM doc_pages p JOIN documents d ON d.id = p.doc_id
        WHERE d.kb_id IN (${ph}) AND d.media_kind = '' AND d.status = 'ready'`,
    )
    .all(...kbIds) as { status: string; quality: string }[];
  return summaryOf(rows);
}

export function setPageStatus(docId: string, pageNo: number, status: PageStatus): DocPageRow | undefined {
  db.prepare("UPDATE doc_pages SET status = ?, updated_at = datetime('now') WHERE doc_id = ? AND page_no = ?").run(
    status,
    docId,
    pageNo,
  );
  return docPage(docId, pageNo);
}

/** 批量补标：只动还没标的页（todo），不动家长已经标过的 now/done；返回实际改了几页 */
export function bulkMarkPages(docId: string, upTo: number, status: PageStatus): number {
  const result = db
    .prepare(
      `UPDATE doc_pages SET status = ?, updated_at = datetime('now')
        WHERE doc_id = ? AND page_no <= ? AND status = 'todo'`,
    )
    .run(status, docId, upTo);
  return result.changes;
}

export interface MarkedPage {
  docId: string;
  docTitle: string;
  pageNo: number;
  status: 'now' | 'done';
  text: string;
  quality: string;
  unitId: string;
  unitName: string;
}

/** 出题范围：一个学科里已学完 + 学习中页，按「现在学」优先、材料上传顺序、页码排序 */
export function markedPagesForKbs(kbIds: string[]): MarkedPage[] {
  if (!kbIds.length) return [];
  const ph = kbIds.map(() => '?').join(',');
  const rows = db
    .prepare(
      `SELECT p.doc_id, p.page_no, p.text, p.quality, p.status,
              d.title AS doc_title, d.unit_id, COALESCE(u.name, '') AS unit_name
         FROM doc_pages p
         JOIN documents d ON d.id = p.doc_id
         LEFT JOIN units u ON u.id = d.unit_id
        WHERE d.kb_id IN (${ph}) AND d.media_kind = '' AND d.status = 'ready'
          AND p.status IN ('now', 'done')
        ORDER BY CASE p.status WHEN 'now' THEN 0 ELSE 1 END, d.created_at ASC, p.page_no ASC`,
    )
    .all(...kbIds) as {
    doc_id: string;
    page_no: number;
    text: string;
    quality: string;
    status: 'now' | 'done';
    doc_title: string;
    unit_id: string;
    unit_name: string;
  }[];
  return rows.map((row) => ({
    docId: row.doc_id,
    docTitle: row.doc_title,
    pageNo: row.page_no,
    status: row.status,
    text: row.text,
    quality: row.quality,
    unitId: row.unit_id || '',
    unitName: row.unit_name || '',
  }));
}

/* ------------------------------ 页图（预览用） ------------------------------ */

function docsDirectory(): string {
  return path.join(workspaceDirectory(), 'docs');
}

export function rawFileOf(docId: string): string {
  return path.join(docsDirectory(), `${docId}.raw`);
}

export function pageImageDir(docId: string): string {
  return path.join(docsDirectory(), 'pages', docId);
}

function pageImageFile(docId: string, pageNo: number): string {
  return path.join(pageImageDir(docId), `${pageNo}.jpg`);
}

export function removePageImages(docId: string): void {
  fs.rmSync(pageImageDir(docId), { recursive: true, force: true });
}

function runPdftoppm(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile('pdftoppm', args, { timeout: 60_000, maxBuffer: 4 * 1024 * 1024 }, (err) => {
      if (!err) {
        resolve();
        return;
      }
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') {
        reject(new HttpError(503, '服务器缺少 PDF 转图组件（poppler），暂时看不了页图；正文预览仍然可用'));
        return;
      }
      if ((err as NodeJS.ErrnoException & { killed?: boolean }).killed) {
        reject(new HttpError(504, '这一页转图超时，稍后再试或看正文预览'));
        return;
      }
      reject(new HttpError(500, '这一页转图失败，稍后再试'));
    });
  });
}

/**
 * PDF 页图按需转出并缓存：教材可能几十页，一次只转要看的那页，
 * 110dpi JPEG 够家长看清页码与题型，又不占太多磁盘。
 */
export async function renderPdfPageImage(docId: string, pageNo: number): Promise<string> {
  const cached = pageImageFile(docId, pageNo);
  if (fs.existsSync(cached)) return cached;
  const raw = rawFileOf(docId);
  if (!fs.existsSync(raw)) {
    throw new HttpError(404, '这份材料的原文件已不在服务器上，看不了页图（正文预览仍可用）');
  }
  fs.mkdirSync(pageImageDir(docId), { recursive: true });
  const prefix = path.join(pageImageDir(docId), `render-${pageNo}`);
  await runPdftoppm([
    '-f',
    String(pageNo),
    '-l',
    String(pageNo),
    '-r',
    '110',
    '-jpeg',
    '-jpegopt',
    'quality=72',
    '-singlefile',
    raw,
    prefix,
  ]);
  const produced = `${prefix}.jpg`;
  if (!fs.existsSync(produced)) {
    throw new HttpError(404, '这一页没有可渲染的内容');
  }
  fs.renameSync(produced, cached);
  return cached;
}
