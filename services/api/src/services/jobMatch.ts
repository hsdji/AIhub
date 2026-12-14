import { HttpError } from '../http';
import { completeChat } from './llm';

export interface JobForScore {
  title: string;
  company: string;
  salary: string;
  location: string;
  experience: string;
  degree: string;
  scale: string;
  stage: string;
  industry: string;
  tags: string[];
  description: string;
}

export interface JobScore {
  score: number;
  reason: string;
  strengths: string[];
  gaps: string[];
}

const SYSTEM = `你是资深技术招聘顾问，负责把候选人的简历与真实在招岗位做匹配度评估。

要求：
1. 逐条评估每个岗位，给出 0-100 的匹配分：技能栈重合度占 50%，经验年限与职级占 20%，行业/业务匹配占 15%，薪资与城市匹配占 15%。
2. 评分要客观：核心技能明显不重合时分数不超过 40；完全对口的岗位可以 85 以上。
3. reason 用一句话说明为什么给这个分数（不超过 60 字）。
4. strengths 列 1-3 条候选人明确满足的点，gaps 列 1-3 条明显缺口；没有就给空数组。
5. 只输出 JSON，不要任何解释文字，格式：
{"items":[{"index":1,"score":78,"reason":"...","strengths":["..."],"gaps":["..."]}]}
index 必须与输入的岗位编号一致。`;

const MAX_RESUME_CHARS = 6000;
const MAX_DESC_CHARS = 1200;
const CHUNK_SIZE = 8;

function extractJson(text: string): unknown {
  const trimmed = text.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '');
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function normalizeScore(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.max(0, Math.min(100, Math.round(num)));
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string').slice(0, 3);
}

async function scoreChunk(resumeText: string, jobs: JobForScore[]): Promise<JobScore[]> {
  const blocks = jobs.map((job, i) => {
    const parts = [
      `#${i + 1}`,
      `职位：${job.title}`,
      `公司：${job.company}｜行业：${job.industry || '未知'}｜规模：${job.scale || '未知'}｜阶段：${job.stage || '未知'}`,
      `薪资：${job.salary || '面议'}｜地点：${job.location || '未知'}`,
      `要求：${job.experience || '不限'}｜${job.degree || '不限'}`,
      job.tags.length ? `标签：${job.tags.join('、')}` : '',
      job.description ? `职责与要求：${job.description.slice(0, MAX_DESC_CHARS)}` : '职责与要求：未获取到详细描述',
    ].filter(Boolean);
    return parts.join('\n');
  });

  const user = [
    `【候选人简历】\n${resumeText.slice(0, MAX_RESUME_CHARS)}`,
    `【在招岗位（共 ${jobs.length} 个）】\n${blocks.join('\n\n')}`,
  ].join('\n\n');

  const call = async () =>
    completeChat(
      [
        { role: 'system', content: SYSTEM },
        { role: 'user', content: user },
      ],
      // 推理模型默认思考会吃掉输出预算，导致 JSON 被截断
      { json: true, temperature: 0.1, maxTokens: 2600, thinking: false },
    );

  let content = '';
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result = await call();
    content = result.content;
    const parsed = extractJson(content) as { items?: unknown } | null;
    if (parsed && Array.isArray(parsed.items)) {
      const mapped = new Map<number, JobScore>();
      for (const raw of parsed.items as Record<string, unknown>[]) {
        const index = Number(raw.index);
        if (!Number.isFinite(index)) continue;
        mapped.set(index, {
          score: normalizeScore(raw.score),
          reason: typeof raw.reason === 'string' ? raw.reason.slice(0, 200) : '',
          strengths: stringList(raw.strengths),
          gaps: stringList(raw.gaps),
        });
      }
      return jobs.map((_, i) => mapped.get(i + 1) ?? { score: 0, reason: '模型未返回该岗位评分', strengths: [], gaps: [] });
    }
  }

  throw new HttpError(502, '模型返回的岗位评分格式异常，请重试');
}

/** 分批调用模型给岗位打分，避免单次请求过长 */
export async function scoreJobs(resumeText: string, jobs: JobForScore[]): Promise<JobScore[]> {
  const results: JobScore[] = [];
  for (let i = 0; i < jobs.length; i += CHUNK_SIZE) {
    const chunk = jobs.slice(i, i + CHUNK_SIZE);
    const scores = await scoreChunk(resumeText, chunk);
    results.push(...scores);
  }
  return results;
}
