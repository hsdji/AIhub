import { Router } from 'express';
import { z } from 'zod';
import { db } from '../db';
import { asyncHandler } from '../http';
import { dueMistakes, listMistakes, mistakeCountsByKb, mistakeStats } from '../services/mistakes';
import { listSets, practiceStats } from '../services/practice';
import { extensionModuleStats, listExtensions } from '../services/extensions';
import { listVideos, videoCategories } from '../services/video';
import { listNotes } from '../services/notes';

export const learningRouter = Router();

/**
 * 学习看板：把错题、练习、知识扩展、视频四条线的数据汇成一页，
 * 回答「今天该复习什么、哪块最弱、学到哪了」。
 */
learningRouter.get(
  '/overview',
  asyncHandler((req, res) => {
    const days = z.coerce.number().int().min(1).max(120).optional().parse(req.query.days) ?? 30;
    const mistakes = mistakeStats();
    const practice = practiceStats();
    const due = dueMistakes(10);
    const recentMistakes = listMistakes({ sort: 'recent', limit: 8 }).items;
    const activity = db
      .prepare(
        `SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS n
           FROM mistakes
          WHERE created_at >= datetime('now', ?)
          GROUP BY day ORDER BY day ASC`,
      )
      .all(`-${days} days`) as { day: string; n: number }[];
    const reviews = db
      .prepare(
        `SELECT substr(updated_at, 1, 10) AS day, COUNT(*) AS n
           FROM mistakes
          WHERE last_review_at <> '' AND updated_at >= datetime('now', ?)
          GROUP BY day ORDER BY day ASC`,
      )
      .all(`-${days} days`) as { day: string; n: number }[];
    res.json({
      rangeDays: days,
      mistakes,
      practice,
      due: { count: mistakes.due, items: due },
      recentMistakes,
      weakSubjects: mistakes.subjects.slice(0, 6),
      weakKnowledge: practice.weakKnowledge.slice(0, 8),
      countsByKb: mistakeCountsByKb(),
      notes: { total: listNotes({ limit: 1 }).total, recent: listNotes({ limit: 6 }).items },
      extensions: { modules: extensionModuleStats(), recent: listExtensions({ limit: 6 }) },
      videos: { categories: videoCategories(), recent: listVideos({ status: 'ready', limit: 6 }) },
      activity,
      reviews,
    });
  }),
);

/** 待复习队列的完整列表，Web 首页卡片与 APP「今日复习」共用 */
learningRouter.get(
  '/review',
  asyncHandler((req, res) => {
    const limit = z.coerce.number().int().min(1).max(100).optional().parse(req.query.limit) ?? 30;
    const items = dueMistakes(limit);
    res.json({ items, stats: mistakeStats() });
  }),
);
