import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { asyncHandler, HttpError } from '../http';
import { newId, db } from '../db';
import { childById, studentKbs } from '../services/children';
import { pageSummaryForKbs } from '../services/docpages';
import { completeChat } from '../services/llm';
import { saveChatImage } from '../services/chatImages';
import { IMAGE_EXTENSIONS, MAX_IMAGE_BYTES, validateImage } from '../services/images';
import { ocrImage } from '../services/extract';
import { removeDocContent } from '../services/rag';
import { roleCapabilities, roleTarget } from '../services/modelroles';
import { synthesizeWithRole } from '../services/tts';
import { ANIM_TPLS, animMessageBelongsToChild, recordAnimView, type AnimTpl } from '../services/anim';
import {
  DEFAULT_SUBJECTS,
  SUBJECT_NAME_MAX,
  createSubject,
  deleteSubject,
  listSubjects,
  renameSubject,
  reorderSubjects,
  requireSubject,
} from '../services/subjects';
import {
  SCOPE_LABEL,
  UNIT_STATE_LABEL,
  addUnit,
  applyUnits,
  deleteUnit,
  ensureSkeletonUnits,
  renameUnit,
  reorderUnits,
  scanTextbookUnits,
  setCurrentUnit,
  setUnitDone,
  unitIdForChild,
  unitOverview,
  type PracticeScope,
} from '../services/units';
import {
  DEFAULT_KID_TYPES,
  KID_QUESTION_TYPES,
  KID_TYPE_LABEL,
  PRACTICE_COUNT_DEFAULT,
  PRACTICE_COUNT_MAX,
  PRACTICE_COUNT_MIN,
  PRACTICE_COUNTS,
  PRACTICE_DIFFICULTIES,
  PRACTICE_DIFFICULTY_DEFAULT,
  PRACTICE_DIFFICULTY_HINT,
  PRACTICE_DIFFICULTY_LABEL,
  PRACTICE_MINUTES,
  answerPractice,
  createDictList,
  createMistake,
  deleteDictList,
  deleteMistake,
  deletePractice,
  dictationOverview,
  finishPractice,
  generatePractice,
  preparePractice,
  gradeShortAnswer,
  learningReport,
  listPractices,
  unfinishedPractices,
  pendingPracticeGenerationSubject,
  mistakeBook,
  practiceById,
  specialPracticeLibraries,
  practiceView,
  recordDictation,
  redeemStarReward,
  setMistakeResolved,
  settleStarRedemption,
  skipPractice,
  starSummary,
  type KidQuestionType,
} from '../services/kidstudy';

import { createBankPractice, createSelectedBankPractice, listBankQuestions, questionBankSummary, queueBankExpansion, queueQuestionBankRefresh } from '../services/questionBank';

export const kidStudyRouter = Router();

function childOr404(id: string) {
  const child = childById(id);
  if (!child) throw new HttpError(404, '孩子档案不存在');
  return child;
}

/** 学科名统一裁剪：去空格、限长，服务层还会再校验重名 */
const subjectName = z.string().trim().min(1, '给学科起个名字').max(SUBJECT_NAME_MAX);
const scopeValues = (Object.keys(SCOPE_LABEL) as PracticeScope[]).filter((scope) => !scope.startsWith('bank-'));
const typeValues = [...KID_QUESTION_TYPES] as [KidQuestionType, ...KidQuestionType[]];

const mistakeSchema = z.object({
  subject: z.string().trim().max(20).optional(),
  knowledge: z.string().trim().max(30).optional(),
  question: z.string().trim().min(1, '写下这道题').max(500),
  reason: z.string().trim().max(200).optional(),
  source: z.enum(['tutor', 'manual', 'practice', 'dictation']).optional(),
  unitId: z.string().trim().max(64).optional(),
});

