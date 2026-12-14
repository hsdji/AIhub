import { Router } from 'express';
import { z } from 'zod';
import { abortSignalFor, asyncHandler, HttpError, rateLimit } from '../http';
import { getNote, notesForTarget } from '../services/notes';
import {
  EXTENSION_MODULES,
  EXTENSION_STAGES,
  deleteExtension,
  extensionModuleStats,
  generateExtensions,
  getExtension,
  listExtensions,
} from '../services/extensions';

export const extensionsRouter = Router();

/** 同一模块不并发重复生成，避免连点重复扣额度 */
const running = new Set<string>();

const generateSchema = z.object({
  kbId: z.string().max(80).optional(),
  module: z.string().max(20).optional(),
  stage: z.string().max(20).optional(),
  topic: z.string().max(100).optional(),
  count: z.number().int().min(1).max(6).optional(),
  anchor: z.string().max(20_000).optional(),
  createNotes: z.boolean().optional(),
  offline: z.boolean().optional(),
});

extensionsRouter.get(
  '/',
  asyncHandler((req, res) => {
    const q = z
      .object({
        kbId: z.string().max(80).optional(),
        module: z.string().max(20).optional(),
        stage: z.string().max(20).optional(),
        q: z.string().max(60).optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
      })
      .parse(req.query);
    res.json({
      items: listExtensions({ ...q, query: q.q }),
      modules: extensionModuleStats(),
      moduleOptions: EXTENSION_MODULES,
      stages: EXTENSION_STAGES,
    });
  }),
);

/** 联网搜索该学段的竞赛/拓展资料，整理成条目并同步落成笔记 */
extensionsRouter.post(
  '/generate',
  rateLimit({ windowMs: 60_000, max: 8 }),
  asyncHandler(async (req, res) => {
    const input = generateSchema.parse(req.body);
    const key = `${input.kbId || ''}|${input.module || ''}|${input.stage || ''}|${input.topic || ''}`;
    if (running.has(key)) throw new HttpError(409, '这个模块正在生成中，请等它完成后再试');
    running.add(key);
    const { signal, dispose } = abortSignalFor(res);
    try {
      const result = await generateExtensions({ ...input, signal });
      dispose();
      res.status(201).json(result);
    } catch (err) {
      dispose();
      throw err;
    } finally {
      running.delete(key);
    }
  }),
);

extensionsRouter.get(
  '/:id',
  asyncHandler((req, res) => {
    const item = getExtension(req.params.id);
    let note = null;
    if (item.noteId) {
      try {
        note = getNote(item.noteId);
      } catch {
        note = null;
      }
    }
    res.json({ item, note, notes: note ? [note] : notesForTarget('extension', item.id) });
  }),
);

extensionsRouter.delete(
  '/:id',
  asyncHandler((req, res) => {
    deleteExtension(req.params.id);
    res.json({ ok: true });
  }),
);
