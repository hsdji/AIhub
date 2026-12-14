import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import mammoth from 'mammoth';
import { unzipSync } from 'fflate';
import pdfParse from 'pdf-parse/lib/pdf-parse.js';
import { HttpError } from '../http';
import { IMAGE_EXTENSIONS, validateImage } from './images';

export interface ExtractedDoc {
  text: string;
  title: string;
  /** 逐页正文：教材按页打标、按页出题都靠它；非 PDF/图片材料没有这一项 */
  pages?: { pageNo: number; text: string }[];
}

export interface ExtractOptions {
  /** 扫描版 PDF 自动 OCR，仅知识库后台解析开启，避免阻塞上传请求 */
  ocr?: boolean;
}

/** 提取出的文字少于该长度时，视为扫描件并走 OCR */
const OCR_MIN_TEXT = 100;
/** 单次 OCR 最多处理页数，避免超大文件长时间占用 CPU */
const OCR_MAX_PAGES = 300;
const OCR_DPI = 150;

function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s{2,}/g, ' ');
}

function runCommand(command: string, args: string[], signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { maxBuffer: 16 * 1024 * 1024, timeout: 120_000, ...(signal ? {signal}: {}) }, (err, stdout, stderr) => {
      if (err) {
        const detail = (err as NodeJS.ErrnoException).code === 'ENOENT'
          ? '服务器缺少 OCR 组件，请管理员安装 tesseract-ocr 及 chi_sim、eng 语言包'
          : (err as NodeJS.ErrnoException & { killed?: boolean }).killed ? 'OCR 识别超时，请缩小图片后重试'
          : (stderr || err.message || '').trim().slice(0, 200);
        reject(new Error(detail || `${command} 执行失败`));
        return;
      }
      resolve(stdout);
    });
  });
}

// Bound OCR CPU/RAM use for the small-server deployment. Pending work also has a deadline.
let activeOcr = 0;
interface OcrWaiter { grant: () => void; timer: ReturnType<typeof setTimeout> }
const ocrWaiters: OcrWaiter[] = [];
function releaseOcr(): void {
  activeOcr--;
  const next = ocrWaiters.shift();
  if (next) { clearTimeout(next.timer); next.grant(); }
}
async function acquireOcr(signal?: AbortSignal): Promise<() => void> {
  if(signal?.aborted)throw new Error('识别已停止');
  if (activeOcr < 2) { activeOcr++; return releaseOcr; }
  if (ocrWaiters.length >= 8) throw new HttpError(429, '照片识别任务较多，请稍后重试');
  return new Promise((resolve, reject) => {
    const abort=()=>{const index=ocrWaiters.indexOf(entry);if(index<0)return;ocrWaiters.splice(index,1);clearTimeout(entry.timer);reject(new Error('识别已停止'));};
    const entry: OcrWaiter = {
      grant: () => {signal?.removeEventListener('abort',abort);activeOcr++;resolve(releaseOcr);},
      timer: setTimeout(() => {
        const index = ocrWaiters.indexOf(entry);
        if (index >= 0) ocrWaiters.splice(index, 1);
        signal?.removeEventListener('abort',abort);reject(new HttpError(429, '照片识别等待超时，请稍后重试'));
      }, 30000),
    };
    ocrWaiters.push(entry);signal?.addEventListener('abort',abort,{once:true});
  });
}
async function tesseractText(file: string, mode: string, signal?: AbortSignal): Promise<string> {
  const release = await acquireOcr(signal);
  try { return await runCommand('tesseract', [file, 'stdout', '-l', process.env.OCR_LANGUAGES || 'chi_sim+eng', '--psm', mode],signal); }
  finally { release(); }
}

function pageNumber(file: string): number {
  const match = file.match(/(\d+)\.jpe?g$/i);
  return match ? Number(match[1]) : 0;
}

interface PdfTextItem {
  str: string;
  transform: number[];
}

interface PdfPageLike {
  getTextContent(options?: {
    normalizeWhitespace?: boolean;
    disableCombineTextItems?: boolean;
  }): Promise<{ items: PdfTextItem[] }>;
}

