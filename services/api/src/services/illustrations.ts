import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config';

/**
 * 试卷插图：调用 ModelScope 文生图（默认 Tongyi-MAI/Z-Image-Turbo），
 * 生成结果按提示词缓存到 data/illustrations，供 PDF 以 data URI 内嵌。
 * 服务器无法访问外网图片，因此插图必须由这里生成，不能直接引用图片链接。
 */

const API_BASE = (process.env.MODELSCOPE_API_URL || 'https://api-inference.modelscope.cn').replace(/\/+$/, '');
const MODEL = process.env.ILLUSTRATION_MODEL || 'Tongyi-MAI/Z-Image-Turbo';
const TIMEOUT_MS = Number(process.env.ILLUSTRATION_TIMEOUT_MS || 300_000);
const MAX_BYTES = 10 * 1024 * 1024;
const cacheDir = path.join(config.dataDir, 'illustrations');
fs.mkdirSync(cacheDir, { recursive: true });

export interface Illustration {
  mime: string;
  base64: string;
}

function sniffMime(buffer: Buffer): string {
  if (buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return 'image/png';
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString() === 'RIFF' && buffer.subarray(8, 12).toString() === 'WEBP') {
    return 'image/webp';
  }
  return 'image/png';
}

function readCache(key: string): Illustration | null {
  const file = path.join(cacheDir, `${key}.img`);
  try {
    if (!fs.existsSync(file)) return null;
    const buffer = fs.readFileSync(file);
    if (!buffer.length || buffer.length > MAX_BYTES) return null;
    return { mime: sniffMime(buffer), base64: buffer.toString('base64') };
  } catch {
    return null;
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const forward = () => controller.abort();
  signal?.addEventListener('abort', forward, { once: true });
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', forward);
  }
}

async function requestJson(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Record<string, unknown> | null> {
  const response = await fetchWithTimeout(url, init, timeoutMs, signal);
  if (!response.ok) return null;
  return (await response.json()) as Record<string, unknown>;
}

/** 生成一张插图；未配置 token、超时或失败时返回 null，由调用方降级为占位框 */
export async function generateIllustration(
  description: string,
  signal?: AbortSignal,
): Promise<Illustration | null> {
  const token = process.env.MODELSCOPE_API_TOKEN?.trim();
  if (!token) return null;
  const prompt = `儿童课本水彩插图，${description.trim().slice(0, 400)}。画面干净明亮，适合小学生，不要出现文字、水印或答案。`;
  if (!prompt.trim()) return null;

  const key = crypto.createHash('sha256').update(`${MODEL}\n${prompt}`).digest('hex').slice(0, 32);
  const cached = readCache(key);
  if (cached) return cached;

  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };

  try {
    const submit = await requestJson(
      `${API_BASE}/v1/images/generations`,
      {
        method: 'POST',
        headers: { ...headers, 'X-ModelScope-Async-Mode': 'true' },
        body: JSON.stringify({ model: MODEL, prompt }),
      },
      30_000,
      signal,
    );
    const taskId = typeof submit?.task_id === 'string' ? submit.task_id : '';
    if (!taskId) {
      console.warn('[illustration] 提交失败：未返回 task_id');
      return null;
    }
    console.info('[illustration] 已提交任务', taskId);

    const deadline = Date.now() + TIMEOUT_MS;
    let imageUrl = '';
    let lastStatus = '';
    while (Date.now() < deadline && !signal?.aborted) {
      await sleep(3_000, signal);
      if (signal?.aborted) return null;
      const task = await requestJson(
        `${API_BASE}/v1/tasks/${taskId}`,
        { headers: { ...headers, 'X-ModelScope-Task-Type': 'image_generation' } },
        20_000,
        signal,
      );
      const status = task?.task_status;
      if (typeof status === 'string' && status !== lastStatus) {
        console.info('[illustration] 任务状态', status);
        lastStatus = status;
      }
      if (status === 'SUCCEED') {
        const images = Array.isArray(task?.output_images) ? (task!.output_images as unknown[]) : [];
        imageUrl = typeof images[0] === 'string' ? (images[0] as string) : '';
        break;
      }
      if (status === 'FAILED') {
        console.warn('[illustration] 任务失败', taskId);
        return null;
      }
    }
    if (!imageUrl) {
      console.warn('[illustration] 等待超时', taskId);
      return null;
    }

    const imageResponse = await fetchWithTimeout(imageUrl, { method: 'GET' }, 120_000, signal);
    if (!imageResponse.ok) {
      console.warn('[illustration] 下载失败', imageResponse.status);
      return null;
    }
    const buffer = Buffer.from(await imageResponse.arrayBuffer());
    if (!buffer.length || buffer.length > MAX_BYTES) return null;
    fs.writeFileSync(path.join(cacheDir, `${key}.img`), buffer);
    console.info('[illustration] 生成完成', buffer.length, 'bytes');
    return { mime: sniffMime(buffer), base64: buffer.toString('base64') };
  } catch (err) {
    if (!signal?.aborted) {
      console.warn('[illustration]', err instanceof Error ? err.message : String(err));
    }
    return null;
  }
}