const practiceSchema = z.object({
  subject: z.string().trim().max(20).optional(),
  knowledge: z.string().trim().max(30).optional(),
  mistakeIds: z.array(z.string().trim().max(64)).max(20).optional(),
  count: z.number().int().optional(),
  /** 出题难度：1 基础 / 2 进阶 / 3 挑战；越界的值由服务层夹到 1~3，不整单打回 */
  difficulty: z.number().int().optional(),
  /** 弹窗作答：数学、英语默认开，其他学科默认关；服务端只记这笔配置 */
  popup: z.boolean().optional(),
  scope: z.enum(scopeValues as [PracticeScope, ...PracticeScope[]]).optional(),
  types: z.array(z.enum(typeValues)).max(6).optional(),
  sources: z.array(z.object({ documentId: z.string().min(1).max(64), unitId: z.string().min(1).max(64).optional(), page: z.number().int().positive().optional() })).max(12).optional(),
  unitIds: z.array(z.string().trim().max(64)).max(12).optional(),
});

const dictListSchema = z.object({
  subject: z.string().trim().max(10).optional(),
  title: z.string().trim().min(1, '给词表起个名字').max(40),
  words: z.union([z.array(z.string().max(30)).max(200), z.string().max(4000)]),
});

const dictSessionSchema = z.object({
  listId: z.string().trim().max(64).optional(),
  title: z.string().trim().min(1).max(60),
  subject: z.string().trim().max(10).optional(),
  total: z.number().int().min(1).max(200),
  rightCount: z.number().int().min(0).max(200),
  wrongWords: z.array(z.string().max(30)).max(200).optional(),
});

const starRedeemSchema = z.object({
  rewardKey: z.string().trim().min(1).max(40),
  /** 心愿卡这类奖励可以附一句心愿，家长兑现时能看到 */
  note: z.string().trim().max(60).optional(),
});

const starSettleSchema = z.object({
  action: z.enum(['done', 'reject']),
});

/* -------------------------------- 模型用途能力 -------------------------------- */

/**
 * 孩子侧只问「哪些入口能点」：讲题/出题严格按用途表，缺配就把入口置灰并说明缺什么，
 * 拍照与朗读缺配时前端还能退回本机 OCR / 浏览器语音，所以那两项永远给了 true 之外的口径。
 */
kidStudyRouter.get('/capabilities', (_req, res) => {
  res.json({ capabilities: roleCapabilities(), labels: { scope: SCOPE_LABEL, unitState: UNIT_STATE_LABEL } });
});

const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMAGE_BYTES, files: 1 },
});

const VISION_OCR_PROMPT = `这是小学生拍上来的作业或课本照片。请按下面要求输出：
1. 原样抄写照片里的文字与题目，保留题号、算式、单位、选项；
2. 表格或竖式按行写清楚，不要重排成段落；
3. 看不清的地方写「（看不清）」，不要猜字、不要补题、不要作答。
只输出抄写结果，不要解释。`;

/**
 * 拍照认题（孩子侧专用）：配了「拍照识题」这一行就用视觉模型，没配就退回本机 tesseract。
 * 两条路返回同一个结构，界面只按 engine 决定提示语怎么说，功能不会因为缺配消失。
 */