/**
 * 和 pdf-parse 默认的逐页渲染保持一致（按纵坐标换行），
 * 区别只是把每页文本单独留下来，用于「学到哪一页」的落库。
 */
function renderPdfPageText(pageData: PdfPageLike): Promise<string> {
  return pageData
    .getTextContent({ normalizeWhitespace: false, disableCombineTextItems: false })
    .then((textContent) => {
      let lastY: number | undefined;
      let text = '';
      for (const item of textContent.items) {
        if (lastY === item.transform[5] || !lastY) text += item.str;
        else text += '\n' + item.str;
        lastY = item.transform[5];
      }
      return text;
    });
}

/** Read only bounded XML entries; reject zip bombs before allocating expanded buffers. */
function officeText(buffer: Buffer, ext: string): string {
  let expanded = 0;
  const entries = unzipSync(buffer, { filter: entry => {
    if (entry.originalSize > 8 * 1024 * 1024) throw new HttpError(413, 'Office 文件解压后过大，请拆分');
    expanded += entry.originalSize;
    if (expanded > 24 * 1024 * 1024) throw new HttpError(413, 'Office 文件解压后过大，请拆分');
    return ext === '.xlsx' ? /^xl\/(sharedStrings\.xml|worksheets\/sheet\d+\.xml)$/.test(entry.name) : /^ppt\/slides\/slide\d+\.xml$/.test(entry.name);
  }});
  const decode = (text: string) => text.replace(/&(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);/gi, entity => {
    const known: Record<string,string> = {'&amp;':'&','&lt;':'<','&gt;':'>','&quot;':'"','&apos;':"'"};
    if (known[entity]) return known[entity];
    const value = entity.startsWith('&#x') ? parseInt(entity.slice(3),16) : parseInt(entity.slice(2),10);
    return value >= 0 && value <= 0x10ffff ? String.fromCodePoint(value) : '';
  });
  const textRuns = (xml: string) => [...xml.matchAll(/<(?:a:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:a:)?t>/g)].map(m=>decode(m[1])).join(' ');
  const names = Object.keys(entries).filter(name => !name.endsWith('sharedStrings.xml')).sort((a,b)=>a.localeCompare(b,undefined,{numeric:true}));
  const shared = entries['xl/sharedStrings.xml'] ? [...Buffer.from(entries['xl/sharedStrings.xml']).toString('utf8').matchAll(/<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g)].map(m=>textRuns(m[1])) : [];
  return names.map(name => {
    const xml = Buffer.from(entries[name]).toString('utf8');
    if (ext === '.pptx') return name + '\n' + textRuns(xml);
    const rows = [...xml.matchAll(/<row(?:\s[^>]*)?>([\s\S]*?)<\/row>/g)].map(row =>
      [...row[1].matchAll(/<c(\s[^>]*)?>([\s\S]*?)<\/c>/g)].map(cell => {
        const value = cell[2].match(/<v[^>]*>([\s\S]*?)<\/v>/)?.[1] ?? '';
        const label = cell[1]?.match(/\br="([^"]+)"/)?.[1] ?? '';
        const content = /\bt="s"/.test(cell[1] || '') ? shared[Number(value)] ?? '' : textRuns(cell[2]) || decode(value);
        return label + ': ' + content;
      }).join(' | ')).join('\n');
    return name + '\n' + rows;
  }).join('\n\n');
}

