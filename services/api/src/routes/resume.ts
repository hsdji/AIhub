import path from 'node:path';
import { Router, type Request, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { config } from '../config';
import { db, newId, workspaceDirectory } from '../db';
import { asyncHandler, HttpError } from '../http';
import {
  analyzeResume,
  improveResume,
  matchResume,
  parseResumeFile,
  refineSuggestion,
  type ResumeAnalysis,
  type ResumeSuggestion,
  type SuggestionState,
} from '../services/resume';
import { renderResumePdf } from '../services/pdf';

export const resumeRouter = Router();

/** 同一份简历同一时间只允许一个分析任务，避免连点造成重复调用 */
const analyzingResumes = new Set<string>();

const mutationKey=(id:string)=>workspaceDirectory()+":"+id;
const resumeOperation=(handler:(req:Request,res:Response)=>Promise<void>)=>asyncHandler(async(req,res)=>{
 const key=mutationKey(req.params.id);
 if(analyzingResumes.has(key))throw new HttpError(409,'该简历正在处理中，请完成后刷新重试');
 analyzingResumes.add(key);try{await handler(req,res);}finally{analyzingResumes.delete(key);}
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 1 },
});

interface ResumeRow {
  id: string;
  title: string;
  file_name: string | null;
  source_type: string;
  raw_text: string;
  analysis: string | null;
  improved_text: string | null;
  adopted: string | null;
  market: string | null;
  match_result: string | null;
  status: string;
  error: string | null;
  created_at: string;
  updated_at: string;
}

function parseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    const value = JSON.parse(raw);
    return (value ?? fallback) as T;
  } catch {
    return fallback;
  }
}

function getResumeRow(id: string): ResumeRow {
  const row = db.prepare('SELECT * FROM resumes WHERE id = ?').get(id) as ResumeRow | undefined;
  if (!row) throw new HttpError(404, '简历不存在');
  return row;
}

function getSuggestionStates(resumeId: string): Record<string, SuggestionState> {
  const rows = db
    .prepare(
      `SELECT suggestion_id, feedback, current_json, history_json
       FROM resume_suggestion_states WHERE resume_id = ?`,
    )
    .all(resumeId) as {
    suggestion_id: string;
    feedback: string;
    current_json: string;
    history_json: string;
  }[];

  const map: Record<string, SuggestionState> = {};
  for (const row of rows) {
    map[row.suggestion_id] = {
      feedback: row.feedback,
      current: parseJson<ResumeSuggestion | null>(row.current_json, null) ?? {
        id: row.suggestion_id,
        category: '内容',
        title: '',
        detail: '',
        example: '',
      },
      history: parseJson<SuggestionState['history']>(row.history_json, []),
    };
  }
  return map;
}

function preferences(id: string): Record<string, unknown> {
  const row = db.prepare('SELECT payload, revision FROM resume_preferences WHERE resume_id = ?').get(id) as {payload: string; revision: number} | undefined;
  return {...parseJson<Record<string, unknown>>(row?.payload ?? null, {}), revision: row?.revision ?? 0};
}
function savePreferences(id: string, value: Record<string, unknown>): void {
 const previous = preferences(id); delete previous.revision;
 db.prepare(`INSERT INTO resume_preferences(resume_id,payload,revision) VALUES(?,?,1)
 ON CONFLICT(resume_id) DO UPDATE SET payload=excluded.payload, revision=resume_preferences.revision+1`).run(id, JSON.stringify({...previous,...value}));
}