kidStudyRouter.post(
  '/:id/photo-ocr',
  imageUpload.single('file'),
  asyncHandler(async (req, res) => {
    const child = childOr404(req.params.id);
    if (!req.file) throw new HttpError(400, '请选择或拍摄一张照片');
    const { ext } = validateImage(req.file.buffer);
    const name = Buffer.from(req.file.originalname || 'photo', 'latin1').toString('utf8');
    if (req.query.mode === 'store') {
      const id = newId();
      saveChatImage({ id, name, ext, text: '' }, req.file.buffer);
      res.status(201).json({ status: 'ready', text: '', warning: '', image: { id, name, text: '', url: `/api/chat/images/${id}` } });
      return;
    }
    let text = '';
    let engine: 'vision' | 'tesseract' = 'tesseract';
    let warning = '';

    const vision = roleTarget('ocr');
    if (vision) {
      try {
        const dataUrl = `data:image/${ext === 'jpeg' || ext === 'jpg' ? 'jpeg' : ext};base64,${req.file.buffer.toString('base64')}`;
        const reply = await completeChat(
          [{ role: 'user', content: VISION_OCR_PROMPT, images: [dataUrl] }],
          { role: 'ocr', maxTokens: 1500, temperature: 0, thinking: false, kind: 'kid-ocr' },
        );
        text = (reply.content || '').trim();
        engine = 'vision';
      } catch (err) {
        warning = err instanceof Error ? err.message : '视觉模型识别失败';
        warning = `${warning.slice(0, 80)}；已改用本机识别，手写体可能认不全。`;
      }
    }

    if (!text) {
      try {
        text = (await ocrImage(req.file.buffer, ext)).trim();
        engine = 'tesseract';
      } catch (err) {
        if (!warning) warning = err instanceof Error ? err.message : '照片识别失败，请重试或直接手写题目';
      }
    }

    const id = newId();
    saveChatImage({ id, name, ext, text }, req.file.buffer);
    res.status(201).json({
      child: { id: child.id, name: child.name },
      status: text ? 'ready' : 'empty',
      text,
      engine,
      warning: text ? warning : warning || '没认出文字：请重拍清晰、正向的照片，或直接手动填写。',
      image: { id, name, text, url: `/api/chat/images/${id}`, engine },
    });
  }),
);

/** 朗读发音：配了「朗读发音」这一行就服务端合成 mp3，没配前端用浏览器语音 */
kidStudyRouter.post(
  '/:id/tts',
  asyncHandler(async (req, res) => {
    childOr404(req.params.id);
    const body = z
      .object({
        text: z.string().trim().min(1, '要读的内容是空的').max(1200),
        speed: z.number().min(0.5).max(2).optional(),
      })
      .parse(req.body);
    const target = roleTarget('tts');
    if (!target) throw new HttpError(400, '「朗读发音」还没配置，先用浏览器语音朗读（听写页会自动切换）。');
    const buffer = await synthesizeWithRole(target, body.text, body.speed ?? 1);
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Length', String(buffer.length));
    res.end(buffer);
  }),
);

/** 动画讲解观看上报：前端在最后一段讲解开始时上报一次，报告里据此统计次数与模板分布 */
const animTplValues = ANIM_TPLS as [AnimTpl, ...AnimTpl[]];
kidStudyRouter.post('/:id/anim-views', (req, res) => {
  const child = childOr404(req.params.id);
  const body = z
    .object({
      sessionId: z.string().trim().max(64).optional(),
      messageId: z.string().trim().max(64).optional(),
      tpl: z.enum(animTplValues),
    })
    .parse(req.body);
  if (body.messageId && !animMessageBelongsToChild(body.messageId, child.id)) {
    throw new HttpError(404, '这条讲题记录不存在');
  }
  recordAnimView({
    childId: child.id,
    sessionId: body.sessionId,
    messageId: body.messageId,
    tpl: body.tpl,
  });
  res.status(201).json({ ok: true });
});

/* ---------------------------------- 学科清单 --------------------------------- */

kidStudyRouter.get('/:id/subjects', (req, res) => {
  const child = childOr404(req.params.id);
  res.json({
    child: { id: child.id, name: child.name, grade: child.grade },
    items: listSubjects(child.id),
    defaults: DEFAULT_SUBJECTS,
    nameMax: SUBJECT_NAME_MAX,
  });
});

kidStudyRouter.post('/:id/subjects', (req, res) => {
  const child = childOr404(req.params.id);
  const body = z.object({ name: subjectName }).parse(req.body);
  const item = createSubject(child.id, body.name, child);
  res.status(201).json({ item, items: listSubjects(child.id) });
});

kidStudyRouter.post('/:id/subjects/reorder', (req, res) => {
  const child = childOr404(req.params.id);
  const body = z.object({ names: z.array(z.string().trim().max(SUBJECT_NAME_MAX)).min(1).max(20) }).parse(req.body);
  res.json({ items: reorderSubjects(child.id, body.names) });
});

