import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import { z } from 'zod';
import { config } from '../config';
import { db, newId } from '../db';
import { asyncHandler, HttpError, mimeFor, streamFile } from '../http';
import {
  currentEmbedSignature,
} from '../services/modelroles';
import { unitIdForKb } from '../services/units';
import {
  enqueueDocument,
  mediaDocPath,
  queryFeatures,
  rawDocPath,
  docPath,
  removeDocContent,
  retrieveChunks,
  saveDocContent,
} from '../services/rag';

import { IMAGE_EXTENSIONS, validateImage, MAX_IMAGE_BYTES } from '../services/images';
import {
  bulkMarkPages,
  docPage,
  docPageSummary,
  ensureSinglePage,
  listDocPages,
  renderPdfPageImage,
  setPageStatus,
  type DocPageRow,
  type PageStatus,
} from '../services/docpages';

export const knowledgeRouter = Router();

const AUDIO_EXTENSIONS = new Set(['.mp3', '.m4a', '.wav', '.ogg', '.aac', '.amr', '.flac', '.opus', '.wma', '.weba']);
const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.m4v', '.webm', '.mkv', '.avi']);
const ANSWER_TYPES = new Set(['答案', '答案与解析', 'answer']);

/** 仅按扩展名/类型识别音视频：这类材料只存放和播放，不做文本解析 */
function mediaKindOf(ext: string, mimetype: string): 'audio' | 'video' | '' {
  if (VIDEO_EXTENSIONS.has(ext) || mimetype.startsWith('video/')) return 'video';
  if (AUDIO_EXTENSIONS.has(ext) || mimetype.startsWith('audio/')) return 'audio';
  return '';
}

function materialTypeOf(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, 20) : '';
}

/** 答案类材料默认不参与讲解引用，家长仍可手动打开 */
function citationDefault(materialType: string): boolean {
  return !ANSWER_TYPES.has(materialType) && materialType !== '音频' && materialType !== '视频';
}

/** 表单里传上来的布尔值：'0'/'false'/'off' 为关，'1'/'true'/'on' 为开，其余返回 undefined */
function flagValue(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const v = value.trim().toLowerCase();
    if (['0', 'false', 'off', 'no'].includes(v)) return false;
    if (['1', 'true', 'on', 'yes'].includes(v)) return true;
  }
  return undefined;
}

/** 抓取网页正文用的黑名单：拒绝内网/环回/链路本地地址，避免 SSRF */
const PRIVATE_HOST_RE =
  /^(localhost|.*\.local|127\.|10\.|192\.168\.|169\.254\.|0\.|::1|f[cd][0-9a-f]{2}:|\[::1\])/i;

function htmlToText(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|iframe|head)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(br|hr)\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|section|article|li|tr|h[1-6]|blockquote|pre|table)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// 上传文件先落盘，解析（含扫描件 OCR）放到后台队列，避免大文件阻塞请求
const uploadDir = path.join(config.dataDir, 'uploads');
fs.mkdirSync(uploadDir, { recursive: true });

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, uploadDir),
    filename: (req, _file, cb) => {
      const id = newId();
      (req as typeof req & { uploadId?: string }).uploadId = id;
      cb(null, `${id}.raw`);
    },
  }),
  limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 1 },
});

const kbSchema = z.object({
  name: z.string().trim().min(1, '请填写知识库名称').max(60),
  description: z.string().max(500).optional().default(''),
});

/**
 * 知识库列表：默认只返回通用库（kind='general'），孩子资料库走 /api/children/:id/library。
 * 老库里已有的知识库都按 general 保留，学习模块看不到它们。
 */
knowledgeRouter.get('/knowledge-bases', (req, res) => {
  const kind = typeof req.query.kind === 'string' && req.query.kind ? req.query.kind : 'general';
  const rows = db
    .prepare(
      `SELECT k.id, k.name, k.description, k.kind, k.child_id, k.subject, k.created_at, k.updated_at,
        (SELECT COUNT(*) FROM documents d WHERE d.kb_id = k.id) AS doc_count,
        (SELECT COUNT(*) FROM chunks c WHERE c.kb_id = k.id) AS chunk_count,
        (SELECT COUNT(*) FROM documents d WHERE d.kb_id = k.id AND d.status IN ('pending','indexing')) AS processing
       FROM knowledge_bases k
       WHERE k.kind = ?
       ORDER BY k.updated_at DESC`,
    )
    .all(kind);
  res.json({ items: rows });
});

