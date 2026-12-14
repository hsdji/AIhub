import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, HttpError, rateLimit, streamFile } from '../http';
import { getMistake } from '../services/mistakes';
import { getQuestion } from '../services/practice';
import { videoSettingsSchema } from '../services/tts';
import {
  createVideoJob,
  deleteVideo,
  getVideo,
  listVideos,
  markVideoEvent,
  requeueVideo,
  saveExternalVideo,
  searchVideos,
  videoCapabilities,
  videoCategories,
  videoFeed,
  videoFileForKey,
  videoFilePath,
} from '../services/video';
import { getVideoSettings, saveVideoSettings } from '../services/tts';
import { getExtension } from '../services/extensions';

export const videosRouter = Router();

const createSchema = z.object({
  kbIds: z.array(z.string().max(80)).max(4).default([]),
  topic: z.string().max(200).optional(),
  title: z.string().max(80).optional(),
  category: z.string().max(24).optional(),
  style: z.enum(['anime', 'cartoon', 'picture-book', 'minimal']).optional(),
  sceneCount: z.number().int().min(2).max(12).optional(),
  useMistakes: z.boolean().optional(),
  material: z.string().max(20_000).optional(),
  model: z.string().max(80).optional(),
});

videosRouter.get('/capabilities', asyncHandler(async (_req, res) => {
  res.json(await videoCapabilities());
}));

videosRouter.get('/settings', asyncHandler((_req, res) => {
  res.json({ settings: getVideoSettings() });
}));

videosRouter.put(
  '/settings',
  asyncHandler((req, res) => {
    const patch = videoSettingsSchema.partial().parse(req.body);
    res.json({ settings: saveVideoSettings(patch) });
  }),
);

videosRouter.get(
  '/',
  asyncHandler((req, res) => {
    const q = z
      .object({
        status: z.enum(['queued', 'scripting', 'illustrating', 'voicing', 'compositing', 'ready', 'failed', 'all']).optional(),
        category: z.string().max(24).optional(),
        kbId: z.string().max(80).optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
      })
      .parse(req.query);
    res.json({ items: listVideos(q), categories: videoCategories() });
  }),
);

/** 类抖音的推荐流：与知识库、错题薄弱点相关的排前面，带 cursor 无限下滑 */
videosRouter.get(
  '/feed',
  asyncHandler((req, res) => {
    const q = z
      .object({
        category: z.string().max(24).optional(),
        limit: z.coerce.number().int().min(1).max(30).optional(),
        cursor: z.coerce.number().int().min(-1).max(200).optional(),
      })
      .parse(req.query);
    res.json(videoFeed({ ...q, cursor: Math.max(0, q.cursor ?? 0) }));
  }),
);

/** 联网找同类讲解视频：返回来源页，可直接观看或收藏进播放列表 */
videosRouter.get(
  '/search',
  rateLimit({ windowMs: 60_000, max: 20 }),
  asyncHandler(async (req, res) => {
    const q = z
      .object({ q: z.string().min(2, '请填写要搜索的知识点').max(80), limit: z.coerce.number().int().min(1).max(12).optional() })
      .parse(req.query);
    try {
      res.json({ items: await searchVideos(q.q, q.limit ?? 8) });
    } catch (err) {
      // 搜索不可用时给出空列表和原因，APP 端继续展示自制动画
      res.json({ items: [], warning: err instanceof Error ? err.message : '联网搜索失败' });
    }
  }),
);

videosRouter.post(
  '/',
  rateLimit({ windowMs: 60_000, max: 6 }),
  asyncHandler(async (req, res) => {
    const input = createSchema.parse(req.body);
    const video = await createVideoJob(input);
    res.status(201).json({ video });
  }),
);

/** 收藏外部视频链接，进入同一个分类体系与推荐流 */
videosRouter.post(
  '/external',
  asyncHandler((req, res) => {
    const input = z
      .object({
        title: z.string().max(120).optional(),
        url: z.string().max(600),
        category: z.string().max(24).optional(),
        kbIds: z.array(z.string().max(80)).max(4).optional(),
        topic: z.string().max(200).optional(),
        summary: z.string().max(600).optional(),
      })
      .parse(req.body);
    res.status(201).json({ video: saveExternalVideo(input) });
  }),
);

/**
 * 一键讲解：把某道错题或某道题变成一条动画。
 * 素材直接写进旁白脚本上下文，因此不依赖知识库是否已有资料。
 */