/** 改名 = 全库跟随（材料、错题、练习、听写、单元、讲题标签一起换），不留旧名别名 */
kidStudyRouter.patch('/:id/subjects/:name', (req, res) => {
  const child = childOr404(req.params.id);
  const body = z.object({ to: subjectName }).parse(req.body);
  const item = renameSubject(child.id, req.params.name, body.to);
  res.json({ item, items: listSubjects(child.id) });
});

/** 删除学科要输入学科名确认；级联删材料/向量/单元/错题/练习/听写，但不动档案与讲题历史文字 */
kidStudyRouter.delete('/:id/subjects/:name', (req, res) => {
  const child = childOr404(req.params.id);
  const body = z.object({ confirm: z.string().trim().max(40).optional().default('') }).parse(req.body || {});
  const result = deleteSubject(child.id, req.params.name, body.confirm, removeDocContent);
  res.json({ ok: true, ...result, items: listSubjects(child.id) });
});

/* --------------------------------- 教材单元进度 -------------------------------- */

/**
 * 单元只在「已存在的学科」上长：改名或删学科后再访问旧学科名，
 * 直接说清没有这个学科，而不是悄悄给它铺一套年级骨架留下野数据。
 */
function knownSubject(childId: string, raw: string): string {
  const subject = (raw || '').trim();
  requireSubject(childId, subject);
  return subject;
}

kidStudyRouter.get('/:id/subjects/:subject/units', (req, res) => {
  const child = childOr404(req.params.id);
  const subject = knownSubject(child.id, req.params.subject);
  const overview = unitOverview(child.id, subject, child.grade || '');
  res.json({
    child: { id: child.id, name: child.name, grade: child.grade },
    capabilities: roleCapabilities(),
    labels: { scope: SCOPE_LABEL, unitState: UNIT_STATE_LABEL },
    ...overview,
  });
});

kidStudyRouter.post('/:id/subjects/:subject/units', (req, res) => {
  const child = childOr404(req.params.id);
  const subject = knownSubject(child.id, req.params.subject);
  const body = z.object({ name: z.string().trim().min(1, '写个单元名').max(40) }).parse(req.body);
  const item = addUnit(child.id, subject, body.name, child.grade || '');
  res.status(201).json({ item, overview: unitOverview(child.id, subject, child.grade || '') });
});

/** 没有教材、或教材是扫描件认不出目录：按年级常见顺序铺一套骨架兜底 */
kidStudyRouter.post('/:id/subjects/:subject/units/skeleton', (req, res) => {
  const child = childOr404(req.params.id);
  const subject = knownSubject(child.id, req.params.subject);
  const count = ensureSkeletonUnits(child.id, subject, child.grade || '');
  res.json({ count, overview: unitOverview(child.id, subject, child.grade || '') });
});

/**
 * 从孩子上传的材料里认目录：只读原文、真调一次模型，家长确认前一个字都不写库。
 * 返回候选清单（总复习/附录这类默认不勾），点「就用这版」才调 apply。
 */
kidStudyRouter.post(
  '/:id/subjects/:subject/units/scan',
  asyncHandler(async (req, res) => {
    const child = childOr404(req.params.id);
    const subject = knownSubject(child.id, req.params.subject);
    const body = z
      .object({ docIds: z.array(z.string().trim().max(64)).max(10).optional() })
      .parse(req.body || {});
    const result = await scanTextbookUnits(child.id, child.name, subject, body.docIds || []);
    res.json(result);
  }),
);