knowledgeRouter.post('/knowledge-bases', (req, res) => {
  const body = kbSchema.parse(req.body);
  const id = newId();
  db.prepare('INSERT INTO knowledge_bases (id, name, description) VALUES (?, ?, ?)').run(
    id,
    body.name,
    body.description || '',
  );
  res.status(201).json({ id });
});

knowledgeRouter.patch('/knowledge-bases/:id', (req, res) => {
  const body = kbSchema.partial().parse(req.body);
  const exists = db
    .prepare("SELECT id FROM knowledge_bases WHERE id = ? AND kind = 'general'")
    .get(req.params.id);
  if (!exists) throw new HttpError(404, '知识库不存在');
  db.prepare(
    `UPDATE knowledge_bases SET name = COALESCE(?, name), description = COALESCE(?, description),
     updated_at = datetime('now') WHERE id = ?`,
  ).run(body.name ?? null, body.description ?? null, req.params.id);
  res.json({ ok: true });
});

knowledgeRouter.delete('/knowledge-bases/:id', (req, res) => {
  // 学生资料库只能通过孩子档案删除，避免从通用知识库入口误删
  if (!db.prepare("SELECT id FROM knowledge_bases WHERE id = ? AND kind = 'general'").get(req.params.id)) {
    throw new HttpError(404, '知识库不存在');
  }
  const docs = db.prepare('SELECT id FROM documents WHERE kb_id = ?').all(req.params.id) as {
    id: string;
  }[];
  db.prepare('DELETE FROM knowledge_bases WHERE id = ?').run(req.params.id);
  docs.forEach((d) => removeDocContent(d.id));
  res.json({ ok: true });
});

knowledgeRouter.get('/knowledge-bases/:id/documents', (req, res) => {
  const rows = db
    .prepare(
      `SELECT id, title, source_type, source_name, char_count, chunk_count, status, error,
         material_type, allow_citation, media_kind, note, created_at
       FROM documents WHERE kb_id = ? ORDER BY created_at DESC`,
    )
    .all(req.params.id);
  res.json({ items: rows });
});