function toDetail(row: ResumeRow) {
  return {
    preferences: preferences(row.id),
    id: row.id,
    title: row.title,
    fileName: row.file_name,
    sourceType: row.source_type,
    rawText: row.raw_text,
    analysis: parseJson<ResumeAnalysis | null>(row.analysis, null),
    improvedText: row.improved_text,
    adopted: parseJson<string[]>(row.adopted, []),
    market: row.market,
    match: parseJson<Record<string, unknown> | null>(row.match_result, null),
    suggestionStates: getSuggestionStates(row.id),
    status: row.status,
    error: row.error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

resumeRouter.get('/', (_req, res) => {
  const rows = db
    .prepare(
      `SELECT id, title, file_name, status, analysis, improved_text, match_result,
              created_at, updated_at
       FROM resumes ORDER BY updated_at DESC`,
    )
    .all() as Pick<
    ResumeRow,
    | 'id'
    | 'title'
    | 'file_name'
    | 'status'
    | 'analysis'
    | 'improved_text'
    | 'match_result'
    | 'created_at'
    | 'updated_at'
  >[];

  res.json({
    items: rows.map((r) => {
      const analysis = parseJson<ResumeAnalysis | null>(r.analysis, null);
      return {
        id: r.id,
        title: r.title,
        fileName: r.file_name,
        status: r.status,
        score: typeof analysis?.score === 'number' ? analysis.score : null,
        hasImproved: Boolean(r.improved_text),
        hasMatch: Boolean(r.match_result),
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      };
    }),
  });
});

resumeRouter.post(
  '/upload',
  upload.single('file'),
  asyncHandler(async (req, res) => {
    if (!req.file) throw new HttpError(400, '请选择要上传的简历文件');
    const parsed = await parseResumeFile(req.file.buffer, req.file.originalname, req.file.mimetype);
    // multer 按 latin1 解析文件名，中文会变乱码，这里还原成 UTF-8
    const originalName = Buffer.from(req.file.originalname, 'latin1').toString('utf8');
    const id = newId();
    const title = path.parse(originalName).name.trim() || '未命名简历';
    db.prepare(
      `INSERT INTO resumes (id, title, file_name, source_type, raw_text, status)
       VALUES (?, ?, ?, 'file', ?, 'parsed')`,
    ).run(id, title.slice(0, 80), originalName, parsed.text);
    res.status(201).json({ resume: toDetail(getResumeRow(id)) });
  }),
);

resumeRouter.post('/', (req, res) => {
  const body = z
    .object({
      title: z.string().trim().min(1, '请填写标题').max(80),
      content: z.string().trim().min(1, '简历内容不能为空').max(200_000),
    })
    .parse(req.body);
  const id = newId();
  db.prepare(
    `INSERT INTO resumes (id, title, source_type, raw_text, status)
     VALUES (?, ?, 'text', ?, 'parsed')`,
  ).run(id, body.title, body.content);
  res.status(201).json({ resume: toDetail(getResumeRow(id)) });
});

resumeRouter.get('/:id', (req, res) => {
  res.json({ resume: toDetail(getResumeRow(req.params.id)) });
});

resumeRouter.delete('/:id', (req, res) => {
  if(analyzingResumes.has(mutationKey(req.params.id)))throw new HttpError(409,'该简历正在处理中，请完成后再删除');
  db.prepare('DELETE FROM resumes WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

resumeRouter.post('/:id/preferences', (req, res) => {
 const body=z.object({revision:z.number().int().nonnegative().optional(),suggestionIds:z.array(z.string()).max(100).optional(),market:z.string().max(2000).optional(),targetRole:z.string().max(80).optional(),jobTitle:z.string().max(80).optional(),jobDescription:z.string().max(6000).optional()}).parse(req.body);
 const row=getResumeRow(req.params.id);
 if(analyzingResumes.has(mutationKey(row.id)))throw new HttpError(409,'该简历正在处理中，请完成后刷新再保存草稿');
 const update=db.transaction(()=>{
  const current=preferences(row.id);
  if(body.revision!==undefined && body.revision!==current.revision)throw new HttpError(409,'简历草稿已在其他端更新，请刷新后再修改');
  const {revision,...payload}=body;
  if(payload.suggestionIds){const analysis=parseJson<ResumeAnalysis|null>(row.analysis,null);const allowed=new Set(analysis?.suggestions.map(s=>s.id)??[]);if(payload.suggestionIds.some(id=>!allowed.has(id)))throw new HttpError(400,'建议已变化，请刷新简历后重新选择');}
  savePreferences(row.id,payload);
  db.prepare("UPDATE resumes SET updated_at=datetime('now') WHERE id=?").run(row.id);
 });update();res.json({resume:toDetail(getResumeRow(row.id))});
});

resumeRouter.post(
  '/:id/analyze',
  resumeOperation(async (req, res) => {
    const body = z
      .object({ market: z.string().max(2000).optional() })
      .parse(req.body ?? {});
    const row = getResumeRow(req.params.id);
    const market = body.market?.trim() || '';
    try {
      const analysis = await analyzeResume(row.raw_text, market || undefined);
      db.prepare(
        `UPDATE resumes SET analysis = ?, market = ?, status = 'analyzed', error = '',
         updated_at = datetime('now') WHERE id = ?`,
      ).run(JSON.stringify(analysis), market, row.id);
      const selected=(preferences(row.id).suggestionIds ?? parseJson<string[]>(row.adopted,[])) as string[];
      const valid=selected.filter(id=>analysis.suggestions.some(s=>s.id===id));
      savePreferences(row.id,{market,suggestionIds:valid});
      db.prepare('UPDATE resumes SET adopted=? WHERE id=?').run(JSON.stringify(valid),row.id);
      // 重新分析后建议 id 可能变化，旧的评价/重生成记录不再适用
      db.prepare('DELETE FROM resume_suggestion_states WHERE resume_id = ?').run(row.id);
      res.json({ analysis, status: 'analyzed' });
    } catch (err) {
      const message = err instanceof Error ? err.message : '模型调用失败';
      db.prepare(
        `UPDATE resumes SET status = 'failed', error = ?, updated_at = datetime('now')
         WHERE id = ?`,
      ).run(message.slice(0, 400), row.id);
      throw new HttpError(502, message);
    }
  }),
);

resumeRouter.post(
  '/:id/improve',
  resumeOperation(async (req, res) => {
    const body = z
      .object({
        suggestionIds: z.array(z.string()).default([]),
        targetRole: z.string().max(80).optional(),
      })
      .parse(req.body ?? {});
    const row = getResumeRow(req.params.id);
    const analysis = parseJson<ResumeAnalysis | null>(row.analysis, null);
    if (!analysis) throw new HttpError(400, '请先完成简历分析');

    // 用户评价后重生成的建议优先于原始建议
    const states = getSuggestionStates(row.id);
    const effective: ResumeAnalysis = {
      ...analysis,
      suggestions: analysis.suggestions.map((item) => states[item.id]?.current ?? item),
    };

    const improvedText = await improveResume(
      row.raw_text,
      effective,
      body.suggestionIds,
      body.targetRole,
    );
    db.prepare(
      `UPDATE resumes SET improved_text = ?, adopted = ?, updated_at = datetime('now')
       WHERE id = ?`,
    ).run(improvedText, JSON.stringify(body.suggestionIds), row.id);
    savePreferences(row.id,{suggestionIds:body.suggestionIds,targetRole:body.targetRole??""});
    res.json({ improvedText });
  }),
);

resumeRouter.post(
  '/:id/suggestions/:suggestionId/refine',
  resumeOperation(async (req, res) => {
    const body = z
      .object({ feedback: z.string().trim().min(2, '请填写对这条建议的评价').max(1000) })
      .parse(req.body ?? {});
    const row = getResumeRow(req.params.id);
    const analysis = parseJson<ResumeAnalysis | null>(row.analysis, null);
    if (!analysis) throw new HttpError(400, '请先完成简历分析');

    const suggestionId = req.params.suggestionId;
    const states = getSuggestionStates(row.id);
    const base =
      states[suggestionId]?.current ??
      analysis.suggestions.find((item) => item.id === suggestionId);
    if (!base) throw new HttpError(404, '建议不存在');

    const refined = await refineSuggestion(
      row.raw_text,
      base,
      body.feedback,
      row.market ?? undefined,
    );

    const history = [
      ...(states[suggestionId]?.history ?? []),
      { at: new Date().toISOString(), feedback: body.feedback, suggestion: base },
    ];

    db.prepare(
      `INSERT INTO resume_suggestion_states
         (resume_id, suggestion_id, feedback, current_json, history_json, updated_at)
       VALUES (?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(resume_id, suggestion_id) DO UPDATE SET
         feedback = excluded.feedback,
         current_json = excluded.current_json,
         history_json = excluded.history_json,
         updated_at = excluded.updated_at`,
    ).run(
      row.id,
      suggestionId,
      body.feedback,
      JSON.stringify(refined),
      JSON.stringify(history),
    );

    res.json({ state: { feedback: body.feedback, current: refined, history } });
  }),
);

resumeRouter.post(
  '/:id/match',
  resumeOperation(async (req, res) => {
    const body = z
      .object({
        jobTitle: z.string().trim().min(1, '请填写目标职位').max(80),
        jobDescription: z.string().trim().min(10, '职位描述至少 10 个字').max(6000),
      })
      .parse(req.body ?? {});
    const row = getResumeRow(req.params.id);
    const analysis = parseJson<ResumeAnalysis | null>(row.analysis, null);

    const match = await matchResume(row.raw_text, analysis, body.jobTitle, body.jobDescription);
    db.prepare(
      `UPDATE resumes SET match_result = ?, updated_at = datetime('now') WHERE id = ?`,
    ).run(JSON.stringify({...match,jobTitle:body.jobTitle,jobDescription:body.jobDescription}), row.id);
    savePreferences(row.id,{jobTitle:body.jobTitle,jobDescription:body.jobDescription});
    res.json({ match });
  }),
);

resumeRouter.get('/:id/export', (req, res) => {
  const row = getResumeRow(req.params.id);
  const content = row.improved_text || row.raw_text || '';
  const filename = encodeURIComponent(`${row.title || 'resume'}.md`);
  res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${filename}`);
  res.send(content);
});

resumeRouter.get(
  '/:id/export.pdf',
  asyncHandler(async (req, res) => {
    const row = getResumeRow(req.params.id);
    if (!row.improved_text) throw new HttpError(400, '请先生成优化简历，再下载 PDF');
    const pdf = await renderResumePdf(row.improved_text, row.title || '简历');
    const filename = encodeURIComponent(`${row.title || 'resume'}.pdf`);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${filename}`);
    res.send(pdf);
  }),
);