/** 采用识别结果（或家长手改后的清单）：只补新增、保留同名单元的记录，清单外的单元脱钩删除 */
kidStudyRouter.post('/:id/subjects/:subject/units/apply', (req, res) => {
  const child = childOr404(req.params.id);
  const subject = knownSubject(child.id, req.params.subject);
  const body = z
    .object({
      items: z
        .array(
          z.object({
            name: z.string().trim().min(1, '单元名不能为空').max(40),
            order: z.number().int().min(0).max(999).optional(),
          }),
        )
        .min(1, '至少要保留一个单元')
        .max(40),
      current: z.string().trim().max(40).optional(),
      sourceLabel: z.string().trim().max(60).optional(),
      documentId: z.string().max(64).optional(),
    })
    .parse(req.body);
  const docId = body.documentId;
  if (docId && !specialPracticeLibraries(child.id, subject).some((kb) => kb.documents.some((doc) => doc.id === docId))) {
    throw new HttpError(400, '目录资料不属于当前学科或不可用');
  }
  const result = db.transaction(() => {
    const applied = applyUnits(child.id, subject, body);
    if (docId) {
      db.prepare('DELETE FROM document_units WHERE doc_id = ?').run(docId);
      db.prepare(`INSERT INTO document_units (doc_id, unit_id)
        SELECT ?, id FROM units WHERE child_id = ? AND subject = ? AND name IN
        (${body.items.map(() => '?').join(',')})`).run(docId, child.id, subject, ...body.items.map(item => item.name.replace(/\s+/g, '')));
    }
    return applied;
  })();
  res.json({ ok: true, ...result, overview: unitOverview(child.id, subject, child.grade || '') });
});

kidStudyRouter.post('/:id/subjects/:subject/units/reorder', (req, res) => {
  const child = childOr404(req.params.id);
  const subject = knownSubject(child.id, req.params.subject);
  const body = z.object({ names: z.array(z.string().trim().max(40)).min(1).max(40) }).parse(req.body);
  res.json({ items: reorderUnits(child.id, subject, body.names) });
});

/** 单元改名 / 指定「在学」（同时只有一个）/ 家长标「已学完」（在学单元会自动顺延下一课） */
kidStudyRouter.patch('/:id/units/:unitId', (req, res) => {
  const child = childOr404(req.params.id);
  const body = z
    .object({
      name: z.string().trim().min(1).max(40).optional(),
      current: z.boolean().optional(),
      done: z.boolean().optional(),
    })
    .parse(req.body);
  if (body.name === undefined && body.current === undefined && body.done === undefined) {
    throw new HttpError(400, '要改什么没说清');
  }
  const row = childUnit(child.id, req.params.unitId);
  if (body.name !== undefined) renameUnit(child.id, row.id, body.name);
  let advancedTo = '';
  if (body.done !== undefined) advancedTo = setUnitDone(child.id, row.id, body.done).advancedTo;
  if (body.current) setCurrentUnit(child.id, row.id);
  const overview = unitOverview(child.id, row.subject, child.grade || '');
  const item = body.name !== undefined || body.done !== undefined
    ? overview.items.find((unit) => unit.id === row.id) || null
    : null;
  res.json({ item, overview, advancedTo });
});

/** 删除单元：练习与错题记录保留，只是不再算进出题范围 */
kidStudyRouter.delete('/:id/units/:unitId', (req, res) => {
  const child = childOr404(req.params.id);
  const row = childUnit(child.id, req.params.unitId);
  deleteUnit(child.id, row.id);
  // 删完最后一个单元就返回空清单，不能当场又按年级骨架长回来，否则家长以为没删掉
  res.json({ ok: true, overview: unitOverview(child.id, row.subject, '') });
});

function childUnit(childId: string, unitId: string): { id: string; subject: string } {
  const row = db
    .prepare('SELECT id, subject FROM units WHERE id = ? AND child_id = ?')
    .get(unitId, childId) as { id: string; subject: string } | undefined;
  if (!row) throw new HttpError(404, '这个单元不存在，或不属于这个孩子');
  return row;
}

/* -------------------------------- 学科练习中心 -------------------------------- */

/**
 * 练习中心一次取全：科目 tabs、每科的单元进度与「在学」、可选范围/题型/题量、
 * 模型用途是否配好（缺配时界面直接说明缺哪一项，而不是点进去报错）。
 */