knowledgeRouter.post(
  '/knowledge-bases/:id/documents',
  upload.single('file'),
  asyncHandler(async (req, res) => {
    const kb = db
      .prepare('SELECT id, kind, subject FROM knowledge_bases WHERE id = ?')
      .get(req.params.id) as { id: string; kind: string; subject: string } | undefined;
    if (!kb) {
      if (req.file) fs.rmSync(req.file.path, { force: true });
      throw new HttpError(404, '知识库不存在');
    }

    if (req.file) {
      const id = (req as typeof req & { uploadId?: string }).uploadId || newId();

      // multer 按 latin1 解析文件名，中文会变乱码，这里还原成 UTF-8
      let original = Buffer.from(req.file.originalname, 'latin1').toString('utf8');
      const title = path.basename(original, path.extname(original)) || original;
      const ext = path.extname(original).toLowerCase();
      const mediaKind = mediaKindOf(ext, req.file.mimetype);

      // 音频/视频：只存放和播放，不解析、不入检索（家长备注单独存在 note 字段）
      if (mediaKind) {
        if (kb.kind !== 'student') {
          fs.rmSync(req.file.path, { force: true });
          throw new HttpError(400, '音视频只支持放进孩子的学科资料库');
        }
        const materialType = materialTypeOf(req.body.materialType) || (mediaKind === 'audio' ? '音频' : '视频');
        const allowCitation = flagValue(req.body.allowCitation) ?? false;
        const note = typeof req.body.note === 'string' ? req.body.note.trim().slice(0, 300) : '';
        let unitId = '';
        try {
          unitId = unitIdForKb(kb.id, typeof req.body.unitId === 'string' ? req.body.unitId : '');
        } catch (err) {
          fs.rmSync(req.file.path, { force: true });
          throw err;
        }
        fs.renameSync(req.file.path, mediaDocPath(id));
        db.prepare(
          `INSERT INTO documents (id, kb_id, title, source_type, source_name, char_count, status,
             material_type, allow_citation, media_kind, media_path, note, unit_id)
           VALUES (?, ?, ?, 'media', ?, 0, 'ready', ?, ?, ?, ?, ?, ?)`,
        ).run(id, kb.id, title, original, materialType, allowCitation ? 1 : 0, mediaKind, `${id}.media`, note, unitId);
        db.prepare("UPDATE knowledge_bases SET updated_at = datetime('now') WHERE id = ?").run(kb.id);
        res.status(201).json({
          id,
          title,
          status: 'ready',
          mediaKind,
          materialType,
          allowCitation,
          unitId,
        });
        return;
      }

      let isImage = IMAGE_EXTENSIONS.has(ext);
      try {
        if (isImage || req.file.mimetype.startsWith('image/')) {
          if (req.file.size > MAX_IMAGE_BYTES) throw new HttpError(413, '照片最大 12MB，请压缩后上传');
          const format = validateImage(fs.readFileSync(req.file.path));
          isImage = true;
          original = path.basename(original, path.extname(original)) + '.' + format.ext;
        }
        if (['.heic', '.heif'].includes(ext)) throw new HttpError(400, 'HEIC 照片请先转为 JPG/PNG');
      } catch (err) { fs.rmSync(req.file.path, { force: true }); throw err; }
      const materialType = materialTypeOf(req.body.materialType) || (isImage ? '教辅' : '');
      const allowCitation = flagValue(req.body.allowCitation) ?? citationDefault(materialType);
      const note = typeof req.body.note === 'string' ? req.body.note.trim().slice(0, 300) : '';
      let unitId = '';
      try {
        unitId = unitIdForKb(kb.id, typeof req.body.unitId === 'string' ? req.body.unitId : '');
      } catch (err) {
        fs.rmSync(req.file.path, { force: true });
        throw err;
      }
      fs.renameSync(req.file.path, rawDocPath(id));
      db.prepare(
        `INSERT INTO documents (id, kb_id, title, source_type, source_name, char_count, status,
           material_type, allow_citation, note, unit_id, bank_generate)
         VALUES (?, ?, ?, ?, ?, 0, 'pending', ?, ?, ?, ?, 1)`,
      ).run(id, kb.id, title, isImage ? 'image' : 'file', original, materialType, allowCitation ? 1 : 0, note, unitId);
      db.prepare("UPDATE knowledge_bases SET updated_at = datetime('now') WHERE id = ?").run(kb.id);
      enqueueDocument(id);
      res.status(201).json({ id, title, status: 'pending', materialType, allowCitation, unitId });
      return;
    }

    const body = z
      .object({
        title: z.string().trim().min(1, '请填写标题').max(200),
        content: z.string().min(1, '内容不能为空').max(4_000_000),
        sourceName: z.string().max(300).optional(),
        materialType: z.string().trim().max(20).optional(),
        allowCitation: z.boolean().optional(),
        note: z.string().trim().max(300).optional(),
        unitId: z.string().trim().max(64).optional(),
      })
      .parse(req.body);

    if (!body.content.trim()) throw new HttpError(400, '文档内容为空，无法解析出文本');

    const materialType = materialTypeOf(body.materialType);
    const allowCitation = body.allowCitation ?? citationDefault(materialType);
    const id = newId();
    const unitId = unitIdForKb(kb.id, body.unitId || '');
    db.prepare(
      `INSERT INTO documents (id, kb_id, title, source_type, source_name, char_count, status,
         material_type, allow_citation, note, unit_id, bank_generate)
       VALUES (?, ?, ?, 'text', ?, ?, 'pending', ?, ?, ?, ?, 1)`,
    ).run(
      id,
      kb.id,
      body.title,
      body.sourceName || '手动录入',
      body.content.length,
      materialType,
      allowCitation ? 1 : 0,
      body.note || '',
      unitId,
    );
    db.prepare("UPDATE knowledge_bases SET updated_at = datetime('now') WHERE id = ?").run(kb.id);
    saveDocContent(id, body.content);
    enqueueDocument(id);
    res.status(201).json({ id, title: body.title, status: 'pending', materialType, allowCitation, unitId });
  }),
);

knowledgeRouter.delete('/documents/:id', (req, res) => {
  if (!db.prepare('SELECT id FROM documents WHERE id = ?').get(req.params.id)) throw new HttpError(404, '文档不存在');
  db.prepare('DELETE FROM documents WHERE id = ?').run(req.params.id);
  removeDocContent(req.params.id);
  res.json({ ok: true });
});

