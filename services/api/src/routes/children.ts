import { findChatImage } from '../services/chatImages';
import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { db } from '../db';
import { asyncHandler, HttpError, rateLimit } from '../http';
import {
  buildContext,
  enqueueDocument,
  removeDocContent,
  retrieveChunks,
  type RetrievedChunk,
} from '../services/rag';
import { getLlmSettings, logUsage, streamChat } from '../services/llm';
import { detectAnim } from '../services/anim';
import { solvePhotoQuestion } from '../services/photoTutor';
import { enqueuePhotoQuestionBank } from '../services/questionBank';
import { roleCapabilities, roleTarget } from '../services/modelroles';
import { createSubject, listSubjects, requireSubject, seedDefaultSubjects, subjectNames, SUBJECT_NAME_MAX } from '../services/subjects';
import {
  appendTutorMessage,
  buildTutorPrompt,
  createTutorSession,
  deleteTutorMessage,
  deleteTutorSession,
  listTutorSessions,
  photoFinalAnswer,
  tutorHistory,
  tutorMessages,
  tutorSessionById,
  updateTutorMessage,
  type TutorSessionRow,
} from '../services/tutor';
import {
  childById,
  childSummaries,
  citationDocIds,
  createChild,
  deleteChildData,
  embedStatusForKbs,
  ensureStudentKb,
  studentKbs,
  updateChild,
  type ChildRow,
} from '../services/children';

export const childrenRouter = Router();