kidStudyRouter.get('/:id/practice-center', (req, res) => {
  const child = childOr404(req.params.id);
  const capabilities = roleCapabilities();
  const subjects = listSubjects(child.id);
  const items = subjects.map((subject) => {
    // 只读：打开练习中心不该顺手给每科铺一套骨架（新加的「科学」会被塞 4 个没用的单元）。
    // 没单元时 sourceLabel 已经写明「识别目录 / 按年级骨架生成」，出题时也会自己兜底生成。
    const overview = unitOverview(child.id, subject.name, '');
    const practices = listPractices(child.id, 3, subject.name);
    // 按页出题入口：告诉界面这孩子这科标了多少页（含学习中/已学完/识别不清）
    const pages = pageSummaryForKbs(studentKbs(child.id, subject.name).map((kb) => kb.id));
    return {
      ...subject,
      source: overview.source,
      sourceLabel: overview.sourceLabel,
      confirmed: overview.confirmed,
      current: overview.current,
      weakest: overview.weakest,
      mastered: overview.mastered,
      doneCount: overview.doneCount,
      unitCount: overview.total,
      avgMastery: overview.avgMastery,
      units: overview.items,
      libraries: specialPracticeLibraries(child.id, subject.name),
      pages,
      recentPractices: practices,
      lastPracticeAt: practices[0]?.createdAt || '',
    };
  });
  const generationSubject = pendingPracticeGenerationSubject(child.id);
  res.json({
    child: { id: child.id, name: child.name, grade: child.grade },
    capabilities,
    subjects: items,
    unfinishedPractices: unfinishedPractices(child.id),
    generationPending: Boolean(generationSubject),
    generationSubject,
    options: {
      scopes: scopeValues.map((value) => ({ value, label: SCOPE_LABEL[value] })),
      types: KID_QUESTION_TYPES.map((value) => ({
        value,
        label: KID_TYPE_LABEL[value],
        default: DEFAULT_KID_TYPES.includes(value),
      })),
      counts: PRACTICE_COUNTS.map((value) => ({ value, minutes: PRACTICE_MINUTES[value] || '' })),
      // 预设之外还可以手动填：家长按今天的空档决定做几题
      custom: { min: PRACTICE_COUNT_MIN, max: PRACTICE_COUNT_MAX, default: PRACTICE_COUNT_DEFAULT },
      // 难度等级越高越难：基础照着例题、进阶变式、挑战多步加易错点
      difficulties: PRACTICE_DIFFICULTIES.map((value) => ({
        value,
        label: PRACTICE_DIFFICULTY_LABEL[value],
        hint: PRACTICE_DIFFICULTY_HINT[value],
      })),
      difficultyDefault: PRACTICE_DIFFICULTY_DEFAULT,
    },
  });
});

/* ---------------------------------- 错题本 ---------------------------------- */

kidStudyRouter.get('/:id/mistakes', (req, res) => {
  const child = childOr404(req.params.id);
  res.json(mistakeBook(child.id));
});

kidStudyRouter.post('/:id/mistakes', (req, res) => {
  const child = childOr404(req.params.id);
  const body = mistakeSchema.parse(req.body);
  const row = createMistake({
    childId: child.id,
    subject: body.subject,
    knowledge: body.knowledge,
    question: body.question,
    reason: body.reason,
    source: body.source,
    unitId: unitIdForChild(child.id, body.subject || '', body.unitId || ''),
  });
  res.status(201).json({
    id: row.id,
    question: row.question,
    knowledge: row.knowledge,
    subject: row.subject,
    unitId: row.unit_id,
  });
});

kidStudyRouter.patch('/:id/mistakes/:mistakeId', (req, res) => {
  const child = childOr404(req.params.id);
  const body = z.object({ resolved: z.boolean() }).parse(req.body);
  const row = setMistakeResolved(child.id, req.params.mistakeId, body.resolved);
  res.json({ id: row.id, resolved: Boolean(row.resolved), unitId: row.unit_id });
});

kidStudyRouter.delete('/:id/mistakes/:mistakeId', (req, res) => {
  const child = childOr404(req.params.id);
  deleteMistake(child.id, req.params.mistakeId);
  res.json({ ok: true });
});

/* --------------------------------- 学科题库 -------------------------------- */

kidStudyRouter.get('/:id/question-bank/:subject', (req, res) => {
  const child = childOr404(req.params.id);
  res.json(questionBankSummary(child.id, subjectName.parse(req.params.subject)));
});

