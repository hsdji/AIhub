import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import helmet from 'helmet';
import compression from 'compression';
import { config, isProd } from './config';
import { asyncHandler, errorHandler } from './http';
import { requireAdmin, requireAuth } from './auth';
import { authRouter } from './routes/auth';
import { settingsRouter } from './routes/settings';
import { knowledgeRouter } from './routes/knowledge';
import { childrenRouter } from './routes/children';
import { kidStudyRouter } from './routes/kidstudy';
import { chatRouter } from './routes/chat';
import { statsRouter } from './routes/stats';
import { resumeRouter } from './routes/resume';
import { jobsRouter } from './routes/jobs';
import { skillsRouter } from './routes/skills';
import { exportsRouter } from './routes/exports';
import { ocrRouter } from './routes/ocr';
import { mistakesRouter } from './routes/mistakes';
import { practiceRouter } from './routes/practice';
import { notesRouter } from './routes/notes';
import { extensionsRouter } from './routes/extensions';
import { videosRouter } from './routes/videos';
import { learningRouter } from './routes/learning';
import { resumePendingDocuments } from './services/rag';
import { resumePendingVideos, videoCapabilities } from './services/video';
import { startQuestionBankSchedule } from './services/questionBank';
import { rootDb, runInWorkspace, workspaceForUser } from './db';

const app = express();

app.set('trust proxy', 'loopback');
app.disable('x-powered-by');
app.use(
  helmet({
    // 纯 HTTP 部署时关闭 HSTS 与资源强制升级，否则浏览器会把 /assets 请求升级到 https 而白屏
    hsts: config.cookieSecure,
    contentSecurityPolicy: isProd
      ? {
          useDefaults: true,
          directives: config.cookieSecure
            ? {}
            : { 'upgrade-insecure-requests': null },
        }
      : false,
    crossOriginEmbedderPolicy: false,
  }),
);
app.use(compression());
app.use(express.json({ limit: '4mb' }));
app.use(express.urlencoded({ extended: true, limit: '4mb' }));

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, uptime: process.uptime(), version: '1.0.0' });
});

app.use('/api', (_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
app.use('/api/auth', authRouter);

app.use('/api', requireAuth);
app.use('/api', ocrRouter);
app.get('/api/capabilities', asyncHandler(async (_req, res) => {
  const video = await videoCapabilities();
  res.json({
    platforms: ['web', 'android', 'ios'],
    auth: ['cookie', 'bearer', 'query-token-media'],
    maxDocumentMB: config.maxUploadMb,
    ocr: { formats: ['jpeg','png','webp','gif','bmp','tiff'], maxImageMB: 12, languages: process.env.OCR_LANGUAGES || 'chi_sim+eng' },
    knowledgeImages: true,
    modules: ['chat', 'knowledge', 'skills', 'resume', 'mistakes', 'practice', 'notes', 'extensions', 'videos'],
    video,
  });
}));
app.use('/api/settings', settingsRouter);
app.use('/api', knowledgeRouter);
app.use('/api/children', kidStudyRouter);
app.use('/api/children', childrenRouter);
app.use('/api', chatRouter);
app.use('/api/stats', statsRouter);
app.use('/api/resumes', resumeRouter);
app.use('/api', jobsRouter);
app.use('/api/mistakes', mistakesRouter);
app.use('/api/practice', practiceRouter);
app.use('/api/notes', notesRouter);
app.use('/api/extensions', extensionsRouter);
app.use('/api/videos', videosRouter);
app.use('/api/learning', learningRouter);
app.use('/api/skills', requireAdmin, skillsRouter);
app.use('/api/exports', exportsRouter);

app.use('/api', (_req, res) => {
  res.status(404).json({ error: '接口不存在' });
});

if (fs.existsSync(config.webDist)) {
  app.use(
    express.static(config.webDist, {
      index: 'index.html',
      maxAge: '7d',
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
      },
    }),
  );
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api')) return next();
    res.sendFile(path.join(config.webDist, 'index.html'));
  });
} else {
  app.get('/', (_req, res) => {
    res
      .status(200)
      .send('AI Hub API 已启动。前端尚未构建，请运行 web 的 npm run build。');
  });
}

app.use(errorHandler);

resumePendingDocuments();
resumePendingVideos();
startQuestionBankSchedule();
const memberWorkspaces = rootDb.prepare('SELECT id FROM users WHERE is_admin = 0').all() as { id: string }[];
for (const user of memberWorkspaces) {
  runInWorkspace(workspaceForUser({ ...user, isAdmin: false }), resumePendingDocuments);
  runInWorkspace(workspaceForUser({ ...user, isAdmin: false }), resumePendingVideos);
}

const server = app.listen(config.port, () => {
  console.log(`[aihub] listening on http://localhost:${config.port}`);
  console.log(`[aihub] data dir: ${config.dataDir}`);
});

function shutdown(signal: string): void {
  console.log(`[aihub] ${signal} received, shutting down...`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
