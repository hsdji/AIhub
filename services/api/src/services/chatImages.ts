import fs from 'node:fs';
import path from 'node:path';
import { workspaceDirectory } from '../db';

function imagesDir(): string {
  const directory = path.join(workspaceDirectory(), 'chat-images');
  fs.mkdirSync(directory, { recursive: true });
  return directory;
}

/** 允许的图片类型：MIME → 扩展名 */
const EXT_BY_MIME: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
  'image/tiff': 'tiff',
};

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  tiff: 'image/tiff',
};

export function imageExtFromMime(mime: string): string | null {
  return EXT_BY_MIME[mime.toLowerCase()] ?? null;
}

export interface ChatImageRecord {
  id: string;
  name: string;
  ext: string;
  /** 上传时 OCR 出的文字，供检索与模型上下文使用 */
  text: string;
}

function imageFile(id: string, ext: string): string {
  return path.join(imagesDir(), `${id}.${ext}`);
}

function metaFile(id: string): string {
  return path.join(imagesDir(), `${id}.json`);
}

export function saveChatImage(record: ChatImageRecord, buffer: Buffer): void {
  fs.writeFileSync(imageFile(record.id, record.ext), buffer);
  fs.writeFileSync(metaFile(record.id), JSON.stringify(record), 'utf8');
}

export function loadChatImage(id: string): ChatImageRecord | null {
  if (!/^[a-zA-Z0-9-]{1,100}$/.test(id)) return null;
  try {
    const raw = fs.readFileSync(metaFile(id), 'utf8');
    const parsed = JSON.parse(raw) as ChatImageRecord;
    return parsed?.id ? parsed : null;
  } catch {
    return null;
  }
}

/** 返回图片的绝对路径与 MIME，供下载接口使用 */
export function findChatImage(id: string): { file: string; mime: string } | null {
  const record = loadChatImage(id);
  if (!record) return null;
  const file = imageFile(record.id, record.ext);
  if (!fs.existsSync(file)) return null;
  return { file, mime: MIME_BY_EXT[record.ext] || 'application/octet-stream' };
}

export function removeChatImage(id: string): void {
  if (!/^[a-zA-Z0-9-]{1,100}$/.test(id)) return;
  const record = loadChatImage(id);
  const candidates = record
    ? [imageFile(record.id, record.ext), metaFile(record.id)]
    : [metaFile(id)];
  for (const file of candidates) {
    try {
      fs.unlinkSync(file);
    } catch {
      // ignore missing file
    }
  }
}