kidStudyRouter.post('/:id/question-bank/:subject/refresh', (req, res) => {
  const child = childOr404(req.params.id);
  const subject = subjectName.parse(req.params.subject);
  const bank = questionBankSummary(child.id, subject);
  if (!bank.unitCount && !bank.uploads.some((item) => item.status === 'done')) {
    throw new HttpError(400, '请先标记已学完或在学单元，或上传可用于出题的学科资料');
  }
  queueQuestionBankRefresh(child, subject);
  res.status(202).json(questionBankSummary(child.id, subject));
});

kidStudyRouter.post('/:id/question-bank/:subject/expand', (req, res) => {
  const child = childOr404(req.params.id);
  const subject = subjectName.parse(req.params.subject);
  requireSubject(child.id, subject);
  queueBankExpansion(child, subject);
  res.status(202).json(questionBankSummary(child.id, subject));
});

kidStudyRouter.get('/:id/question-bank/:subject/questions', (req, res) => {
  const child = childOr404(req.params.id);
  const subject = subjectName.parse(req.params.subject);
  requireSubject(child.id, subject);
  const before = z.coerce.number().int().positive().safe().optional().parse(req.query.before);
  res.json(listBankQuestions(child.id, subject, before));
});

kidStudyRouter.post('/:id/question-bank/:subject/draw-selected', (req, res) => {
  const child = childOr404(req.params.id);
  const subject = subjectName.parse(req.params.subject);
  requireSubject(child.id, subject);
  const body = z.object({ questionIds: z.array(z.string().min(1).max(64)).min(1).max(60), popup: z.boolean().optional() }).parse(req.body);
  res.status(201).json(createSelectedBankPractice(child.id, subject, body.questionIds, body.popup));
});

kidStudyRouter.post('/:id/question-bank/:subject/draw', (req, res) => {
  const child = childOr404(req.params.id);
  const body = z.object({
    mode: z.enum(['exam', 'practice', 'review']),
    count: z.number().int().min(1).max(60),
    topicId: z.string().length(24).optional(),
    popup: z.boolean().optional(),
  }).parse(req.body);
  res.status(201).json(createBankPractice(child.id, subjectName.parse(req.params.subject), body));
});

/* --------------------------------- 针对性练习 -------------------------------- */

kidStudyRouter.get('/:id/practices', (req, res) => {
  const child = childOr404(req.params.id);
  const subject = (req.query.subject as string | undefined)?.trim();
  res.json({ items: listPractices(child.id, 50, subject) });
});

kidStudyRouter.post(
  '/:id/practices/prepare',
  asyncHandler(async (req, res) => {
    const child = childOr404(req.params.id);
    await preparePractice({ child, ...practiceSchema.parse(req.body || {}) });
    res.json({ ok: true });
  }),
);

kidStudyRouter.post(
  '/:id/practices/generate',
  asyncHandler(async (req, res) => {
    const child = childOr404(req.params.id);
    const bank = z.object({
      scope: z.enum(['bank-exam', 'bank-practice', 'bank-review']), subject: subjectName,
      count: z.number().int().min(1).max(60).default(5), popup: z.boolean().optional(),
      bankTopicId: z.string().length(24).optional(),
    }).safeParse(req.body || {});
    if (bank.success) {
      const mode = bank.data.scope === 'bank-exam' ? 'exam' : bank.data.scope === 'bank-review' ? 'review' : 'practice';
      res.status(201).json(createBankPractice(child.id, bank.data.subject, { ...bank.data, mode, topicId: bank.data.bankTopicId }));
      return;
    }
    const body = practiceSchema.parse(req.body || {});
    const practice = await generatePractice({ child, ...body });
    res.status(201).json(practice);
  }),
);

kidStudyRouter.get('/:id/practices/:practiceId', (req, res) => {
  const child = childOr404(req.params.id);
  const row = practiceById(child.id, req.params.practiceId);
  if (!row) throw new HttpError(404, '这份练习不存在');
  res.json(practiceView(row));
});