function parseSources(raw: string): unknown[] {
  try {
    const value = JSON.parse(raw);
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function parseAnim(raw: string): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

const childSchema = z.object({
  name: z.string().trim().min(1, '请填写名字').max(20),
  grade: z.string().trim().max(20).optional(),
  avatar: z.string().trim().max(8).optional(),
  color: z.string().trim().max(20).optional(),
});

const pinSchema = z.object({
  pin: z.string().trim().max(8),
});

childrenRouter.get('/', (_req, res) => {
  res.json({ items: childSummaries() });
});

childrenRouter.post('/', (req, res) => {
  const body = childSchema.parse(req.body);
  const id = createChild(body);
  // 新建档案给语文/数学/英语三科做起点，家长可改名可删除（学科清单才是唯一真源）
  seedDefaultSubjects({ id, name: body.name });
  res.status(201).json({ id });
});

childrenRouter.patch('/:id', (req, res) => {
  const child = childById(req.params.id);
  if (!child) throw new HttpError(404, '孩子档案不存在');
  const body = childSchema.partial().extend({ sort: z.number().int().min(0).max(9999).optional() }).parse(req.body);
  updateChild(child.id, body);
  res.json({ ok: true });
});

childrenRouter.delete('/:id', (req, res) => {
  const child = childById(req.params.id);
  if (!child) throw new HttpError(404, '孩子档案不存在');
  deleteChildData(child.id, removeDocContent);
  res.json({ ok: true });
});

/** 家长 PIN：空字符串 = 关闭；否则必须是 4 位数字 */
childrenRouter.put('/:id/pin', (req, res) => {
  const child = childById(req.params.id);
  if (!child) throw new HttpError(404, '孩子档案不存在');
  const { pin } = pinSchema.parse(req.body);
  if (pin && !/^\d{4}$/.test(pin)) throw new HttpError(400, 'PIN 需要 4 位数字');
  const hash = pin ? bcrypt.hashSync(pin, 10) : '';
  db.prepare("UPDATE children SET pin_hash = ?, updated_at = datetime('now') WHERE id = ?").run(hash, child.id);
  res.json({ ok: true, enabled: Boolean(pin) });
});

childrenRouter.post(
  '/:id/verify-pin',
  rateLimit({ windowMs: 60_000, max: 20 }),
  (req, res) => {
    const child = childById(req.params.id);
    if (!child) throw new HttpError(404, '孩子档案不存在');
    if (!child.pin_hash) {
      res.json({ ok: true, required: false });
      return;
    }
    const { pin } = pinSchema.parse(req.body);
    res.json({ ok: Boolean(pin) && bcrypt.compareSync(pin, child.pin_hash), required: true });
  },
);

/**
 * 孩子档案详情页的资料库：学科清单是主键（家长新建/改名/删除都反映在这里），
 * 材料带引用开关、状态与所挂单元，家长一眼看得出「哪一科有货、学到哪儿了」。
 */
childrenRouter.get('/:id/library', (req, res) => {
  const child = childById(req.params.id);
  if (!child) throw new HttpError(404, '孩子档案不存在');

  const kbs = studentKbs(child.id);
  const kbIds = kbs.map((kb) => kb.id);
  const views = listSubjects(child.id);
  const doneUnits = new Map<string, number>(
    (
      db
        .prepare(
          "SELECT subject, COUNT(*) AS n FROM units WHERE child_id = ? AND state = 'ok' GROUP BY subject",
        )
        .all(child.id) as { subject: string; n: number }[]
    ).map((row) => [row.subject, row.n]),
  );
  const listed = new Set(views.map((item) => item.name));

  const subjects = views.map((item) => ({
    subject: item.name,
    kbId: item.kbId,
    sort: item.sort,
    count: item.materialCount,
    readyCount: item.readyCount,
    citableCount: item.citableCount,
    unitCount: item.unitCount,
    unitsDone: doneUnits.get(item.name) || 0,
    currentUnit: item.currentUnit,
    unresolvedMistakes: item.unresolvedMistakes,
    practiceCount: item.practiceCount,
    embed: item.kbId ? embedStatusForKbs([item.kbId]) : embedStatusForKbs([]),
  }));
  // 兜底：历史数据里若有「有资料库但没进清单」的学科，也列出来，否则家长看不见也删不掉
  kbs
    .filter((kb) => !listed.has(kb.subject))
    .forEach((kb) => {
      const stats = db
        .prepare(
          `SELECT COUNT(*) AS total, SUM(CASE WHEN status = 'ready' THEN 1 ELSE 0 END) AS ready
             FROM documents WHERE kb_id = ? AND source_type<>'photo-question'`,
        )
        .get(kb.id) as { total: number; ready: number | null };
      // 这科没进清单，但单元、错题、练习可能早就有了，全 0 会让家长以为「白学了」
      const extra = {
        units: (db.prepare('SELECT COUNT(*) AS n FROM units WHERE child_id = ? AND subject = ?').get(child.id, kb.subject) as { n: number }).n,
        unit: (db.prepare(
          `SELECT name FROM units WHERE child_id = ? AND subject = ?
           ORDER BY CASE state WHEN 'now' THEN 0 WHEN 'weak' THEN 1 ELSE 2 END, order_idx DESC LIMIT 1`,
        ).get(child.id, kb.subject) as { name?: string } | undefined)?.name || '',
        done: (db.prepare("SELECT COUNT(*) AS n FROM units WHERE child_id = ? AND subject = ? AND state = 'ok'").get(child.id, kb.subject) as { n: number }).n,
        mistakes: (db.prepare('SELECT COUNT(*) AS n FROM kid_mistakes WHERE child_id = ? AND subject = ? AND resolved = 0').get(child.id, kb.subject) as { n: number }).n,
        practices: (db.prepare('SELECT COUNT(*) AS n FROM kid_practices WHERE child_id = ? AND subject = ?').get(child.id, kb.subject) as { n: number }).n,
      };
      subjects.push({
        subject: kb.subject,
        kbId: kb.id,
        sort: 999,
        count: stats.total || 0,
        readyCount: stats.ready || 0,
        citableCount: 0,
        unitCount: extra.units,
        unitsDone: extra.done,
        currentUnit: extra.unit,
        unresolvedMistakes: extra.mistakes,
        practiceCount: extra.practices,
        embed: embedStatusForKbs([kb.id]),
      });
    });

  const ph = kbIds.map(() => '?').join(',');
  const materials = kbIds.length
    ? (db
        .prepare(
          `SELECT d.id, d.kb_id, k.subject, d.title, d.source_type, d.source_name, d.char_count,
             d.chunk_count, d.status, d.error, d.material_type, d.allow_citation, d.media_kind, d.note,
             d.unit_id, COALESCE(u.name, '') AS unit_name, d.created_at
           FROM documents d
           JOIN knowledge_bases k ON k.id = d.kb_id
           LEFT JOIN units u ON u.id = d.unit_id
           WHERE d.kb_id IN (${ph}) AND d.source_type <> 'photo-question'
           ORDER BY k.subject ASC, d.created_at DESC`,
        )
        .all(...kbIds) as Record<string, unknown>[])
    : [];

  res.json({
    child: {
      id: child.id,
      name: child.name,
      grade: child.grade,
      avatar: child.avatar,
      color: child.color,
      hasPin: Boolean(child.pin_hash),
    },
    subjects,
    embed: embedStatusForKbs(kbIds),
    capabilities: roleCapabilities(),
    materials: materials.map((row) => ({
      id: row.id,
      kbId: row.kb_id,
      subject: row.subject,
      title: row.title,
      sourceType: row.source_type,
      sourceName: row.source_name,
      charCount: row.char_count,
      chunkCount: row.chunk_count,
      status: row.status,
      error: row.error,
      materialType: row.material_type,
      allowCitation: Boolean(row.allow_citation),
      mediaKind: row.media_kind,
      note: row.note,
      unitId: row.unit_id,
      unitName: row.unit_name,
      createdAt: row.created_at,
    })),
  });
});

/** 取（或建）某个学科的学生资料库，上传前先拿 kbId；学科必须已在清单里（B4） */
childrenRouter.post('/:id/library/kb', (req, res) => {
  const child = childById(req.params.id);
  if (!child) throw new HttpError(404, '孩子档案不存在');
  const body = z
    .object({ subject: z.string().trim().min(1, '请选择学科').max(SUBJECT_NAME_MAX) })
    .parse(req.body);
  requireSubject(child.id, body.subject);
  const existing = studentKbs(child.id, body.subject)[0];
  const kbId = ensureStudentKb(child, body.subject);
  res.status(existing ? 200 : 201).json({ id: kbId, created: !existing });
});

/**
 * 喂给向量库：只取孩子自己的学生库，按学科可选。
 * 允许引用的材料才会进入讲解上下文，答案类/音视频默认被排除。
 */
childrenRouter.post(
  '/:id/retrieve',
  asyncHandler(async (req, res) => {
    const child = childById(req.params.id);
    if (!child) throw new HttpError(404, '孩子档案不存在');
    const body = z
      .object({
        query: z.string().trim().min(1, '请输入要检索的内容').max(2000),
        subject: z.string().trim().max(20).optional(),
        topK: z.number().int().min(1).max(20).optional(),
        mode: z.enum(['hybrid', 'vector', 'keyword']).optional(),
        onlyCitation: z.boolean().optional().default(true),
      })
      .parse(req.body);

    const kbs = studentKbs(child.id, body.subject);
    const kbIds = kbs.map((kb) => kb.id);
    const docIds = body.onlyCitation ? citationDocIds(child.id, body.subject) : undefined;
    const chunks =
      kbIds.length && (!docIds || docIds.length)
        ? await retrieveChunks(kbIds, body.query, {
            topK: body.topK,
            mode: body.mode,
            docIds,
          })
        : [];
    res.json({
      items: chunks.map((chunk) => ({
        docId: chunk.docId,
        docTitle: chunk.docTitle,
        kbId: chunk.kbId,
        kbName: chunk.kbName,
        idx: chunk.idx,
        content: chunk.content,
        score: chunk.score,
      })),
      scope: {
        subjects: kbs.map((kb) => kb.subject),
        kbIds,
        docCount: docIds ? docIds.length : null,
        onlyCitation: body.onlyCitation,
      },
      embed: embedStatusForKbs(kbIds),
    });
  }),
);

/** 重建孩子资料库的向量：重新分块并生成 embedding，音视频跳过 */
childrenRouter.post('/:id/library/reindex', (req, res) => {
  const child = childById(req.params.id);
  if (!child) throw new HttpError(404, '孩子档案不存在');
  const body = z.object({ subject: z.string().trim().max(20).optional() }).parse(req.body || {});
  const kbs = studentKbs(child.id, body.subject);
  if (!kbs.length) throw new HttpError(400, '这个范围还没有资料库');
  const ph = kbs.map(() => '?').join(',');
  const docs = db
    .prepare(`SELECT id FROM documents WHERE kb_id IN (${ph}) AND media_kind = '' AND source_type <> 'photo-question'`)
    .all(...kbs.map((kb) => kb.id)) as { id: string }[];
  if (!docs.length) throw new HttpError(400, '这个范围还没有可向量化的材料');
  const mark = db.prepare("UPDATE documents SET status='pending', error='' WHERE id=?");
  docs.forEach((doc) => {
    mark.run(doc.id);
    enqueueDocument(doc.id);
  });
  res.json({
    ok: true,
    count: docs.length,
    subjects: kbs.map((kb) => kb.subject),
    embed: embedStatusForKbs(kbs.map((kb) => kb.id)),
  });
});

/** 讲题历史：一次讲题一个会话 */
childrenRouter.get('/:id/sessions', (req, res) => {
  const child = childById(req.params.id);
  if (!child) throw new HttpError(404, '孩子档案不存在');
  res.json({ items: listTutorSessions(child.id, 20, req.query.photos === '1') });
});

childrenRouter.get('/:id/sessions/:sessionId', (req, res) => {
  const child = childById(req.params.id);
  if (!child) throw new HttpError(404, '孩子档案不存在');
  const session = tutorSessionById(child.id, req.params.sessionId);
  if (!session) throw new HttpError(404, '讲题记录不存在');
  const messages = tutorMessages(session.id);
  res.json({
    session: {
      id: session.id,
      subject: session.subject,
      photoClassification: photoClassification(session, messages.some((item) => item.role === 'user' && item.image_id && item.ocr_text)),
      title: session.title,
      createdAt: session.created_at,
    },
    messages: messages.map((row) => ({
      id: row.id,
      role: row.role,
      content: row.content,
      ocrText: row.ocr_text,
      sources: parseSources(row.sources),
      imageId: row.image_id,
      anim: parseAnim(row.anim),
      createdAt: row.created_at,
    })),
  });
});

function photoClassification(session: TutorSessionRow, hasTranscript: boolean) {
  return {
    detectedSubject: session.photo_suggested_subject,
    bankSubject: session.photo_bank_subject,
    hasTranscript,
  };
}

function queueSessionPhoto(child: ChildRow, sessionId: string, subject: string, imageId: string, text: string) {
  const changed = db.prepare("UPDATE tutor_sessions SET subject=?, photo_bank_subject=? WHERE id=? AND child_id=? AND photo_bank_subject=''")
    .run(subject, subject, sessionId, child.id).changes;
  if (changed) enqueuePhotoQuestionBank(child, subject, imageId, text);
  return tutorSessionById(child.id, sessionId)!;
}

childrenRouter.post('/:id/sessions/:sessionId/photo-bank', (req, res) => {
  const child = childById(req.params.id);
  if (!child) throw new HttpError(404, '孩子档案不存在');
  const body = z.object({
    subject: z.string().trim().min(1).max(SUBJECT_NAME_MAX),
    create: z.boolean().optional(),
    text: z.string().trim().max(4000).optional(),
  }).parse(req.body);
  const result = db.transaction(() => {
    const session = tutorSessionById(child.id, req.params.sessionId);
    if (!session) throw new HttpError(404, '讲题记录不存在');
    const photo = tutorMessages(session.id).reverse().find((item) => item.role === 'user' && item.image_id);
    if (!photo || !findChatImage(photo.image_id)) throw new HttpError(400, '原题照片不存在');
    if (session.photo_bank_subject) {
      if (session.photo_bank_subject !== body.subject) throw new HttpError(409, '这道题已经加入其他学科题库');
      return photoClassification(session, Boolean(photo.ocr_text));
    }
    const text = body.text || photo.ocr_text.trim();
    if (!text) throw new HttpError(400, '请补充原题文字后再加入题库');
    const subject = body.create && !subjectNames(child.id).includes(body.subject)
      ? createSubject(child.id, body.subject, child).name : requireSubject(child.id, body.subject).name;
    return photoClassification(queueSessionPhoto(child, session.id, subject, photo.image_id, text), true);
  })();
  res.status(202).json(result);
});

childrenRouter.delete('/:id/sessions/:sessionId', (req, res) => {
  const child = childById(req.params.id);
  if (!child) throw new HttpError(404, '孩子档案不存在');
  if (!deleteTutorSession(child.id, req.params.sessionId)) throw new HttpError(404, '讲题记录不存在');
  res.json({ ok: true });
});

/**
 * 作业讲题（流式）：检索家长允许引用的资料，按儿童引导式提示词讲解。
 * 先引导孩子想，再由分步讲解收尾；不引用的答案类材料不会进入上下文。
 */
childrenRouter.post(
  '/:id/ask',
  asyncHandler(async (req, res) => {
    const child = childById(req.params.id);
    if (!child) throw new HttpError(404, '孩子档案不存在');
    const body = z
      .object({
        sessionId: z.string().trim().max(64).optional(),
        subject: z.string().trim().max(20).optional(),
        question: z.string().trim().max(2000).optional(),
        ocrText: z.string().max(4000).optional(),
        imageId: z.string().trim().max(64).optional(),
        photoBank: z.boolean().optional(),
        retryPhoto: z.boolean().optional(),
      })
      .parse(req.body);

    const image = body.imageId ? findChatImage(body.imageId) : null;
    if (body.imageId && !image) throw new HttpError(404, '原题照片不存在，请重新上传');
    const question = body.question || '';
    if (!image && !question) throw new HttpError(400, '说说哪里不会');
    const photoRole = image ? (roleTarget('ocr') ? 'ocr' : 'tutor') : undefined;
    const tutorConfigured = Boolean(roleTarget(photoRole || 'tutor'));
    const missingTutor = '请到「设置 - 模型配置」配置作业讲题；拍照讲题也可使用已配置的视觉模型。';
    if (!tutorConfigured && !body.photoBank) throw new HttpError(400, missingTutor);

    if (body.retryPhoto && !body.sessionId) throw new HttpError(400, '请打开原拍照记录再重试');
    if (body.photoBank) {
      if (body.subject) requireSubject(child.id, body.subject);
      if (!image) throw new HttpError(400, '请先上传原题照片');
    }

    let session: TutorSessionRow;
    if (body.sessionId) {
      const found = tutorSessionById(child.id, body.sessionId);
      if (!found) throw new HttpError(404, '讲题记录不存在');
      session = found;
      if (body.subject !== undefined && body.subject !== found.subject) {
        db.prepare("UPDATE tutor_sessions SET subject = ?, updated_at = datetime('now') WHERE id = ?").run(
          body.subject,
          found.id,
        );
        session = { ...found, subject: body.subject };
      }
    } else {
      const title = question.replace(/\s+/g, ' ').slice(0, 28) || '拍照讲题';
      session = createTutorSession(child.id, body.subject || '', title);
    }

    const history = tutorHistory(session.id, 12);
    const ocrText = image ? '' : body.ocrText?.trim() || '';
    const photoQuestion = Boolean(image);
    const userContent = ocrText
      ? `【题目照片识别到的文字】\n${ocrText}\n\n【孩子的话】\n${question}`
      : question;
    // 只认首批四类模板；识别不到就不给动画按钮，文字讲解照旧
    const anim = detectAnim(question, ocrText);
    const retryMessage = body.retryPhoto
      ? tutorMessages(session.id, 20).reverse().find((item) => item.role === 'user') : undefined;
    if (body.retryPhoto && (!retryMessage || !image || retryMessage.image_id !== body.imageId)) {
      throw new HttpError(409, '原题记录已变化，请重新打开这条拍照记录');
    }
    if (retryMessage && question && retryMessage.content !== question) {
      db.prepare('UPDATE tutor_messages SET content=? WHERE id=? AND session_id=?').run(question, retryMessage.id, session.id);
    }
    const userMessageId = retryMessage?.id ?? appendTutorMessage({
      sessionId: session.id,
      role: 'user',
      content: question || '请讲解原题照片',
      ocrText,
      imageId: body.imageId,
    });

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();

    let clientGone = false;
    const abort = new AbortController();
    const deadline = setTimeout(() => abort.abort(new Error('生成超时')), 120_000);
    deadline.unref();
    const heartbeat = setInterval(() => {
      if (!res.writableEnded && !res.destroyed) res.write(': heartbeat\n\n');
    }, 15_000);
    heartbeat.unref();
    res.on('close', () => {
      clearInterval(heartbeat);
      if (!res.writableEnded) {
        clientGone = true;
        abort.abort();
      }
    });
    res.on('finish', () => {
      clearTimeout(deadline);
      clearInterval(heartbeat);
    });

    const send = (payload: unknown) => {
      if (!clientGone && !res.writableEnded) res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    const assistantId = tutorConfigured
      ? appendTutorMessage({ sessionId: session.id, role: 'assistant', content: '', anim })
      : '';
    send({
      type: 'meta',
      sessionId: session.id,
      userMessageId,
      photoBankQueued: false,
      assistantId,
      subject: session.subject,
      title: session.title,
      anim,
    });
    if (!tutorConfigured) {
      send({ type: 'error', message: missingTutor });
      send({ type: 'done', sessionId: session.id, assistantId });
      res.end();
      return;
    }

    let content = '';
    let savedSources: Record<string, unknown>[] = [];
    let usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
    try {
      if (image && photoRole) {
        send({ type: 'notice', message: '正在直接看原图解题…' });
        const choices = subjectNames(child.id);
        const result = await solvePhotoQuestion({
          image, question: question || (retryMessage?.content === '请讲解原题照片' ? '' : retryMessage?.content || ''),
          role: photoRole, system: buildTutorPrompt(child, body.subject || '', false, true),
          subjects: choices, signal: abort.signal,
        });
        const match = choices.find((name) => name.normalize('NFKC').toLowerCase() === result.subject.toLowerCase());
        const transcript = result.transcript || retryMessage?.ocr_text || '';
        const resolvedSubject = body.subject || match;
        let latest = db.transaction(() => {
          db.prepare('UPDATE tutor_sessions SET subject=COALESCE(?,subject), photo_suggested_subject=? WHERE id=? AND child_id=?')
            .run(resolvedSubject ?? null, result.subject, session.id, child.id);
          if (transcript) {
            db.prepare('UPDATE tutor_messages SET ocr_text=? WHERE id=? AND session_id=?')
              .run(transcript, userMessageId, session.id);
          }
          return tutorSessionById(child.id, session.id)!;
        })();
        if (body.photoBank && resolvedSubject && body.imageId && transcript) {
          try {
            latest = db.transaction(() => queueSessionPhoto(child, session.id, resolvedSubject, body.imageId!, transcript))();
            send({ type: 'notice', message: `已开始为「${latest.photo_bank_subject}」题库生成 10 道同类题` });
          } catch (error) {
            console.error('[question-bank] photo question enqueue failed', error);
            send({ type: 'notice', message: '同类题暂未进入生成队列，可手动加入' });
          }
        }
        send({ type: 'photo_classification', ...photoClassification(latest, Boolean(transcript)) });
        if (!result.answer) throw new HttpError(502, '未能生成最终答案，原题已保留，可重试或补充题目文字');
        content = result.answer;
        updateTutorMessage(assistantId, content, []);
        send({ type: 'delta', content });
        send({ type: 'done', sessionId: session.id, assistantId, aborted: false });
        return;
      }

      const kbs = studentKbs(child.id, session.subject || undefined);
      const docIds = citationDocIds(child.id, session.subject || undefined);
      let chunks: RetrievedChunk[] = [];
      if (kbs.length && docIds.length) {
        try {
          chunks = await retrieveChunks(kbs.map((kb) => kb.id), userContent, { topK: 4, docIds });
        } catch {
          send({ type: 'notice', message: '资料检索暂时不可用，这次先按通用方法讲。' });
        }
      }
      const context = buildContext(chunks);
      const sources = context.sources.map((item) => {
        const { content: _omit, ...rest } = item as Record<string, unknown>;
        void _omit;
        return rest;
      });
      savedSources = sources;
      if (sources.length) send({ type: 'sources', sources });

      const system = buildTutorPrompt(child, session.subject, sources.length > 0, photoQuestion);
      const messages = [
        {
          role: 'system' as const,
          content: context.contextText
            ? `${system}\n\n<参考资料>\n${context.contextText}\n</参考资料>`
            : system,
        },
        ...history,
        { role: 'user' as const, content: userContent },
      ];

      for await (const evt of streamChat(messages, { signal: abort.signal, thinking: false, role: 'tutor' })) {
        if (evt.delta) {
          content += evt.delta;
          send({ type: 'delta', content: evt.delta });
        }
        if (evt.usage) usage = evt.usage;
      }
      updateTutorMessage(assistantId, content, savedSources);
      if (usage.total_tokens) {
        logUsage({ kind: 'tutor', model: roleTarget('tutor')?.model || getLlmSettings().chatModel, usage, conversationId: session.id });
      }
      send({ type: 'done', sessionId: session.id, assistantId, aborted: abort.signal.aborted, usage });
    } catch (err) {
      if (content.trim()) updateTutorMessage(assistantId, content, savedSources);
      else deleteTutorMessage(assistantId);
      if (abort.signal.aborted) {
        if (photoQuestion && !photoFinalAnswer(content)) {
          send({ type: 'error', message: '讲解超时，尚未生成最终答案，原题已保留' });
        }
        send({ type: 'done', sessionId: session.id, assistantId, aborted: true });
      } else {
        send({ type: 'error', message: err instanceof Error ? err.message : '讲解失败，请稍后再试' });
      }
    } finally {
      clearTimeout(deadline);
      clearInterval(heartbeat);
      if (!res.writableEnded) res.end();
    }
  }),
);
