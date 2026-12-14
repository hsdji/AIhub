import { Router } from 'express';
import { z } from 'zod';
import { db, newId } from '../db';
import { asyncHandler, HttpError } from '../http';
import {
  BOSS_CITIES,
  fetchJobDetail,
  getBossState,
  saveBossCookie,
  searchBossJobs,
  type BossJob,
} from '../services/boss';
import { scoreJobs, type JobForScore } from '../services/jobMatch';

export const jobsRouter = Router();

const MAX_JOBS = 40;

interface RecommendationRow {
  id: string;
  resume_id: string;
  source: string;
  job_id: string;
  keyword: string;
  city: string;
  title: string;
  company: string;
  salary: string;
  location: string;
  experience: string;
  degree: string;
  company_scale: string;
  company_stage: string;
  company_industry: string;
  hr_name: string;
  hr_active: string;
  tags: string;
  description: string;
  url: string;
  score: number;
  reason: string;
  strengths: string;
  gaps: string;
  created_at: string;
}

function parseArray(raw: string): string[] {
  try {
    const value = JSON.parse(raw);
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function toItem(row: RecommendationRow) {
  return {
    id: row.id,
    resumeId: row.resume_id,
    jobId: row.job_id,
    keyword: row.keyword,
    title: row.title,
    company: row.company,
    salary: row.salary,
    location: row.location,
    experience: row.experience,
    degree: row.degree,
    companyScale: row.company_scale,
    companyStage: row.company_stage,
    companyIndustry: row.company_industry,
    hrName: row.hr_name,
    hrActive: row.hr_active,
    tags: parseArray(row.tags),
    description: row.description,
    url: row.url,
    score: row.score,
    reason: row.reason,
    strengths: parseArray(row.strengths),
    gaps: parseArray(row.gaps),
    createdAt: row.created_at,
  };
}

function getResumeText(resumeId: string): string {
  const row = db.prepare('SELECT raw_text FROM resumes WHERE id = ?').get(resumeId) as
    | { raw_text: string }
    | undefined;
  if (!row) throw new HttpError(404, '简历不存在');
  if (!row.raw_text.trim()) throw new HttpError(400, '该简历没有可匹配的文本内容');
  return row.raw_text;
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

jobsRouter.get('/jobs/boss/status', (_req, res) => {
  res.json({ ...getBossState(), cities: BOSS_CITIES });
});

jobsRouter.post(
  '/jobs/boss/cookie',
  asyncHandler(async (req, res) => {
    const body = z.object({ cookie: z.string().trim().min(20, '请粘贴完整的 Cookie') }).parse(req.body ?? {});
    await saveBossCookie(body.cookie);
    res.json({ ...getBossState() });
  }),
);

jobsRouter.delete('/jobs/boss/cookie', (_req, res) => {
  db.prepare("DELETE FROM settings WHERE key = 'boss'").run();
  res.json({ ok: true });
});

jobsRouter.get('/jobs', (req, res) => {
  const resumeId = String(req.query.resumeId || '');
  if (!resumeId) throw new HttpError(400, '缺少 resumeId');
  const rows = db
    .prepare(
      'SELECT * FROM job_recommendations WHERE resume_id = ? ORDER BY score DESC, created_at DESC',
    )
    .all(resumeId) as RecommendationRow[];
  res.json({ items: rows.map(toItem) });
});

jobsRouter.delete('/jobs/:id', (req, res) => {
  db.prepare('DELETE FROM job_recommendations WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

jobsRouter.post(
  '/jobs/search',
  asyncHandler(async (req, res) => {
    const body = z
      .object({
        resumeId: z.string().min(1, '缺少简历'),
        keyword: z.string().trim().min(1, '请填写搜索关键词').max(40),
        city: z.string().trim().min(1, '请选择城市').max(20),
        salary: z.string().trim().max(20).optional(),
        experience: z.string().trim().max(20).optional(),
        pages: z.coerce.number().int().min(1).max(3).default(2),
      })
      .parse(req.body ?? {});

    const resumeText = getResumeText(body.resumeId);

    // 1. 抓取岗位列表，按 securityId 去重，最多 40 条
    const collected: BossJob[] = [];
    const seen = new Set<string>();
    for (let page = 1; page <= body.pages && collected.length < MAX_JOBS; page += 1) {
      const jobs = await searchBossJobs({
        keyword: body.keyword,
        city: body.city,
        salary: body.salary,
        experience: body.experience,
        page,
      });
      if (!jobs.length) break;
      for (const job of jobs) {
        if (!job.securityId || seen.has(job.securityId)) continue;
        seen.add(job.securityId);
        collected.push(job);
        if (collected.length >= MAX_JOBS) break;
      }
      if (page < body.pages) await delay(500);
    }

    if (!collected.length) throw new HttpError(404, '没有抓取到岗位，请检查关键词与城市');

    // 2. 拉取岗位详情（职位描述与 HR 活跃时间），失败不影响主流程
    const details: { description: string; hrActive: string }[] = [];
    for (let i = 0; i < collected.length; i += 4) {
      const batch = collected.slice(i, i + 4);
      const results = await Promise.all(batch.map((job) => fetchJobDetail(job.securityId)));
      details.push(...results);
      await delay(200);
    }

    const merged = collected.map((job, i) => ({
      ...job,
      description: details[i]?.description || '',
      hrActive: job.hrActive || details[i]?.hrActive || '',
    }));

    // 3. 调用模型按简历打分
    const forScore: JobForScore[] = merged.map((job) => ({
      title: job.title,
      company: job.company,
      salary: job.salary,
      location: job.location,
      experience: job.experience,
      degree: job.degree,
      scale: job.scale,
      stage: job.stage,
      industry: job.industry,
      tags: job.tags,
      description: job.description,
    }));
    const scores = await scoreJobs(resumeText, forScore);

    // 4. 覆盖该简历上一次的推荐结果
    const insert = db.prepare(
      `INSERT INTO job_recommendations
        (id, resume_id, source, job_id, keyword, city, title, company, salary, location,
         experience, degree, company_scale, company_stage, company_industry, hr_name,
         hr_active, tags, description, url, score, reason, strengths, gaps)
       VALUES (?, ?, 'boss', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const write = db.transaction(() => {
      db.prepare('DELETE FROM job_recommendations WHERE resume_id = ?').run(body.resumeId);
      merged.forEach((job, i) => {
        const score = scores[i] ?? { score: 0, reason: '', strengths: [], gaps: [] };
        insert.run(
          newId(),
          body.resumeId,
          job.securityId,
          body.keyword,
          body.city,
          job.title,
          job.company,
          job.salary,
          [job.city, job.location].filter(Boolean).join(' '),
          job.experience,
          job.degree,
          job.scale,
          job.stage,
          job.industry,
          job.hrName,
          job.hrActive,
          JSON.stringify(job.tags),
          job.description,
          job.url,
          score.score,
          score.reason,
          JSON.stringify(score.strengths),
          JSON.stringify(score.gaps),
        );
      });
    });
    write();

    const rows = db
      .prepare('SELECT * FROM job_recommendations WHERE resume_id = ? ORDER BY score DESC')
      .all(body.resumeId) as RecommendationRow[];

    res.json({ items: rows.map(toItem), fetched: merged.length });
  }),
);