videosRouter.post(
  '/explain',
  rateLimit({ windowMs: 60_000, max: 6 }),
  asyncHandler(async (req, res) => {
    const input = z
      .object({
        mistakeId: z.string().max(80).optional(),
        questionId: z.string().max(80).optional(),
        extensionId: z.string().max(80).optional(),
        model: z.string().max(80).optional(),
      })
      .parse(req.body);
    const parts: string[] = [];
    let kbId = '';
    let topic = '';
    let category = '错题讲解';
    if (input.mistakeId) {
      const mistake = getMistake(input.mistakeId);
      kbId = mistake.kbId;
      topic = `讲清这道${mistake.subject || ''}错题：${mistake.topic || mistake.question.slice(0, 40)}`;
      parts.push(
        `【题目】${mistake.question}`,
        mistake.options.length ? `【选项】\n${mistake.options.join('\n')}` : '',
        `【学生作答】${mistake.studentAnswer || '未记录'}`,
        `【正确答案】${mistake.answer || '未记录'}`,
        `【讲解要点】${mistake.analysis || '先指出错因，再讲正确思路，最后给一个同类小题'}`,
        `【已错次数】${mistake.wrongCount} 次，属于薄弱点，请重点讲`,
      );
    }
    if (input.questionId) {
      const { question, set } = getQuestion(input.questionId);
      kbId = kbId || set.kbIds[0] || '';
      topic = `讲解这道${set.stage || ''}题目：${question.knowledge || question.stem.slice(0, 40)}`;
      parts.push(
        `【题目】${question.stem}`,
        question.options.length ? `【选项】\n${question.options.join('\n')}` : '',
        `【答案】${question.answer}`,
        `【解析】${question.analysis}`,
      );
    }
    if (input.extensionId) {
      const item = getExtension(input.extensionId);
      kbId = kbId || item.kbId;
      topic = `${item.module}拓展：${item.title}`;
      category = '知识拓展';
      parts.push(
        `【主题】${item.title}`,
        `【一句话简介】${item.summary}`,
        `【讲解素材】\n${item.content.slice(0, 6000)}`,
      );
    }
    if (!parts.length) throw new HttpError(400, '请指定要讲解的错题或题目');
    const video = await createVideoJob({
      kbIds: kbId ? [kbId] : [],
      topic: topic.slice(0, 200),
      title: topic.slice(0, 60) || '错题讲解',
      category,
      material: parts.filter(Boolean).join('\n\n'),
      model: input.model,
    });
    res.status(201).json({ video });
  }),
);

videosRouter.get('/:id', asyncHandler((req, res) => res.json({ video: getVideo(req.params.id) })));

videosRouter.delete(
  '/:id',
  asyncHandler((req, res) => {
    deleteVideo(req.params.id);
    res.json({ ok: true });
  }),
);

videosRouter.post(
  '/:id/retry',
  asyncHandler((req, res) => {
    const input = z
      .object({ sceneCount: z.number().int().min(2).max(12).optional(), model: z.string().max(80).optional() })
      .parse(req.body || {});
    res.json({ video: requeueVideo(req.params.id, input) });
  }),
);

/** 播放 / 点赞计数，推荐流据此排序 */
videosRouter.post(
  '/:id/event',
  asyncHandler((req, res) => {
    const kind = z.enum(['play', 'like']).parse(req.body?.kind);
    markVideoEvent(req.params.id, kind);
    res.json({ ok: true });
  }),
);

type MediaKind = 'stream' | 'cover' | 'caption';

function mediaFile(id: string, kind: MediaKind): string {
  const video = getVideo(id);
  let file: string | null = null;
  if (kind === 'stream') file = videoFilePath({ category: video.category, id: video.id, fileKey: video.fileKey });
  if (kind === 'cover')
    file =
      videoFileForKey(video.category, video.id, video.coverKey) ||
      videoFileForKey(video.category, video.id, `${video.id}.jpg`);
  if (kind === 'caption') file = videoFileForKey(video.category, video.id, `${video.id}.srt`);
  if (!file) {
    if (video.externalUrl) throw new HttpError(400, '这条视频来自网络，请打开原始链接观看');
    throw new HttpError(404, video.status === 'ready' ? '视频文件已丢失，请重新生成' : '视频还在生成中');
  }
  return file;
}

for (const kind of ['stream', 'cover', 'caption'] as const) {
  videosRouter.get(`/:id/${kind}`, asyncHandler((req, res) => {
    const file = mediaFile(req.params.id, kind);
    if (kind === 'caption') {
      streamFile(req, res, file, { download: `${req.params.id}.srt` });
      return;
    }
    streamFile(req, res, file);
  }));
}
