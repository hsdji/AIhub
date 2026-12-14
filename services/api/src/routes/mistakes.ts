import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { asyncHandler, abortSignalFor, HttpError, rateLimit, streamFile } from '../http';
import { ocrImage } from '../services/extract';
import { MAX_IMAGE_BYTES, validateImage } from '../services/images';
import {
  recordMistakeOccurrence,
  deleteMistake,
  dueMistakes,
  extractMistakes,
  getMistake,
  listMistakes,
  mistakeImageFile,
  mistakeStats,
  reviewMistake,
  saveMistakeImage,
  updateMistake,
  weakMistakes,
} from '../services/mistakes';
import { notesForTarget } from '../services/notes';

export const mistakesRouter = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMAGE_BYTES, files: 1 },
});

const listSchema = z.object({
  kbId: z.string().max(80).optional(),
  status: z.enum(['open', 'reviewing', 'mastered', 'all']).optional(),
  subject: z.string().max(40).optional(),
  tag: z.string().max(20).optional(),
  q: z.string().max(60).optional(),
  due: z.enum(['1', 'true']).optional(),
  sort: z.enum(['recent', 'due', 'mastery', 'wrong']).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).max(100_000).optional(),
});

const mistakeSchema = z.object({
  kbId: z.string().max(80).optional(),
  subject: z.string().max(40).optional(),
  topic: z.string().max(80).optional(),
  question: z.string().min(1, '题干不能为空').max(6000),
  options: z.array(z.string().max(400)).max(8).optional(),
  studentAnswer: z.string().max(2000).optional(),
  answer: z.string().max(2000).optional(),
  analysis: z.string().max(4000).optional(),
  difficulty: z.number().int().min(1).max(5).optional(),
  tags: z.array(z.string().max(20)).max(10).optional(),
  source: z.string().max(20).optional(),
  sourceRef: z.string().max(80).optional(),
});

/** 列表页一次带回筛选条数据，避免前端再发一次 stats 请求 */
mistakesRouter.get('/', asyncHandler((req, res) => {
  const q = listSchema.parse(req.query);
  const page = listMistakes({
    kbId: q.kbId,
    status: q.status,
    subject: q.subject,
    tag: q.tag,
    query: q.q,
    dueOnly: q.due === '1' || q.due === 'true',
    sort: q.sort,
    limit: q.limit,
    offset: q.offset,
  });
  res.json({ ...page, stats: mistakeStats() });
}));

mistakesRouter.get('/stats', asyncHandler((_req, res) => {
  res.json(mistakeStats());
}));

/** 今日到期的复习队列，Web 首页与 APP 复习页共用 */
mistakesRouter.get('/due', asyncHandler((req, res) => {
  const limit = z.coerce.number().int().min(1).max(100).optional().parse(req.query.limit);
  res.json({ items: dueMistakes(limit ?? 20), stats: mistakeStats() });
}));

/** 按知识库取薄弱错题，练习生成页的「针对薄弱点」提示用 */
mistakesRouter.get('/weak', asyncHandler((req, res) => {
  const kbIds = String(req.query.kbIds || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 6);
  const limit = z.coerce.number().int().min(1).max(30).optional().parse(req.query.limit);
  res.json({ items: weakMistakes(kbIds, limit ?? 12) });
}));

/**
 * 新建错题：同一知识库里题干相同（忽略空白与标点差异）时合并为「再错一次」，
 * 返回 merged 让前端提示「已并入已有错题」，避免错题本被重复条目淹没。
 */
mistakesRouter.post('/', asyncHandler((req, res) => {
  const input = mistakeSchema.parse(req.body);
  const result = recordMistakeOccurrence(input);
  res.status(result.merged ? 200 : 201).json(result);
}));

/** 文字录题：把一段手粘的作业/试卷文字交给模型，拆成若干错题入库 */
mistakesRouter.post(
  '/extract',
  rateLimit({ windowMs: 60_000, max: 20 }),
  asyncHandler(async (req, res) => {
    const body = z
      .object({
        text: z.string().min(4, '请粘贴题目文字').max(20_000),
        kbId: z.string().max(80).optional(),
        model: z.string().max(80).optional(),
      })
      .parse(req.body);
    const { signal, dispose } = abortSignalFor(res);
    const result = await extractMistakes(body.text, {
      kbId: body.kbId,
      model: body.model,
      signal,
      source: 'paste',
    });
    dispose();
    res.status(201).json(result);
  }),
);

/** 拍照录题：先 OCR 再抽取，OCR 为空时如实返回提示而不是报错 */
mistakesRouter.post(
  '/scan',
  rateLimit({ windowMs: 60_000, max: 12 }),
  upload.single('file'),
  asyncHandler(async (req, res) => {
    if (!req.file) throw new HttpError(400, '请拍摄或选择一张错题照片');
    const { ext } = validateImage(req.file.buffer);
    const kbId = typeof req.body?.kbId === 'string' ? req.body.kbId.slice(0, 80) : '';
    const { signal, dispose } = abortSignalFor(res);
    const text = await ocrImage(req.file.buffer, ext, signal);
    if (!text.trim()) {
      dispose();
      res.status(201).json({ items: [], merged: 0, skipped: 0, ocrText: '', warning: '照片里没有识别出文字，请拍得更近更清晰，或改用文字录入' });
      return;
    }
    const result = await extractMistakes(text, { kbId, signal, source: 'photo' });
    dispose();
    res.status(201).json({ ...result, ocrText: text.slice(0, 4000) });
  }),
);

mistakesRouter.get(
  '/:id',
  asyncHandler((req, res) => {
    const mistake = getMistake(req.params.id);
    res.json({ mistake, notes: notesForTarget('mistake', mistake.id) });
  }),
);

mistakesRouter.patch(
  '/:id',
  asyncHandler((req, res) => {
    const input = mistakeSchema.partial().omit({ source: true, sourceRef: true }).extend({
      status: z.enum(['open', 'reviewing', 'mastered']).optional(),
    }).parse(req.body);
    res.json({ mistake: updateMistake(req.params.id, input) });
  }),
);

mistakesRouter.delete(
  '/:id',
  asyncHandler((req, res) => {
    deleteMistake(req.params.id);
    res.json({ ok: true });
  }),
);

/** 复习打卡：ok=false 时掌握度清零并次日再练 */
mistakesRouter.post(
  '/:id/review',
  asyncHandler((req, res) => {
    const ok = z.object({ ok: z.boolean() }).parse(req.body).ok;
    res.json({ mistake: reviewMistake(req.params.id, ok) });
  }),
);

mistakesRouter.post(
  '/:id/image',
  upload.single('file'),
  asyncHandler((req, res) => {
    if (!req.file) throw new HttpError(400, '请选择一张图片');
    const { ext } = validateImage(req.file.buffer);
    res.status(201).json({ mistake: saveMistakeImage(req.params.id, ext, req.file.buffer) });
  }),
);

mistakesRouter.get(
  '/:id/image',
  asyncHandler((req, res) => {
    const file = mistakeImageFile(req.params.id);
    if (!file) throw new HttpError(404, '这道题还没有配图');
    streamFile(req, res, file);
  }),
);