/** 每份材料的元信息：类型、是否允许 AI 在讲解中引用、家长备注 */
knowledgeRouter.patch('/documents/:id/meta', (req, res) => {
  const doc = db
    .prepare('SELECT id, kb_id FROM documents WHERE id = ?')
    .get(req.params.id) as { id: string; kb_id: string } | undefined;
  if (!doc) throw new HttpError(404, '文档不存在');
  const body = z
    .object({
      title: z.string().trim().min(1).max(200).optional(),
      materialType: z.string().trim().max(20).optional(),
      allowCitation: z.boolean().optional(),
      note: z.string().trim().max(300).optional(),
      unitId: z.string().trim().max(64).optional(),
    })
    .parse(req.body);
  const unitId = body.unitId === undefined ? null : unitIdForKb(doc.kb_id, body.unitId);
  db.prepare(
    `UPDATE documents SET title = COALESCE(?, title), material_type = COALESCE(?, material_type),
       allow_citation = COALESCE(?, allow_citation), note = COALESCE(?, note), unit_id = COALESCE(?, unit_id) WHERE id = ?`,
  ).run(
    body.title ?? null,
    body.materialType === undefined ? null : materialTypeOf(body.materialType),
    body.allowCitation === undefined ? null : body.allowCitation ? 1 : 0,
    body.note ?? null,
    unitId,
    req.params.id,
  );
  const row = db
    .prepare(
      `SELECT id, title, material_type, allow_citation, media_kind, note, unit_id FROM documents WHERE id = ?`,
    )
    .get(req.params.id) as {
      id: string;
      title: string;
      material_type: string;
      allow_citation: number;
      media_kind: string;
      note: string;
      unit_id: string;
    };
  res.json({
    id: row.id,
    title: row.title,
    materialType: row.material_type,
    allowCitation: Boolean(row.allow_citation),
    mediaKind: row.media_kind,
    note: row.note,
    unitId: row.unit_id,
  });
});

/** 音视频原文件：支持 Range，浏览器/手机播放器可直接拖动进度 */
knowledgeRouter.get('/documents/:id/file', (req, res) => {
  const doc = db
    .prepare('SELECT id, title, media_kind, source_name FROM documents WHERE id = ?')
    .get(req.params.id) as
    | { id: string; title: string; media_kind: string; source_name: string }
    | undefined;
  if (!doc) throw new HttpError(404, '文档不存在');
  if (!doc.media_kind) throw new HttpError(400, '该材料不是音视频');
  const file = mediaDocPath(doc.id);
  if (!fs.existsSync(file)) throw new HttpError(404, '音视频文件不存在');
  streamFile(req, res, file, { mime: mimeFor(doc.source_name || file) });
});

