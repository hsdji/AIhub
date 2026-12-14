import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { z } from 'zod';
import { db, newId, workspaceDirectory, currentWorkspace, runInWorkspace, type Workspace } from '../db';
import { HttpError } from '../http';
import { completeJson } from './llm';
import { retrieveChunks } from './rag';
import { generateIllustration } from './illustrations';
import { dueMistakes } from './mistakes';
import { listExtensions } from './extensions';
import { keywordQuery, searchVideoResults, searchWeb, type VideoSearchResult, type WebSearchResult } from './websearch';
import { aspectSize, getVideoSettings, synthesizeSpeech, ttsStatus, type VideoSettings } from './tts';

/**
 * 动画视频生成：知识库 + 错题薄弱点 → 分镜脚本 → 逐镜画面（ModelScope 文生图，缺图时用
 * Chromium 渲染卡片兜底）→ 逐镜配音（OpenAI 兼容 /audio/speech）→ ffmpeg 合成竖屏 MP4。
 * 成片按分类落在 data/videos/<分类>/<视频 id>/ 下，元信息入库，供类抖音播放列表与推荐流使用。
 */

export type VideoStatus = 'queued' | 'scripting' | 'illustrating' | 'voicing' | 'compositing' | 'ready' | 'failed';

export interface VideoScene {
  idx: number;
  title: string;
  narration: string;
  caption: string;
  prompt: string;
  seconds: number;
  frame: string;
  audio: string;
  hasVoice: boolean;
}

export interface VideoRecord {
  id: string;
  title: string;
  category: string;
  kbIds: string[];
  topic: string;
  style: string;
  status: VideoStatus;
  stage: string;
  progress: number;
  error: string;
  fileKey: string;
  coverKey: string;
  durationMs: number;
  width: number;
  height: number;
  sizeBytes: number;
  hasAudio: boolean;
  scenes: VideoScene[];
  transcript: string;
  viewCount: number;
  likeCount: number;
  source: string;
  externalUrl: string;
  createdAt: string;
  updatedAt: string;
}

interface VideoRow {
  id: string;
  title: string;
  category: string;
  kb_ids: string;
  topic: string;
  style: string;
  status: string;
  stage: string;
  progress: number;
  error: string;
  file_key: string;
  cover_key: string;
  duration_ms: number;
  width: number;
  height: number;
  size_bytes: number;
  has_audio: number;
  script: string;
  transcript: string;
  view_count: number;
  like_count: number;
  source: string;
  external_url: string;
  created_at: string;
  updated_at: string;
}

function jsonList(value: string): string[] {
  try {
    const parsed = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed.map(String).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function scenesOf(row: VideoRow): VideoScene[] {
  try {
    const parsed = JSON.parse(row.script || '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed.map((item: Record<string, unknown>, index: number) => ({
      idx: typeof item.idx === 'number' ? item.idx : index + 1,
      title: String(item.title || '').slice(0, 120),
      narration: String(item.narration || ''),
      caption: String(item.caption || ''),
      prompt: String(item.prompt || ''),
      seconds: Number(item.seconds) || 4,
      frame: String(item.frame || ''),
      audio: String(item.audio || ''),
      hasVoice: Boolean(item.hasVoice ?? item.hasAudio),
    }));
  } catch {
    return [];
  }
}

