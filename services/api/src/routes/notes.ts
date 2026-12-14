import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, HttpError } from '../http';
import {
  allNoteCategories,
  createNote,
  deleteNote,
  getNote,
  linkNote,
  listNoteCategories,
  listNotes,
  notesForTarget,
  saveNoteCategories,
  unlinkNote,
  updateNote,
} from '../services/notes';

export const notesRouter = Router();

const TARGET_TYPES = ['knowledge', 'document', 'mistake', 'practice', 'question', 'video', 'extension'] as const;

const noteSchema = z.object({
  title: z.string().min(1, '请填写笔记标题').max(120),
  content: z.string().max(20_000).optional(),
  category: z.string().max(20).optional(),
  tags: z.array(z.string().max(20)).max(12).optional(),
  source: z.string().max(20).optional(),
  kbId: z.string().max(80).optional(),
  starred: z.boolean().optional(),
  links: z
    .array(
      z.object({
        targetType: z.enum(TARGET_TYPES),
        targetId: z.string().min(1).max(80),
        label: z.string().max(120).default(''),
      }),
    )
    .max(40)
    .optional(),
});

const listSchema = z.object({
  category: z.string().max(20).optional(),
  q: z.string().max(60).optional(),
  kbId: z.string().max(80).optional(),
  targetType: z.enum(TARGET_TYPES).optional(),
  targetId: z.string().max(80).optional(),
  starred: z.enum(['1', 'true']).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).max(100_000).optional(),
});

notesRouter.get(
  '/',
  asyncHandler((req, res) => {
    const q = listSchema.parse(req.query);
    const page = listNotes({
      category: q.category,
      query: q.q,
      kbId: q.kbId,
      targetType: q.targetType,
      targetId: q.targetId,
      starredOnly: q.starred === '1' || q.starred === 'true',
      limit: q.limit,
      offset: q.offset,
    });
    res.json({ ...page, categories: allNoteCategories() });
  }),
);

notesRouter.get('/categories', asyncHandler((_req, res) => {
  res.json({ items: allNoteCategories(), saved: listNoteCategories() });
}));

/** 自定义分类列表：只影响筛选条展示，不删除已有笔记 */
notesRouter.put(
  '/categories',
  asyncHandler((req, res) => {
    const input = z.object({ items: z.array(z.string().max(20)).max(30) }).parse(req.body);
    res.json({ items: saveNoteCategories(input.items) });
  }),
);

notesRouter.delete(
  '/categories/:name',
  asyncHandler((req, res) => {
    const name = decodeURIComponent(req.params.name).trim().slice(0, 20);
    if (!name) throw new HttpError(400, '分类名不合法');
    const used = allNoteCategories().find((item) => item.name === name);
    if (used && used.count > 0) throw new HttpError(409, `还有 ${used.count} 条笔记使用这个分类，请先修改它们`);
    res.json({ items: saveNoteCategories(listNoteCategories().filter((item) => item !== name)) });
  }),
);

notesRouter.post(
  '/',
  asyncHandler((req, res) => {
    res.status(201).json({ note: createNote(noteSchema.parse(req.body)) });
  }),
);

/** 某个对象下的笔记：视频播放页、错题详情页的「相关笔记」 */
notesRouter.get(
  '/for/:targetType/:targetId',
  asyncHandler((req, res) => {
    const targetType = z.enum(TARGET_TYPES).parse(req.params.targetType);
    res.json({ items: notesForTarget(targetType, req.params.targetId.slice(0, 80)) });
  }),
);

notesRouter.get('/:id', asyncHandler((req, res) => res.json({ note: getNote(req.params.id) })));

notesRouter.patch(
  '/:id',
  asyncHandler((req, res) => {
    const input = noteSchema.partial().parse(req.body);
    res.json({ note: updateNote(req.params.id, input) });
  }),
);

notesRouter.delete(
  '/:id',
  asyncHandler((req, res) => {
    deleteNote(req.params.id);
    res.json({ ok: true });
  }),
);

notesRouter.post(
  '/:id/links',
  asyncHandler((req, res) => {
    const input = z
      .object({
        targetType: z.enum(TARGET_TYPES),
        targetId: z.string().min(1).max(80),
        label: z.string().max(120).optional(),
      })
      .parse(req.body);
    res.json({ note: linkNote(req.params.id, input.targetType, input.targetId, input.label || '') });
  }),
);

notesRouter.delete(
  '/:id/links',
  asyncHandler((req, res) => {
    const source = { ...(req.query as Record<string, unknown>), ...((req.body as Record<string, unknown>) || {}) };
    const input = z
      .object({ targetType: z.enum(TARGET_TYPES), targetId: z.string().min(1).max(80) })
      .parse(source);
    res.json({ note: unlinkNote(req.params.id, input.targetType, input.targetId) });
  }),
);
