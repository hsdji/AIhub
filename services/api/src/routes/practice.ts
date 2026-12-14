import { Router } from 'express';
import { z } from 'zod';
import { abortSignalFor, asyncHandler, HttpError, rateLimit } from '../http';
import { recordMistakeOccurrence } from '../services/mistakes';
import { notesForTarget } from '../services/notes';
import {
  bindQuestionMistake,
  createSetFromMistakes,
  deleteSet,
  exportSetPdf,
  generatePracticeSet,
  getQuestion,
  getSet,
  gradeSet,
  listSets,
  practiceStats,
  setMarkdown,
} from '../services/practice';

export const practiceRouter = Router();

const QUESTION_TYPE_VALUES = ['choice', 'multi', 'fill', 'judge', 'short'] as const;

/** 同一套题不并发生成/判分，避免连点重复扣额度 */
const busy = new Set<string>();
function lock(key: string): () => void {
  if (busy.has(key)) throw new HttpError(409, '这份练习正在处理中，请完成后重试');
  busy.add(key);
  return () => busy.delete(key);
}

const generateSchema = z.object({
  kbIds: z.array(z.string().max(80)).max(6).default([]),
  stage: z.string().max(20).optional(),
  focus: z.string().max(300).optional(),
  count: z.number().int().min(1).max(30).optional(),
  difficulty: z.number().int().min(1).max(5).optional(),
  useMistakes: z.boolean().optional(),
  types: z.array(z.enum(QUESTION_TYPE_VALUES)).max(5).optional(),
  model: z.string().max(80).optional(),
  title: z.string().max(80).optional(),
  extraText: z.string().max(20_000).optional(),
});

practiceRouter.get('/stats', asyncHandler((_req, res) => {
  res.json(practiceStats());
}));

practiceRouter.get(
  '/sets',
  asyncHandler((req, res) => {
    const q = z
      .object({
        kbId: z.string().max(80).optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
      })
      .parse(req.query);
    res.json({ items: listSets(q), stats: practiceStats() });
  }),
);

practiceRouter.post(
  '/sets',
  rateLimit({ windowMs: 60_000, max: 10 }),
  asyncHandler(async (req, res) => {
    const input = generateSchema.parse(req.body);
    const unlock = lock(`generate:${input.kbIds.join(',')}:${input.focus}:${input.count}`);
    const { signal, dispose } = abortSignalFor(res);
    try {
      const set = await generatePracticeSet({ ...input, signal });
      dispose();
      res.status(201).json({ set });
    } catch (err) {
      dispose();
      throw err;
    } finally {
      unlock();
    }
  }),
);

/** 错题一键转练习：不调模型，直接把错题本薄弱点重组成一套题 */
practiceRouter.post(
  '/sets/from-mistakes',
  asyncHandler((req, res) => {
    const input = z
      .object({
        kbId: z.string().max(80).optional(),
        limit: z.number().int().min(1).max(30).optional(),
        title: z.string().max(80).optional(),
      })
      .parse(req.body);
    res.status(201).json({ set: createSetFromMistakes(input) });
  }),
);

practiceRouter.get(
  '/sets/:id',
  asyncHandler((req, res) => {
    const set = getSet(req.params.id);
    res.json({ set, notes: notesForTarget('practice', set.id) });
  }),
);

practiceRouter.delete(
  '/sets/:id',
  asyncHandler((req, res) => {
    deleteSet(req.params.id);
    res.json({ ok: true });
  }),
);

practiceRouter.post(
  '/sets/:id/grade',
  asyncHandler((req, res) => {
    const input = z
      .object({
        answers: z
          .array(z.object({ questionId: z.string().max(80), answer: z.string().max(2000) }))
          .max(60)
          .default([]),
        manual: z
          .array(z.object({ questionId: z.string().max(80), correct: z.boolean() }))
          .max(60)
          .optional(),
        addToMistakes: z.boolean().optional(),
      })
      .parse(req.body);
    const unlock = lock(`grade:${req.params.id}`);
    try {
      res.json(gradeSet(req.params.id, input));
    } finally {
      unlock();
    }
  }),
);

/** 练习卷 / 答案卷的 Markdown，前端预览与复制用 */
practiceRouter.get(
  '/sets/:id/markdown',
  asyncHandler((req, res) => {
    const withAnswers = req.query.answers === '1' || req.query.answers === 'true';
    res.type('text/markdown; charset=utf-8').send(setMarkdown(getSet(req.params.id), { answers: withAnswers }));
  }),
);

practiceRouter.post(
  '/sets/:id/pdf',
  rateLimit({ windowMs: 60_000, max: 6 }),
  asyncHandler(async (req, res) => {
    const withAnswers = req.body?.withAnswers === true;
    const { signal, dispose } = abortSignalFor(res);
    try {
      const url = await exportSetPdf(req.params.id, withAnswers);
      dispose();
      res.json({ url });
    } catch (err) {
      dispose();
      throw err;
    }
  }),
);

practiceRouter.get(
  '/questions/:id',
  asyncHandler((req, res) => {
    res.json(getQuestion(req.params.id));
  }),
);

/** 单题手动加入错题本（判分时可选择关闭回写，这里给用户补一条入口） */
practiceRouter.post(
  '/questions/:id/to-mistake',
  asyncHandler((req, res) => {
    const { question, set } = getQuestion(req.params.id);
    const { mistake } = recordMistakeOccurrence({
      kbId: set.kbIds[0] || '',
      subject: question.knowledge || set.stage || '综合',
      topic: question.knowledge || set.focus || '',
      question: question.stem,
      options: question.options,
      studentAnswer: question.answered,
      answer: question.answer,
      analysis: question.analysis,
      difficulty: question.difficulty,
      tags: ['练习错题'],
      source: 'practice',
      sourceRef: set.id,
    });
    bindQuestionMistake(question.id, mistake.id);
    res.status(201).json({ mistake });
  }),
);