/** 导入网页：抓取 URL、抽取正文文本，入同一个解析/向量化管线 */
knowledgeRouter.post(
  '/knowledge-bases/:id/url',
  asyncHandler(async (req, res) => {
    const kb = db
      .prepare('SELECT id FROM knowledge_bases WHERE id = ?')
      .get(req.params.id) as { id: string } | undefined;
    if (!kb) throw new HttpError(404, '知识库不存在');

    const body = z
      .object({ url: z.string().trim().min(1, '请填写网页地址').max(2000) })
      .parse(req.body);
    let target: URL;
    try {
      target = new URL(body.url);
    } catch {
      throw new HttpError(400, '网页地址格式不正确');
    }
    if (target.protocol !== 'http:' && target.protocol !== 'https:') {
      throw new HttpError(400, '仅支持 http/https 链接');
    }
    if (PRIVATE_HOST_RE.test(target.hostname)) {
      throw new HttpError(400, '不允许抓取内网地址');
    }

    let page: Response;
    try {
      page = await fetch(target, {
        redirect: 'follow',
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; aihub-kb/1.0)' },
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new HttpError(502, '网页抓取失败：连接超时或无法访问');
    }
    if (!page.ok) throw new HttpError(502, `网页抓取失败（HTTP ${page.status}）`);
    const contentType = page.headers.get('content-type') || '';
    if (!/text\/html|text\/plain|application\/xhtml/.test(contentType)) {
      throw new HttpError(400, `不支持的内容类型：${contentType || '未知'}，仅支持网页或纯文本`);
    }
    const raw = (await page.text()).slice(0, 3_000_000);
    const text =
      contentType.includes('html') || /^\s*<(!doctype|html)/i.test(raw)
        ? htmlToText(raw)
        : raw.trim();
    if (text.length < 50) throw new HttpError(400, '网页正文太短，没有可入库的内容');

    const pageTitle =
      raw.match(/<title[^>]*>([\s\S]{1,200}?)<\/title>/i)?.[1]?.trim() ||
      target.hostname + target.pathname;
    const title = (pageTitle || '网页').replace(/\s+/g, ' ').slice(0, 180);
    const sourceName = `${target.protocol}//${target.host}${target.pathname}`.slice(0, 280);

    const id = newId();
    db.prepare(
      `INSERT INTO documents (id, kb_id, title, source_type, source_name, char_count, status, bank_generate)
       VALUES (?, ?, ?, 'text', ?, ?, 'pending', 1)`,
    ).run(id, kb.id, title, sourceName, text.length);
    db.prepare("UPDATE knowledge_bases SET updated_at = datetime('now') WHERE id = ?").run(kb.id);
    saveDocContent(id, text);
    enqueueDocument(id);
    res.status(201).json({ id, title, chars: text.length, status: 'pending' });
  }),
);

/** Embedding 配置签名核对：模型/端点变更后旧向量不可比，返回过期文档数 */
knowledgeRouter.get('/knowledge-bases/:id/embed-status', (req, res) => {
  const kb = db
    .prepare('SELECT id FROM knowledge_bases WHERE id = ?')
    .get(req.params.id) as { id: string } | undefined;
  if (!kb) throw new HttpError(404, '知识库不存在');
  const signature = currentEmbedSignature();
  const rows = db
    .prepare(
      `SELECT d.id, d.embed_sig,
        (SELECT COUNT(*) FROM chunks c WHERE c.doc_id = d.id AND c.embedding IS NOT NULL) AS embedded
       FROM documents d WHERE d.kb_id = ? AND d.status = 'ready'`,
    )
    .all(kb.id) as { id: string; embed_sig: string; embedded: number }[];
  const vectorized = rows.filter((row) => row.embedded > 0);
  const stale = signature ? vectorized.filter((row) => row.embed_sig !== signature).length : 0;
  res.json({ signature, vectorized: vectorized.length, stale });
});

knowledgeRouter.post('/documents/:id/reindex', (req, res) => {
  const doc = db.prepare('SELECT id FROM documents WHERE id = ?').get(req.params.id);
  if (!doc) throw new HttpError(404, '文档不存在');
  db.prepare("UPDATE documents SET status='pending', error='' WHERE id=?").run(req.params.id);
  enqueueDocument(req.params.id);
  res.json({ ok: true });
});

/** 整库重建索引：配置 Embedding 后用它给已有文档补向量 */
knowledgeRouter.post('/knowledge-bases/:id/reindex', (req, res) => {
  const kb = db
    .prepare('SELECT id FROM knowledge_bases WHERE id = ?')
    .get(req.params.id) as { id: string } | undefined;
  if (!kb) throw new HttpError(404, '知识库不存在');
  const docs = db.prepare('SELECT id FROM documents WHERE kb_id = ?').all(kb.id) as {
    id: string;
  }[];
  if (!docs.length) throw new HttpError(400, '该知识库还没有文档');
  docs.forEach(({ id }) => {
    db.prepare("UPDATE documents SET status='pending', error='' WHERE id=?").run(id);
    enqueueDocument(id);
  });
  res.json({ ok: true, count: docs.length });
});

knowledgeRouter.get('/documents/:id/chunks', (req, res) => {
  const doc = db
    .prepare(
      `SELECT id, title, char_count, chunk_count, status, error
       FROM documents WHERE id = ?`,
    )
    .get(req.params.id);
  if (!doc) throw new HttpError(404, '文档不存在');
  const items = db
    .prepare(
      `SELECT idx, length(content) AS chars, content FROM chunks
       WHERE doc_id = ? ORDER BY idx LIMIT 500`,
    )
    .all(req.params.id);
  res.json({ document: doc, items });
});

knowledgeRouter.post(
  '/knowledge/search',
  asyncHandler(async (req, res) => {
    const body = z
      .object({
        kbIds: z.array(z.string()).min(1, '请选择知识库'),
        query: z.string().trim().min(1, '请输入检索内容'),
        topK: z.number().min(1).max(20).optional(),
      })
      .parse(req.body);
    const started = Date.now();
    const results = await retrieveChunks(body.kbIds, body.query, { topK: body.topK });
    res.json({
      elapsedMs: Date.now() - started,
      terms: queryFeatures(body.query)
        .filter((t) => t.length >= 2)
        .slice(0, 16),
      items: results.map((c) => ({
        kbName: c.kbName,
        docTitle: c.docTitle,
        chunkIdx: c.idx,
        score: Number(c.score.toFixed(3)),
        content: c.content,
      })),
    });
  }),
);

knowledgeRouter.get('/documents/:id/content', (req, res) => {
  const doc = db.prepare('SELECT id,title,source_type,status,error FROM documents WHERE id = ?').get(req.params.id);
  if (!doc) throw new HttpError(404, '文档不存在');
  const file = docPath(req.params.id);
  res.json({ document: doc, content: fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '' });
});
knowledgeRouter.patch('/documents/:id/content', (req, res) => {
  const doc = db.prepare('SELECT id,status,source_type FROM documents WHERE id = ?').get(req.params.id) as { id: string; status: string; source_type: string } | undefined;
  if (!doc) throw new HttpError(404, '文档不存在');
  if (doc.status === 'pending' || doc.status === 'indexing') throw new HttpError(409, '正在识别或索引，请稍后再编辑');
  const body = z.object({ content: z.string().trim().min(1, '识别结果不能为空').max(4_000_000) }).parse(req.body);
  saveDocContent(doc.id, body.content);
  db.prepare("UPDATE documents SET source_type=?, char_count=?, status='pending', error='' WHERE id=?").run(doc.source_type.startsWith('image') ? 'image-reviewed' : 'text', body.content.length, doc.id);
  // Text documents should use reviewed text on reindex too.
  if (!doc.source_type.startsWith('image')) fs.rmSync(rawDocPath(doc.id), { force: true });
  enqueueDocument(doc.id);
  res.json({ ok: true });
});

/* ---------------------------- 源资料逐页预览与打标 ---------------------------- */

interface PageDocRow {
  id: string;
  title: string;
  source_type: string;
  source_name: string;
  status: string;
  error: string;
  media_kind: string;
  kb_id: string;
}

function pageDocOr404(id: string): PageDocRow {
  const doc = db
    .prepare(
      'SELECT id, title, source_type, source_name, status, error, media_kind, kb_id FROM documents WHERE id = ?',
    )
    .get(id) as PageDocRow | undefined;
  if (!doc) throw new HttpError(404, '文档不存在');
  if (doc.media_kind) throw new HttpError(400, '音视频只存放和播放，没有可逐页预览的正文');
  return doc;
}

function isPdfDoc(doc: PageDocRow): boolean {
  return path.extname(doc.source_name || doc.title).toLowerCase() === '.pdf';
}

function isImageDoc(doc: PageDocRow): boolean {
  return doc.source_type.startsWith('image') || IMAGE_EXTENSIONS.has(path.extname(doc.source_name || '').toLowerCase());
}

/** 页图能不能出：图片本身就是原图；PDF 需要原文件还在（学生库 PDF 解析后会保留） */
function pageImageReady(doc: PageDocRow): boolean {
  return (isPdfDoc(doc) || isImageDoc(doc)) && fs.existsSync(rawDocPath(doc.id));
}

function pageView(row: DocPageRow, hasImage: boolean) {
  return {
    pageNo: row.page_no,
    status: row.status as PageStatus,
    quality: row.quality === 'low' ? 'low' : 'ok',
    chars: row.chars,
    textPreview: row.text.replace(/\s+/g, ' ').trim().slice(0, 160),
    hasImage,
  };
}

/**
 * 逐页预览：每页的正文摘要、OCR 质量、家长标的进度，以及页图是否可看。
 * 老材料（本功能上线前解析完、原文件已删）没有分页时，用整篇正文建 1 页并说明。
 */
knowledgeRouter.get('/documents/:id/pages', (req, res) => {
  const doc = pageDocOr404(req.params.id);
  let rows = listDocPages(doc.id);
  let derived = false;
  if (!rows.length && doc.status === 'ready') {
    const file = docPath(doc.id);
    const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    derived = ensureSinglePage(doc.id, text);
    rows = listDocPages(doc.id);
  }
  const hasImage = pageImageReady(doc);
  const summary = docPageSummary(doc.id);
  const notes: string[] = [];
  if (doc.status === 'pending' || doc.status === 'indexing') {
    notes.push('材料还在解析，解析完就能逐页标「学到哪儿」');
  } else if (doc.status === 'failed') {
    notes.push(doc.error || '材料解析失败，暂时没有可预览的正文');
  } else if (derived && isPdfDoc(doc) && !hasImage) {
    notes.push('这份教材上传得早，没有保存分页信息；重新上传一次就能逐页打标（现在整份算 1 页）');
  } else if (isPdfDoc(doc) && !hasImage) {
    notes.push('原文件已不在服务器上，页图看不了；正文摘要仍可用来标进度');
  }
  res.json({
    document: {
      id: doc.id,
      title: doc.title,
      sourceType: doc.source_type,
      sourceName: doc.source_name,
      status: doc.status,
      error: doc.error,
      pageCount: rows.length,
    },
    pages: rows.map((row) => pageView(row, hasImage)),
    summary,
    imageReady: hasImage,
    note: notes.join('；'),
  });
});

/** 单页打标：todo / now（学习中）/ done（已学完）；多页可以同时 now，再点一次取消回 todo */
knowledgeRouter.patch('/documents/:id/pages/:no', (req, res) => {
  const doc = pageDocOr404(req.params.id);
  const pageNo = Math.round(Number(req.params.no));
  if (!Number.isFinite(pageNo) || pageNo < 1 || pageNo > 400) throw new HttpError(400, '页码不对');
  const body = z.object({ status: z.enum(['todo', 'now', 'done']) }).parse(req.body || {});
  const existing = docPage(doc.id, pageNo);
  if (!existing) throw new HttpError(404, '没有这一页，先刷新预览');
  const row = setPageStatus(doc.id, pageNo, body.status);
  res.json({
    page: row ? pageView(row, pageImageReady(doc)) : null,
    summary: docPageSummary(doc.id),
  });
});

/**
 * 批量补标：把「第 N 页及以前」还没标的页补成已学完（或学习中）。
 * 只动 todo，家长已经标过的 now/done 一概不覆盖。
 */
knowledgeRouter.patch('/documents/:id/pages', (req, res) => {
  const doc = pageDocOr404(req.params.id);
  const body = z
    .object({
      upTo: z.number().int().min(1).max(400),
      status: z.enum(['todo', 'now', 'done']),
    })
    .parse(req.body || {});
  const total = listDocPages(doc.id).length;
  if (!total) throw new HttpError(400, '这份材料还没有分页');
  const upTo = Math.min(body.upTo, total);
  const changed = bulkMarkPages(doc.id, upTo, body.status);
  res.json({ changed, upTo, summary: docPageSummary(doc.id) });
});

/** 页图：图片材料直接回原图，PDF 按需转图并缓存；正文预览不依赖它 */
knowledgeRouter.get(
  '/documents/:id/pages/:no/image',
  asyncHandler(async (req, res) => {
    const doc = pageDocOr404(req.params.id);
    const pageNo = Math.round(Number(req.params.no));
    if (!Number.isFinite(pageNo) || pageNo < 1 || pageNo > 400) throw new HttpError(400, '页码不对');
    if (!docPage(doc.id, pageNo)) throw new HttpError(404, '没有这一页');
    if (isImageDoc(doc)) {
      const raw = rawDocPath(doc.id);
      if (!fs.existsSync(raw)) throw new HttpError(404, '原图已不在服务器上');
      const mime = mimeFor(doc.source_name || doc.title);
      streamFile(req, res, raw, { mime: mime.startsWith('image/') ? mime : 'image/jpeg' });
      return;
    }
    if (isPdfDoc(doc)) {
      const file = await renderPdfPageImage(doc.id, pageNo);
      streamFile(req, res, file, { mime: 'image/jpeg' });
      return;
    }
    throw new HttpError(404, '这份材料没有页图，看正文摘要即可');
  }),
);