kidStudyRouter.post('/:id/practices/:practiceId/answer', (req, res) => {
  const child = childOr404(req.params.id);
  const body = z
    .object({
      index: z.number().int().min(0).max(PRACTICE_COUNT_MAX - 1),
      answer: z.string().trim().max(300),
    })
    .parse(req.body);
  res.json(answerPractice(child.id, req.params.practiceId, body.index, body.answer));
});

/** 先跳过：不进错题本、不扣掌握度，只在结果页记「跳过 N 题」 */
kidStudyRouter.post('/:id/practices/:practiceId/skip', (req, res) => {
  const child = childOr404(req.params.id);
  const body = z.object({ index: z.number().int().min(0).max(PRACTICE_COUNT_MAX - 1) }).parse(req.body);
  res.json(skipPractice(child.id, req.params.practiceId, body.index));
});

/** 简答题由家长判分：判对判错都算进单元掌握度，判错才进错题本 */
kidStudyRouter.post('/:id/practices/:practiceId/grade', (req, res) => {
  const child = childOr404(req.params.id);
  const body = z
    .object({ index: z.number().int().min(0).max(PRACTICE_COUNT_MAX - 1), correct: z.boolean() })
    .parse(req.body);
  res.json(gradeShortAnswer(child.id, req.params.practiceId, body.index, body.correct));
});

/** 提前交卷：没判的简答题按跳过记账，单元掌握度当场结算 */
kidStudyRouter.post('/:id/practices/:practiceId/finish', (req, res) => {
  const child = childOr404(req.params.id);
  res.json(finishPractice(child.id, req.params.practiceId));
});

kidStudyRouter.delete('/:id/practices/:practiceId', (req, res) => {
  const child = childOr404(req.params.id);
  deletePractice(child.id, req.params.practiceId);
  res.json({ ok: true });
});

/* ----------------------------------- 听写 ---------------------------------- */

kidStudyRouter.get('/:id/dictation', (req, res) => {
  const child = childOr404(req.params.id);
  res.json(dictationOverview(child.id));
});

kidStudyRouter.post('/:id/dictation/lists', (req, res) => {
  const child = childOr404(req.params.id);
  const body = dictListSchema.parse(req.body);
  const list = createDictList({ childId: child.id, ...body });
  res.status(201).json({ id: list.id, title: list.title, words: JSON.parse(list.words || '[]') });
});

kidStudyRouter.delete('/:id/dictation/lists/:listId', (req, res) => {
  const child = childOr404(req.params.id);
  deleteDictList(child.id, req.params.listId);
  res.json({ ok: true });
});

kidStudyRouter.post('/:id/dictation/sessions', (req, res) => {
  const child = childOr404(req.params.id);
  const body = dictSessionSchema.parse(req.body);
  const result = recordDictation({ childId: child.id, ...body, wrongWords: body.wrongWords || [] });
  res.status(201).json(result);
});

/* --------------------------------- 星星与报告 -------------------------------- */

kidStudyRouter.get('/:id/stars', (req, res) => {
  const child = childOr404(req.params.id);
  const days = Math.min(Math.max(Number(req.query.days) || 7, 1), 90);
  res.json(starSummary(child.id, days));
});

kidStudyRouter.post('/:id/stars/redeem', (req, res) => {
  const child = childOr404(req.params.id);
  const body = starRedeemSchema.parse(req.body);
  res.status(201).json(redeemStarReward(child.id, body.rewardKey, body.note || ''));
});

kidStudyRouter.post('/:id/stars/redemptions/:rid/settle', (req, res) => {
  const child = childOr404(req.params.id);
  const body = starSettleSchema.parse(req.body);
  res.json(settleStarRedemption(child.id, req.params.rid, body.action));
});

kidStudyRouter.get('/:id/report', (req, res) => {
  const child = childOr404(req.params.id);
  const days = Math.min(Math.max(Number(req.query.days) || 7, 1), 90);
  const subject = subjectName.optional().parse(req.query.subject || undefined);
  if (subject) requireSubject(child.id, subject);
  res.json(learningReport({ child, days, subject }));
});