function toVideo(row: VideoRow): VideoRecord {
  return {
    id: row.id,
    title: row.title,
    category: row.category,
    kbIds: jsonList(row.kb_ids),
    topic: row.topic,
    style: row.style,
    status: (row.status as VideoStatus) || 'queued',
    stage: row.stage,
    progress: row.progress,
    error: row.error,
    fileKey: row.file_key,
    coverKey: row.cover_key,
    durationMs: row.duration_ms,
    width: row.width,
    height: row.height,
    sizeBytes: row.size_bytes,
    hasAudio: row.has_audio === 1,
    scenes: scenesOf(row),
    transcript: row.transcript,
    viewCount: row.view_count,
    likeCount: row.like_count,
    source: row.source,
    externalUrl: row.external_url,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function videoRoot(): string {
  const directory = path.join(workspaceDirectory(), 'videos');
  fs.mkdirSync(directory, { recursive: true });
  return directory;
}

function safeCategory(value: string): string {
  const clean = (value || '未分类').replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24);
  return clean || '未分类';
}

export function videoDir(category: string, id: string): string {
  const directory = path.join(videoRoot(), safeCategory(category), id);
  fs.mkdirSync(directory, { recursive: true });
  return directory;
}

/** file_key 存相对路径，读取时拼回绝对路径；顺带挡目录穿越 */
export function videoFilePath(row: { category: string; id: string; fileKey: string }): string | null {
  if (!row.fileKey) return null;
  const file = path.resolve(videoDir(row.category, row.id), row.fileKey);
  const base = path.resolve(videoRoot());
  if (!file.startsWith(base)) return null;
  return fs.existsSync(file) ? file : null;
}

export function videoFileForKey(category: string, id: string, key: string): string | null {
  if (!key) return null;
  const file = path.resolve(videoDir(category, id), key);
  const base = path.resolve(videoRoot());
  if (!file.startsWith(base) || !fs.existsSync(file)) return null;
  return file;
}

export function getVideo(id: string): VideoRecord {
  const row = db.prepare('SELECT * FROM videos WHERE id = ?').get(id) as VideoRow | undefined;
  if (!row) throw new HttpError(404, '视频不存在');
  return toVideo(row);
}

function patch(id: string, fields: Partial<Record<keyof VideoRow | 'kb_ids' | 'file_key' | 'cover_key' | 'duration_ms' | 'size_bytes' | 'has_audio' | 'view_count' | 'like_count', unknown>>): void {
  const keys = Object.keys(fields);
  if (!keys.length) return;
  db.prepare(
    `UPDATE videos SET ${keys.map((key) => `${key} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`,
  ).run(...keys.map((key) => fields[key as keyof typeof fields]), id);
}

export interface CreateVideoInput {
  kbIds?: string[];
  topic?: string;
  title?: string;
  category?: string;
  style?: string;
  sceneCount?: number;
  aspect?: string;
  useMistakes?: boolean;
  /** 直接指定旁白素材（例如某条知识扩展），跳过知识库检索 */
  material?: string;
  model?: string;
}

const SCRIPT_SYSTEM = `你是少儿科普动画的编剧兼分镜师。请把给定学习资料改写成一条竖屏动画短视频的分镜脚本，只输出一个 JSON 对象，不要解释或代码围栏。
JSON 结构必须严格如下：
{
  "title": "视频标题（15 字内，口语化）",
  "category": "分类名（2-6 字，如 奥数 / 课文精讲 / 科学实验）",
  "summary": "一句话简介",
  "scenes": [
    {
      "title": "本镜小标题（10 字内）",
      "narration": "本镜解说，中文口语，一句话讲清楚，15-40 字，孩子能听懂",
      "caption": "屏幕短标题，12 字以内",
      "prompt": "画面描述：儿童插画风格的具体场景，主体大而清晰，背景干净（纯色或简单渐变），不要杂乱装饰、花纹和文字"
    }
  ]
}
要求：每镜解说只写一句话，句末用句号或问号收尾；开场一句抓人、中间讲清一个知识点、结尾留一个小问题；解说不得出现公式符号以外的乱码；分镜数量严格等于要求；背景要简洁，前景主体突出，不要花哨。`;

const rawScriptSchema = z.object({
  title: z.string().default(''),
  category: z.string().default(''),
  summary: z.string().default(''),
  scenes: z
    .array(
      z.object({
        title: z.string().default(''),
        narration: z.string().default(''),
        caption: z.string().default(''),
        prompt: z.string().default(''),
      }),
    )
    .default([]),
});

export async function createVideoJob(input: CreateVideoInput): Promise<VideoRecord> {
  const settings = getVideoSettings();
  const topic = (input.topic || '').trim().slice(0, 200);
  const kbIds = Array.from(new Set((input.kbIds || []).filter(Boolean))).slice(0, 4);
  if (!topic && !kbIds.length && !input.material?.trim()) {
    throw new HttpError(400, '请至少选择知识库或填写主题');
  }
  const id = newId();
  const category = (input.category || '').trim().slice(0, 24) || '知识动画';
  // 上限保护：分镜数 × 单镜时长不超过设置里的最长时长，最少仍给 2 镜
  const maxByMinutes = Math.floor((settings.maxMinutes * 60) / Math.max(1, settings.sceneSeconds));
  const sceneCount = Math.min(
    12,
    Math.max(2, Math.round(input.sceneCount ?? settings.sceneCount)),
    Math.max(2, maxByMinutes),
  );
  db.prepare(
    `INSERT INTO videos (id, title, category, kb_ids, topic, style, status, stage, progress, script, source)
     VALUES (?, ?, ?, ?, ?, ?, 'queued', '排队中', 0, '[]', 'kb')`,
  ).run(
    id,
    (input.title || topic || '知识动画').trim().slice(0, 80),
    category,
    JSON.stringify(kbIds),
    topic,
    (input.style || 'anime').slice(0, 20),
  );
  enqueueVideo(id, sceneCount, input.model, input.useMistakes !== false, input.material);
  return getVideo(id);
}

const queue: { id: string; workspace: Workspace | undefined; sceneCount: number; model?: string; useMistakes: boolean; material?: string }[] = [];
let running = false;

export function enqueueVideo(id: string, sceneCount = 6, model?: string, useMistakes = true, material?: string): void {
  if (queue.some((job) => job.id === id)) return;
  queue.push({ id, workspace: currentWorkspace(), sceneCount, model, useMistakes, material });
  void drain();
}

async function drain(): Promise<void> {
  if (running) return;
  running = true;
  try {
    while (queue.length) {
      const job = queue.shift()!;
      await runInWorkspace(job.workspace, () =>
        processVideo(job.id, { sceneCount: job.sceneCount, model: job.model, useMistakes: job.useMistakes, material: job.material }).catch((err) => {
          console.error('[video] 生成失败', job.id, err);
          db.prepare("UPDATE videos SET status='failed', error=?, stage='失败' WHERE id=?").run(
            (err instanceof Error ? err.message : '视频生成失败').slice(0, 300),
            job.id,
          );
        }),
      );
    }
  } finally {
    running = false;
  }
}

/** 服务重启后接着跑未完成的任务，避免用户重复提交 */
export function resumePendingVideos(): void {
  const rows = db
    .prepare("SELECT id, script FROM videos WHERE status IN ('queued','scripting','illustrating','voicing','compositing')")
    .all() as { id: string; script: string }[];
  rows.forEach((row) => {
    db.prepare("UPDATE videos SET status='queued', stage='重新排队', progress=0 WHERE id=?").run(row.id);
    enqueueVideo(row.id, getVideoSettings().sceneCount);
  });
}

/* ------------------------------- ffmpeg ------------------------------- */

/** 失败或排队中的任务重新入队（前端「重试」按钮） */
export function requeueVideo(id: string, opts: { sceneCount?: number; model?: string } = {}): VideoRecord {
  const row = db.prepare('SELECT id, status FROM videos WHERE id = ?').get(id) as
    | { id: string; status: string }
    | undefined;
  if (!row) throw new HttpError(404, '视频不存在');
  if (row.status === 'ready') throw new HttpError(409, '这条视频已经生成完成');
  if (['scripting', 'illustrating', 'voicing', 'compositing'].includes(row.status))
    throw new HttpError(409, '这条视频正在生成中，请等它完成');
  db.prepare("UPDATE videos SET status='queued', stage='重新排队', progress=0, error='' WHERE id=?").run(id);
  enqueueVideo(id, opts.sceneCount ?? getVideoSettings().sceneCount, opts.model);
  return getVideo(id);
}

let ffmpegCache: { available: boolean; version: string } | null = null;

function probe(): Promise<{ available: boolean; version: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.env.FFMPEG_PATH || 'ffmpeg', ['-version'], { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.on('data', (chunk) => {
      out += chunk.toString();
    });
    child.on('error', () => resolve({ available: false, version: '' }));
    child.on('close', () => resolve({ available: out.includes('ffmpeg'), version: out.split('\n')[0]?.slice(0, 80) || '' }));
  });
}

export async function ffmpegStatus(): Promise<{ available: boolean; version: string; reason: string }> {
  if (!ffmpegCache) ffmpegCache = await probe();
  return {
    available: ffmpegCache.available,
    version: ffmpegCache.version,
    reason: ffmpegCache.available ? '' : '容器内未安装 ffmpeg（需在镜像里 apt-get install ffmpeg）',
  };
}

export function setFfmpegProbe(value: { available: boolean; version: string } | null): void {
  ffmpegCache = value;
}

function runFfmpeg(args: string[], timeoutMs = 180_000): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.FFMPEG_PATH || 'ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], {
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      if (stderr.length > 8000) stderr = stderr.slice(-8000);
    });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new HttpError(502, `视频合成超时（${Math.round(timeoutMs / 1000)}s）`));
    }, timeoutMs);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(new HttpError(502, `ffmpeg 调用失败：${err.message}`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, stderr });
    });
  });
}

function probeDuration(file: string): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(process.env.FFPROBE_PATH || 'ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], {
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    let out = '';
    child.stdout.on('data', (chunk) => {
      out += chunk.toString();
    });
    child.on('error', () => resolve(0));
    child.on('close', () => {
      const value = Number(out.trim().split(',').pop());
      resolve(Number.isFinite(value) && value > 0 ? value : 0);
    });
  });
}

/** 把逐句配音拼成一整镜音轨：每句后面接 HOLD_SECONDS 秒静音，念完停一停再进下一句 */
async function buildVoiceTrack(files: string[], dir: string, idx: number): Promise<string | null> {
  if (!files.length) return null;
  const out = path.join(dir, `voice-${idx}.wav`);
  const graph: string[] = files.map(
    (_, i) => `[${i}:a]aresample=44100,aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo[a${i}]`,
  );
  const hold = 'aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo';
  if (files.length === 1) {
    graph.push(`[1:a]${hold}[h0]`);
  } else {
    graph.push(`[${files.length}:a]${hold},asplit=${files.length}${files.map((_, i) => `[h${i}]`).join('')}`);
  }
  const order = files.map((_, i) => `[a${i}][h${i}]`).join('');
  graph.push(`${order}concat=n=${files.length * 2}:v=0:a=1[out]`);
  const result = await runFfmpeg(
    [
      ...files.flatMap((file) => ['-i', file]),
      '-f',
      'lavfi',
      '-t',
      String(HOLD_SECONDS),
      '-i',
      'anullsrc=channel_layout=stereo:sample_rate=44100',
      '-filter_complex',
      graph.join(';'),
      '-map',
      '[out]',
      '-c:a',
      'pcm_s16le',
      '-ar',
      '44100',
      '-ac',
      '2',
      out,
    ],
    90_000,
  );
  if (result.code !== 0 || !fs.existsSync(out)) {
    console.warn('[video] 逐句配音拼接失败', result.stderr.slice(-200));
    return null;
  }
  return out;
}

function cjkFont(): string {
  const candidates = [
    process.env.CJK_FONT_PATH,
    '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',
    '/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc',
    '/usr/share/fonts/opentype/noto/NotoSerifCJK-Regular.ttc',
    '/System/Library/Fonts/PingFang.ttc',
    '/System/Library/Fonts/Hiragino Sans GB.ttc',
  ].filter(Boolean) as string[];
  return candidates.find((file) => fs.existsSync(file)) || '';
}

/* ------------------------------- 分镜画面 ------------------------------- */

const SVG_FONT = cjkFont();

/** 每句解说念完后，画面至少停留这么久，让孩子想一想 */
const HOLD_SECONDS = 3;

/** 没有配音时按中文口播速度估算一句话要读多久（儿童向偏慢） */
function speechSeconds(text: string): number {
  const chars = Array.from((text || '').replace(/\s+/g, '')).length;
  return Math.min(30, Math.max(1.5, chars / 3.6));
}

/** 按句号、问号、分号拆句：一句一配、一句一停 */
function splitNarration(text: string): string[] {
  const parts = (text || '').replace(/\s+/g, ' ').trim().match(/[^。！？!?；;…]+[。！？!?；;…]*/g) || [];
  return parts.map((part) => part.trim()).filter(Boolean);
}

/** 字幕折行：每行最多 18 字、最多 4 行；超长只展示前 90 字，完整解说仍在 SRT 里 */
function wrapSubtitle(text: string): string[] {
  const chars = Array.from((text || '').replace(/\s+/g, ' ').trim());
  if (!chars.length) return [];
  const shown = chars.slice(0, 90);
  const lines = Math.min(4, Math.max(1, Math.ceil(shown.length / 18)));
  const perLine = Math.ceil(shown.length / lines);
  const out: string[] = [];
  for (let i = 0; i < lines; i += 1) out.push(shown.slice(i * perLine, (i + 1) * perLine).join(''));
  if (chars.length > shown.length) out[out.length - 1] += '…';
  return out;
}

/** 兜底画面：干净浅色底 + 一张白色卡片，只放镜号、小标题和短字幕，不再铺花纹 */
function frameSvg(scene: VideoScene, style: string, size: { width: number; height: number }): string {
  const palette: Record<string, { bg: string; card: string; accent: string }> = {
    anime: { bg: '#fff6ea', card: '#fffdf8', accent: '#e8a13c' },
    cartoon: { bg: '#fff2f7', card: '#fffdfd', accent: '#d979a8' },
    'picture-book': { bg: '#fdf6e9', card: '#fffefa', accent: '#a98352' },
    minimal: { bg: '#f3f6fa', card: '#ffffff', accent: '#5f86ad' },
  };
  const colors = palette[style] || palette.anime;
  const scale = Math.min(size.width, size.height) / 720;
  const px = (value: number) => Math.round(value * scale);
  const escape = (value: string) =>
    value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const wrap = (text: string, perLine: number, lines: number) => {
    const chars = Array.from(text.replace(/\s+/g, ' ').trim());
    const out: string[] = [];
    for (let i = 0; i < lines; i += 1) out.push(chars.slice(i * perLine, (i + 1) * perLine).join(''));
    return out;
  };
  const titleLines = wrap(scene.title || '知识动画', 9, 2);
  const captionLines = wrap(scene.caption || '', 12, 2).filter(Boolean);
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; }
    .stage { width: ${size.width}px; height: ${size.height}px; position: relative; overflow: hidden;
      background: ${colors.bg}; font-family: "Noto Sans CJK SC", "PingFang SC", sans-serif; }
    .card { position: absolute; left: 7%; right: 7%; top: 12%; padding: ${px(46)}px ${px(38)}px ${px(42)}px;
      background: ${colors.card}; border: ${Math.max(2, px(2))}px solid ${colors.accent}33; border-radius: ${px(34)}px;
      box-shadow: 0 ${px(14)}px ${px(40)}px rgba(31, 45, 61, .08); }
    .chip { display: inline-block; padding: ${px(6)}px ${px(18)}px; border-radius: 999px;
      background: ${colors.accent}1f; color: ${colors.accent}; font-size: ${px(24)}px; font-weight: 700; }
    .title { margin-top: ${px(20)}px; color: #1f2d3d; font-size: ${px(52)}px; font-weight: 800; line-height: 1.25; }
    .caption { margin-top: ${px(16)}px; color: #4c5b6a; font-size: ${px(30)}px; line-height: 1.5; }
    .bar { margin-top: ${px(22)}px; width: ${px(52)}px; height: ${Math.max(4, px(6))}px; border-radius: 999px; background: ${colors.accent}; }
  </style></head><body><div class="stage">
    <div class="card">
      <div class="chip">第 ${scene.idx} 幕</div>
      <div class="title">${titleLines.map((line) => escape(line)).join('<br/>')}</div>
      ${captionLines.length ? `<div class="caption">${captionLines.map((line) => escape(line)).join('<br/>')}</div>` : ''}
      <div class="bar"></div>
    </div>
  </div></body></html>`;
}

let fallbackBrowser: import('puppeteer-core').Browser | null = null;

/** 文生图不可用时的兜底：用容器里的 Chromium 把分镜文字渲染成竖屏卡片图 */
async function renderFallbackFrames(scenes: VideoScene[], style: string, size: { width: number; height: number }, dir: string): Promise<void> {
  const targets = scenes.filter((scene) => !scene.frame);
  if (!targets.length) return;
  const puppeteer = (await import('puppeteer-core')).default;
  if (!fallbackBrowser || !fallbackBrowser.connected) {
    fallbackBrowser = await puppeteer.launch({
      executablePath: process.env.CHROME_PATH || '/usr/bin/chromium',
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--font-render-hinting=none'],
    });
  }
  const browser = fallbackBrowser;
  const page = await browser.newPage();
  try {
    await page.setViewport({ width: size.width, height: size.height, deviceScaleFactor: 1 });
    for (const scene of targets) {
      await page.setContent(frameSvg(scene, style, size), { waitUntil: 'domcontentloaded', timeout: 30_000 });
      const buffer = await page.screenshot({ type: 'png' });
      const file = path.join(dir, `scene-${scene.idx}.png`);
      fs.writeFileSync(file, buffer);
      scene.frame = path.basename(file);
    }
  } finally {
    await page.close().catch(() => undefined);
  }
}

/* ------------------------------- 主流程 ------------------------------- */

export interface ProcessOptions {
  sceneCount?: number;
  model?: string;
  useMistakes?: boolean;
  material?: string;
}

export async function processVideo(id: string, options: ProcessOptions = {}): Promise<VideoRecord> {
  const settings = getVideoSettings();
  const ffmpeg = await ffmpegStatus();
  if (!ffmpeg.available) throw new HttpError(503, ffmpeg.reason);

  const row = db.prepare('SELECT * FROM videos WHERE id = ?').get(id) as VideoRow | undefined;
  if (!row) throw new HttpError(404, '视频不存在');
  const kbIds = jsonList(row.kb_ids);
  const size = aspectSize(settings.aspect);
  const sceneCount = Math.min(12, Math.max(2, Math.round(options.sceneCount ?? settings.sceneCount)));

  patch(id, { status: 'scripting', stage: '编写分镜脚本', progress: 8, error: '' });
  const contextParts: string[] = [];
  if (kbIds.length) {
    const chunks = await retrieveChunks(kbIds, row.topic || '核心知识点讲解', { topK: 10 });
    chunks.slice(0, 10).forEach((chunk, index) =>
      contextParts.push(`[${index + 1}] ${chunk.kbName} / ${chunk.docTitle}\n${chunk.content.slice(0, 900)}`),
    );
  }
  if (options.material?.trim()) contextParts.push(`【指定素材】\n${options.material.trim().slice(0, 6000)}`);
  if (options.useMistakes !== false) {
    const weak = dueMistakes(8);
    if (weak.length) {
      contextParts.push(
        `【学生最近的薄弱点（请挑 1-2 个融进讲解）】\n${weak
          .slice(0, 6)
          .map((m) => `- ${m.subject || '未分类'}｜${m.topic || ''}｜${m.question.slice(0, 80)}`)
          .join('\n')}`,
      );
    }
  }
  const extensions = kbIds.length ? listExtensions({ kbId: kbIds[0], limit: 2 }) : [];
  if (extensions.length) {
    contextParts.push(`【可延伸的竞赛/拓展内容】\n${extensions.map((e) => `- ${e.module}｜${e.title}：${e.summary}`).join('\n')}`);
  }
  if (!contextParts.length && !row.topic) throw new HttpError(400, '知识库还没有可用资料，无法生成脚本');

  const script = rawScriptSchema.parse(
    await completeJson(
      [
        { role: 'system', content: SCRIPT_SYSTEM },
        {
          role: 'user',
          content: [
            `【主题】${row.topic || '按资料自拟一个最核心的知识点'}`,
            `【分镜数量】${sceneCount}`,
            `【画面比例】${settings.aspect}（竖屏短视频）`,
            `【风格】${row.style === 'minimal' ? '极简示意' : row.style === 'cartoon' ? '欧美卡通' : row.style === 'picture-book' ? '绘本水彩' : '日系动漫'}，适合 6-12 岁`,
            `【每镜解说】一句话，不超过 40 字；每句话念完，画面会停留 3 秒给孩子理解，请把知识点讲慢、讲透`,
            contextParts.length ? `【学习资料】\n${contextParts.join('\n\n').slice(0, 14000)}` : '',
          ]
            .filter(Boolean)
            .join('\n\n'),
        },
      ],
      { maxTokens: 4000, temperature: 0.6, model: options.model, kind: 'video' },
    ),
  );

  const scenes: VideoScene[] = script.scenes.slice(0, sceneCount).map((scene, index) => ({
    idx: index + 1,
    title: (scene.title || `第 ${index + 1} 幕`).trim().slice(0, 60),
    narration: (scene.narration || '').trim().slice(0, 120),
    caption: (scene.caption || scene.title || '').trim().slice(0, 40),
    prompt: (scene.prompt || scene.title || '').trim().slice(0, 400),
    seconds: settings.sceneSeconds,
    frame: '',
    audio: '',
    hasVoice: false,
  }));
  if (!scenes.length) throw new HttpError(502, '模型没有返回分镜，请重试');
  // 分类以用户选的为准，只有没指定时才采用模型给的行业分类；
  // 目录必须在写第一帧之前按最终分类建立，否则文件落在旧分类、库里指向新分类，取流会 404。
  const category = (
    row.category && row.category !== '知识动画'
      ? row.category
      : (script.category || '').trim() || row.category || '知识动画'
  )
    .trim()
    .slice(0, 24);
  const dir = videoDir(category, id);
  patch(id, {
    title: (row.title && row.title !== '知识动画' ? row.title : script.title || row.title).slice(0, 80),
    category,
    script: JSON.stringify(scenes),
    transcript: scenes.map((scene) => scene.narration).filter(Boolean).join('\n'),
    progress: 22,
    stage: '生成分镜画面',
    status: 'illustrating',
  });

  // 1) 画面：ModelScope 文生图，失败/未配置则用卡片兜底，保证一定出片
  for (const scene of scenes) {
    // 明确要求干净背景和突出主体，避免生成花哨画面盖住字幕
    const image = await generateIllustration(
      `${scene.prompt}。主体大而清晰，背景干净简洁（纯色或简单渐变），不要杂乱装饰、花纹和文字。${scenes[0]?.title || ''}`,
      AbortSignal.timeout(300_000),
    ).catch(() => null);
    if (image) {
      const file = path.join(dir, `scene-${scene.idx}.png`);
      fs.writeFileSync(file, Buffer.from(image.base64, 'base64'));
      scene.frame = path.basename(file);
    }
    patch(id, { progress: Math.min(55, 22 + Math.round((scene.idx / scenes.length) * 33)), script: JSON.stringify(scenes) });
  }
  patch(id, { stage: '渲染兜底画面', progress: 56 });
  await renderFallbackFrames(scenes, row.style, size, dir).catch((err) => {
    console.warn('[video] 兜底画面渲染失败', err instanceof Error ? err.message : err);
  });
  if (scenes.some((scene) => !scene.frame)) throw new HttpError(502, '分镜画面生成失败：文生图与本地渲染都不可用');

  // 2) 配音：逐句合成，每句念完留 3 秒静音，让孩子消化这句话
  patch(id, { status: 'voicing', stage: '生成语音旁白', progress: 62 });
  const voice = ttsStatus(settings);
  for (const scene of scenes) {
    const sentences = splitNarration(scene.narration || scene.caption);
    const parts: string[] = [];
    if (voice.configured) {
      for (const [index, sentence] of sentences.entries()) {
        const buffer = await synthesizeSpeech(sentence, settings);
        if (!buffer) {
          // 有一句没合成出来就整镜退回朗读计时，避免孩子听到半句配音
          parts.length = 0;
          break;
        }
        const file = path.join(dir, `voice-${scene.idx}-${index + 1}.mp3`);
        fs.writeFileSync(file, buffer);
        parts.push(file);
      }
    }
    const combined =
      voice.configured && parts.length && parts.length === sentences.length
        ? await buildVoiceTrack(parts, dir, scene.idx)
        : null;
    let spoken = 0;
    if (combined) {
      const seconds = await probeDuration(combined);
      if (seconds > 0.4) {
        scene.audio = path.basename(combined);
        scene.hasVoice = true;
        spoken = seconds;
      } else {
        fs.rmSync(combined, { force: true });
      }
    }
    if (!scene.hasVoice) {
      // 没有配音也要让孩子来得及读完：按口播速度估时，每句后面同样停 3 秒
      const reads = sentences.length ? sentences : [scene.title || scene.caption || '看图想一想'];
      spoken = reads.reduce((sum, sentence) => sum + speechSeconds(sentence) + HOLD_SECONDS, 0);
      parts.forEach((file) => fs.rmSync(file, { force: true }));
    }
    scene.seconds = Math.min(50, Math.max(settings.sceneSeconds, Math.ceil(spoken + 0.35)));
  }
  patch(id, { script: JSON.stringify(scenes), progress: 74, stage: '合成视频' });

  // 3) 合成：逐镜生成竖屏片段 → concat → 混入淡入淡出的背景音乐 → 封面 + 字幕
  const totalSeconds = scenes.reduce((sum, scene) => sum + scene.seconds, 0);
  const segments: string[] = [];
  const font = cjkFont();
  for (const scene of scenes) {
    const sceneFile = path.join(dir, `clip-${scene.idx}.mp4`);
    const captionFile = path.join(dir, `caption-${scene.idx}.txt`);
    const subtitleText = (scene.narration || scene.caption || '').trim();
    const subtitleLines = wrapSubtitle(subtitleText);
    fs.writeFileSync(captionFile, subtitleLines.join('\n'), 'utf8');
    const filters = [
      `scale=${size.width * 2}:${size.height * 2}:force_original_aspect_ratio=increase,crop=${size.width * 2}:${size.height * 2},scale=${size.width}:${size.height}`,
    ];
    // 字幕烧进画面：解说全文 + 半透明底板，背景再花也压得住；没有配音的镜头一定带上字幕
    if (font && subtitleLines.length && (settings.burnCaptions || !scene.hasVoice)) {
      const longest = Math.max(...subtitleLines.map((line) => Array.from(line).length));
      const fontSize = Math.max(20, Math.min(Math.round(size.width * 0.056), Math.floor((size.width * 0.88) / Math.max(1, longest))));
      const lineSpacing = Math.round(fontSize * 0.34);
      const pad = Math.round(fontSize * 0.55);
      const blockHeight = subtitleLines.length * fontSize + (subtitleLines.length - 1) * lineSpacing;
      const boxX = Math.round(size.width * 0.03);
      const boxY = size.height - Math.round(size.height * 0.045) - blockHeight - pad;
      filters.push(
        `drawbox=x=${boxX}:y=${boxY}:w=${size.width - boxX * 2}:h=${blockHeight + pad * 2}:color=black@0.55:t=fill`,
        `drawtext=fontfile=${font}:textfile=${captionFile}:fontsize=${fontSize}:line_spacing=${lineSpacing}:fontcolor=white:x=(w-text_w)/2:y=${boxY + pad}`,
      );
    }
    filters.push('format=yuv420p');
    const args = ['-loop', '1', '-framerate', '24', '-t', String(scene.seconds), '-i', path.join(dir, scene.frame)];
    if (scene.hasVoice && scene.audio) args.push('-i', path.join(dir, scene.audio));
    else args.push('-f', 'lavfi', '-t', String(scene.seconds), '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100');
    args.push('-vf', filters.join(','));
    // 旁白放完用静音补齐到整镜时长，保证句尾的 3 秒停留不被 -shortest 裁掉
    if (scene.hasVoice) args.push('-af', 'apad');
    args.push(
      '-t',
      String(scene.seconds),
      '-r',
      '24',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '23',
      '-c:a',
      'aac',
      '-ar',
      '44100',
      '-ac',
      '2',
      sceneFile,
    );
    const result = await runFfmpeg(args, 120_000);
    if (result.code !== 0 || !fs.existsSync(sceneFile)) {
      throw new HttpError(502, `第 ${scene.idx} 镜合成失败：${result.stderr.slice(-220) || 'ffmpeg 返回非零'}`);
    }
    segments.push(sceneFile);
    patch(id, { progress: Math.min(92, 74 + Math.round((scene.idx / scenes.length) * 16)) });
  }

  const listFile = path.join(dir, 'concat.txt');
  fs.writeFileSync(
    listFile,
    segments.map((file) => `file '${path.basename(file)}'`).join('\n'),
    'utf8',
  );
  const merged = path.join(dir, `${id}-merged.mp4`);
  const concat = await runFfmpeg(['-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', merged], 180_000);
  if (concat.code !== 0 || !fs.existsSync(merged)) throw new HttpError(502, `片段拼接失败：${concat.stderr.slice(-220)}`);

  const finalFile = path.join(dir, `${id}.mp4`);
  let hasVoiceTrack = scenes.some((scene) => scene.hasVoice);
  if (settings.bgmEnabled) {
    const fadeOut = Math.max(0.5, totalSeconds - 1.6);
    const pad = 'aevalsrc=0.20*sin(196*PI*t)+0.16*sin(247*PI*t)+0.12*sin(294*PI*t)+0.10*sin(392*PI*t):s=44100';
    const mix = await runFfmpeg(
      [
        '-i',
        merged,
        '-f',
        'lavfi',
        '-t',
        String(totalSeconds + 0.5),
        '-i',
        pad,
        '-filter_complex',
        `[1:a]lowpass=f=1400,volume=${settings.bgmVolume},afade=t=in:st=0:d=1.4,afade=t=out:st=${fadeOut}:d=1.6[bg];[0:a][bg]amix=inputs=2:duration=first:dropout_transition=0[a]`,
        '-map',
        '0:v:0',
        '-map',
        '[a]',
        '-c:v',
        'copy',
        '-c:a',
        'aac',
        '-ar',
        '44100',
        '-ac',
        '2',
        finalFile,
      ],
      180_000,
    );
    if (mix.code !== 0 || !fs.existsSync(finalFile)) {
      console.warn('[video] 背景音乐混音失败，保留无声轨版本', mix.stderr.slice(-200));
      fs.copyFileSync(merged, finalFile);
    }
    hasVoiceTrack = hasVoiceTrack || settings.bgmEnabled;
  } else {
    fs.copyFileSync(merged, finalFile);
  }

  const cover = path.join(dir, `${id}.jpg`);
  await runFfmpeg(['-ss', '0.3', '-i', finalFile, '-frames:v', '1', '-q:v', '3', cover], 60_000).catch(() => undefined);

  const srt = path.join(dir, `${id}.srt`);
  let cursor = 0;
  const srtLines: string[] = [];
  scenes.forEach((scene, index) => {
    const text = (scene.narration || scene.caption || '').trim();
    if (text) {
      srtLines.push(String(index + 1), `${srtTime(cursor)} --> ${srtTime(cursor + scene.seconds)}`, text, '');
    }
    cursor += scene.seconds;
  });
  fs.writeFileSync(srt, srtLines.join('\n'), 'utf8');

  const duration = (await probeDuration(finalFile)) || totalSeconds;
  const stat = fs.statSync(finalFile);
  patch(id, {
    status: 'ready',
    stage: '已完成',
    progress: 100,
    error: voice.configured ? '' : '未配置语音合成，旁白以字幕呈现',
    file_key: path.basename(finalFile),
    cover_key: fs.existsSync(cover) ? path.basename(cover) : '',
    duration_ms: Math.round(duration * 1000),
    width: size.width,
    height: size.height,
    size_bytes: stat.size,
    has_audio: hasVoiceTrack ? 1 : 0,
    script: JSON.stringify(scenes),
  });

  // 中间片段与拼接清单不必长期保留
  segments.forEach((file) => fs.rmSync(file, { force: true }));
  fs.rmSync(listFile, { force: true });
  fs.rmSync(merged, { force: true });
  return getVideo(id);
}

function srtTime(seconds: number): string {
  const ms = Math.round((seconds % 1) * 1000);
  const total = Math.floor(seconds);
  const h = String(Math.floor(total / 3600)).padStart(2, '0');
  const m = String(Math.floor((total % 3600) / 60)).padStart(2, '0');
  const s = String(total % 60).padStart(2, '0');
  return `${h}:${m}:${s},${String(ms).padStart(3, '0')}`;
}

/* ------------------------------- 查询与维护 ------------------------------- */

export function listVideos(filter: { status?: VideoStatus | 'all'; category?: string; kbId?: string; limit?: number } = {}): VideoRecord[] {
  const where: string[] = [];
  const params: unknown[] = [];
  if (filter.status && filter.status !== 'all') {
    where.push('status = ?');
    params.push(filter.status);
  }
  if (filter.category && filter.category !== 'all') {
    where.push('category = ?');
    params.push(filter.category);
  }
  if (filter.kbId) {
    where.push('kb_ids LIKE ?');
    params.push(`%${filter.kbId}%`);
  }
  const clause = where.length ? ` WHERE ${where.join(' AND ')}` : '';
  const rows = db
    .prepare(`SELECT * FROM videos${clause} ORDER BY created_at DESC LIMIT ?`)
    .all(...params, Math.min(100, filter.limit ?? 30)) as VideoRow[];
  return rows.map(toVideo);
}

export function videoCategories(): { name: string; count: number }[] {
  const rows = db
    .prepare("SELECT category, COUNT(*) AS n FROM videos WHERE status = 'ready' GROUP BY category")
    .all() as { category: string; n: number }[];
  return rows.filter((row) => row.category).map((row) => ({ name: row.category, count: row.n }));
}

/**
 * 推荐播放列表：与用户知识库、错题薄弱学科相关的排前面，其次按热度与新度。
 * 结果带 nextCursor，APP 端可无限下滑。
 */
export function videoFeed(opts: { category?: string; limit?: number; cursor?: number } = {}): { items: VideoRecord[]; nextCursor: number } {
  const limit = Math.min(30, Math.max(1, opts.limit ?? 8));
  const cursor = Math.max(0, Math.round(opts.cursor ?? 0));
  const rows = (
    opts.category && opts.category !== 'all'
      ? db.prepare("SELECT * FROM videos WHERE status = 'ready' AND category = ? ORDER BY created_at DESC LIMIT 200").all(opts.category)
      : db.prepare("SELECT * FROM videos WHERE status = 'ready' ORDER BY created_at DESC LIMIT 200").all()
  ) as VideoRow[];
  const weakSubjects = new Set(dueMistakes(30).map((m) => m.subject).filter(Boolean));
  const learnedKbs = new Set(
    (db.prepare("SELECT DISTINCT kb_id FROM mistakes WHERE kb_id <> ''").all() as { kb_id: string }[]).map((row) => row.kb_id),
  );
  const scored = rows.map((row) => {
    const video = toVideo(row);
    const ageDays = Math.max(0, (Date.now() - Date.parse(`${row.created_at}Z`.replace(' ', 'T'))) / 86_400_000);
    const score =
      video.kbIds.filter((kb) => learnedKbs.has(kb)).length * 12 +
      (weakSubjects.has(video.category) ? 20 : 0) +
      video.likeCount * 4 +
      Math.min(10, video.viewCount * 0.5) +
      Math.max(0, 12 - ageDays);
    return { video, score };
  });
  scored.sort((a, b) => b.score - a.score || b.video.createdAt.localeCompare(a.video.createdAt));
  const slice = scored.slice(cursor, cursor + limit);
  return { items: slice.map((item) => item.video), nextCursor: cursor + slice.length >= scored.length ? -1 : cursor + limit };
}

export function markVideoEvent(id: string, kind: 'play' | 'like'): void {
  const row = db.prepare('SELECT id FROM videos WHERE id = ?').get(id) as { id: string } | undefined;
  if (!row) throw new HttpError(404, '视频不存在');
  db.prepare('INSERT INTO video_events (video_id, kind) VALUES (?, ?)').run(id, kind);
  if (kind === 'play') db.prepare('UPDATE videos SET view_count = view_count + 1 WHERE id = ?').run(id);
  else db.prepare('UPDATE videos SET like_count = like_count + 1 WHERE id = ?').run(id);
}

export function deleteVideo(id: string): void {
  const row = db.prepare('SELECT id, category FROM videos WHERE id = ?').get(id) as { id: string; category: string } | undefined;
  if (!row) throw new HttpError(404, '视频不存在');
  db.prepare('DELETE FROM videos WHERE id = ?').run(id);
  db.prepare("DELETE FROM note_links WHERE target_type = 'video' AND target_id = ?").run(id);
  const directory = path.join(videoRoot(), safeCategory(row.category), id);
  if (directory.startsWith(videoRoot())) fs.rmSync(directory, { recursive: true, force: true });
}

/** 网页搜索兜底时，只留下明显是视频/课堂的来源 */
const VIDEO_HOST_HINTS = [
  'bilibili.com',
  'b23.tv',
  'ixigua.com',
  'v.youku.com',
  'v.qq.com',
  'douyin.com',
  'haokan.baidu.com',
  'video.baidu.com',
  'youtube.com',
  'youtu.be',
  'open.163.com',
  'course.163.com',
  'icourse',
  '1905.com',
  'tv.sohu.com',
  'xinpianchang.com',
];
const VIDEO_TEXT_HINTS = ['视频', '动画', '公开课', '教学', '讲解', '课堂', '例题', '演示'];

function isVideoish(result: WebSearchResult): boolean {
  const link = (result.url || '').toLowerCase();
  if (VIDEO_HOST_HINTS.some((host) => link.includes(host))) return true;
  if (/baike|zhihu\.com\/question|wenku|doc88|book118|xueshu/i.test(link)) return false;
  const text = `${result.title}${result.snippet}`;
  return VIDEO_TEXT_HINTS.some((hint) => text.includes(hint));
}

/**
 * 联网找讲解视频：优先抓必应视频结果页（能拿到真实地址、平台、时长），
 * 抓不到时退回网页搜索并过滤掉百科/文档类来源。
 * 搜索结果不给可直接播放的直链，由前端 / APP 打开原站观看，或一键收藏进播放列表。
 */
export async function searchVideos(query: string, limit = 8): Promise<VideoRecord[]> {
  const clean = (query || '').trim();
  if (!clean) throw new HttpError(400, '请填写要搜索的知识点或题型');
  const wanted = Math.min(12, Math.max(1, limit));
  const key = keywordQuery(`${clean} 讲解视频`, 48) || `${clean} 讲解视频`;
  let results: Array<WebSearchResult & Partial<VideoSearchResult>> = [];
  let failure = '';
  try {
    results = await searchVideoResults(key, wanted);
  } catch (err) {
    failure = err instanceof Error ? err.message : '视频搜索失败';
    try {
      results = (await searchWeb(key, wanted * 2)).filter(isVideoish).slice(0, wanted);
    } catch (innerErr) {
      failure = innerErr instanceof Error ? innerErr.message : failure;
    }
  }
  if (!results.length) {
    throw new HttpError(502, `${failure}；也可以换个说法，例如「两位数乘法 动画」`);
  }
  return results.map((result) => {
    const id = `ext-${crypto.createHash('sha1').update(result.url).digest('hex').slice(0, 16)}`;
    const local = db.prepare('SELECT * FROM videos WHERE external_url = ?').get(result.url) as VideoRow | undefined;
    if (local) return toVideo(local);
    return {
      ...toVideo({
        ...blankRow(),
        id,
        title: result.title.slice(0, 80),
        topic: clean.slice(0, 200),
        external_url: result.url,
        transcript: result.snippet.slice(0, 600),
        duration_ms: result.durationMs || 0,
        source: 'external',
        status: 'ready',
      } as VideoRow),
    };
  });
}

function blankRow(): Omit<VideoRow, 'id' | 'title' | 'external_url' | 'transcript' | 'source' | 'status'> {
  return {
    category: '网络视频',
    kb_ids: '[]',
    topic: '',
    style: 'external',
    stage: '',
    progress: 100,
    error: '',
    file_key: '',
    cover_key: '',
    duration_ms: 0,
    width: 0,
    height: 0,
    size_bytes: 0,
    has_audio: 0,
    script: '[]',
    view_count: 0,
    like_count: 0,
    created_at: '',
    updated_at: '',
  };
}

/** 把外部视频链接收进播放列表（分类落库，之后和自制动画一起推荐） */
export function saveExternalVideo(input: {
  title?: string;
  url?: string;
  category?: string;
  kbIds?: string[];
  topic?: string;
  summary?: string;
}): VideoRecord {
  const url = (input.url || '').trim();
  if (!/^https?:\/\//i.test(url)) throw new HttpError(400, '只能收藏 http(s) 链接');
  const title = (input.title || '').trim().slice(0, 80) || url.slice(0, 60);
  const existing = db.prepare('SELECT * FROM videos WHERE external_url = ?').get(url) as VideoRow | undefined;
  if (existing) return toVideo(existing);
  const id = newId();
  db.prepare(
    `INSERT INTO videos (id, title, category, kb_ids, topic, style, status, stage, progress, script, transcript, source, external_url)
     VALUES (?, ?, ?, ?, ?, 'external', 'ready', '已收藏', 100, '[]', ?, 'external', ?)`,
  ).run(
    id,
    title,
    (input.category || '网络视频').trim().slice(0, 24),
    JSON.stringify(Array.from(new Set((input.kbIds || []).filter(Boolean))).slice(0, 4)),
    (input.topic || '').trim().slice(0, 200),
    (input.summary || '').slice(0, 600),
    url.slice(0, 500),
  );
  return getVideo(id);
}

/** 视频任务体检信息：设置页与视频页顶部提示用 */
export async function videoCapabilities(): Promise<Record<string, unknown>> {
  const settings = getVideoSettings();
  const ffmpeg = await ffmpegStatus();
  return {
    ffmpeg,
    font: SVG_FONT,
    illustration: { configured: Boolean(process.env.MODELSCOPE_API_TOKEN?.trim()), model: process.env.ILLUSTRATION_MODEL || 'Tongyi-MAI/Z-Image-Turbo' },
    tts: ttsStatus(settings),
    settings,
  };
}

export function videoChecksum(file: string): string {
  return crypto.createHash('sha1').update(path.basename(file)).digest('hex').slice(0, 8);
}