/** 用 poppler 把 PDF 逐页转图，再用 tesseract 做中英文识别；按页返回，供「学到哪儿」分页使用 */
async function ocrPdf(buffer: Buffer): Promise<{ text: string; pages: { pageNo: number; text: string }[] }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aihub-ocr-'));
  try {
    const pdfFile = path.join(dir, 'input.pdf');
    fs.writeFileSync(pdfFile, buffer);
    await runCommand('pdftoppm', [
      '-r',
      String(OCR_DPI),
      '-gray',
      '-jpeg',
      '-jpegopt',
      'quality=85',
      '-l',
      String(OCR_MAX_PAGES),
      pdfFile,
      path.join(dir, 'page'),
    ]);
    const images = fs
      .readdirSync(dir)
      .filter((file) => /^page-\d+\.jpe?g$/i.test(file))
      .sort((a, b) => pageNumber(a) - pageNumber(b));
    if (!images.length) throw new Error('PDF 转图片失败');
    const pages: { pageNo: number; text: string }[] = [];
    for (const image of images) {
      const text = await tesseractText(path.join(dir, image), '6');
      // 页号按 poppler 的输出序号，不按数组下标，前面空白页也不会错位
      pages.push({ pageNo: pageNumber(image) || pages.length + 1, text: text.trim() });
    }
    return {
      text: pages
        .map((page) => page.text)
        .filter(Boolean)
        .join('\n\n'),
      pages,
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** 单张图片 OCR：聊天里上传的截图/照片用这个识别文字 */
export async function ocrImage(buffer: Buffer, ext: string, signal?: AbortSignal): Promise<string> {
  if (!/^(png|jpe?g|bmp|tiff?|gif|webp)$/i.test(ext)) {
    throw new Error('不支持的图片格式');
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aihub-img-'));
  try {
    validateImage(buffer);
    const image = path.join(dir, `input.${ext.toLowerCase()}`);
    fs.writeFileSync(image, buffer);
    const text = await tesseractText(image, '3',signal);
    return text.trim();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export async function extractText(
  fileName: string,
  buffer: Buffer,
  opts: ExtractOptions = {},
): Promise<ExtractedDoc> {
  const ext = path.extname(fileName).toLowerCase();
  const baseName = path.basename(fileName, path.extname(fileName));

  if (IMAGE_EXTENSIONS.has(ext)) {
    const { ext: detected } = validateImage(buffer);
    const text = await ocrImage(buffer, detected);
    if (!text.trim()) throw new Error('照片未识别出文字，请检查清晰度和方向，或在识别结果中手动填写');
    return { text, title: baseName, pages: [{ pageNo: 1, text }] };
  }
  if (ext === '.heic' || ext === '.heif') throw new HttpError(400, 'HEIC 照片请先转为 JPG 或 PNG 后上传');
  if (ext === '.pdf') {
    // 逐页渲染文本：text 与原来完全一致（页间仍是空行），pages 供「学到哪页」使用
    const pageTexts: { pageNo: number; text: string }[] = [];
    const parsed = await pdfParse(buffer, {
      pagerender: async (pageData) => {
        const text = await renderPdfPageText(pageData);
        pageTexts.push({ pageNo: pageTexts.length + 1, text });
        return text;
      },
    });
    const text = parsed.text || '';
    if (text.trim().length >= OCR_MIN_TEXT || !opts.ocr) {
      return { text, title: baseName, pages: pageTexts };
    }
    try {
      const ocrText = await ocrPdf(buffer);
      return { text: ocrText.text, title: baseName, pages: ocrText.pages };
    } catch (err) {
      const detail = err instanceof Error ? err.message.slice(0, 200) : '未知错误';
      throw new Error(`扫描件 OCR 识别失败：${detail}`);
    }
  }
  if (ext === '.xlsx' || ext === '.pptx') return {text: officeText(buffer, ext), title: baseName};
  if (ext === '.docx') {
    const parsed = await mammoth.extractRawText({ buffer });
    return { text: parsed.value, title: baseName };
  }
  if (ext === '.html' || ext === '.htm') {
    return { text: stripHtml(buffer.toString('utf8')), title: baseName };
  }
  if (['.txt', '.md', '.markdown', '.csv', '.json', '.log', '.yml', '.yaml', '.xml', '.ts', '.tsx', '.js', '.jsx', '.py', '.java', '.swift', '.kt', '.css', '.sql', '.sh', '.ini', '.toml'].includes(ext)) {
    return { text: buffer.toString('utf8'), title: baseName };
  }
  if (!ext) {
    return { text: buffer.toString('utf8'), title: baseName || '未命名文档' };
  }
  throw new HttpError(400, `暂不支持 ${ext} 格式，请上传 txt/md/pdf/docx/xlsx/pptx/csv/json/html 或 JPG/PNG/WebP 等图片`);
}
