import { z } from 'zod';
import { HttpError } from '../http';
import { extractText } from './extract';
import { completeChat, type ChatMessage } from './llm';

/** 简历原文最多送入模型的字符数，超出截断，避免超长上下文 */
const MAX_SOURCE_CHARS = 8000;
/** 职位描述最多送入模型的字符数 */
const MAX_JD_CHARS = 6000;

export type SuggestionCategory = '内容' | '表达' | '结构' | '关键词' | '成果量化';

const CATEGORIES: SuggestionCategory[] = ['内容', '表达', '结构', '关键词', '成果量化'];

export interface ResumeSuggestion {
  id: string;
  category: SuggestionCategory;
  title: string;
  detail: string;
  example: string;
}

export interface ResumeAnalysis {
  summary: string;
  score: number;
  strengths: string[];
  weaknesses: string[];
  marketInsights: string[];
  keywords: string[];
  suggestions: ResumeSuggestion[];
}

export interface ResumeMatch {
  score: number;
  verdict: string;
  matched: string[];
  gaps: string[];
  keywords: string[];
  advice: string[];
}

/** 单条建议的用户评价与重生成记录 */
export interface SuggestionHistoryItem {
  at: string;
  feedback: string;
  suggestion: ResumeSuggestion;
}

export interface SuggestionState {
  feedback: string;
  current: ResumeSuggestion;
  history: SuggestionHistoryItem[];
}

const suggestionSchema = z.object({
  id: z.string().default(''),
  category: z.string().default('内容'),
  title: z.string().default(''),
  detail: z.string().default(''),
  example: z.string().default(''),
});

const analysisSchema = z.object({
  summary: z.string().default(''),
  score: z.coerce.number().default(0),
  strengths: z.array(z.string()).default([]),
  weaknesses: z.array(z.string()).default([]),
  marketInsights: z.array(z.string()).default([]),
  keywords: z.array(z.string()).default([]),
  suggestions: z.array(suggestionSchema).default([]),
});

const matchSchema = z.object({
  score: z.coerce.number().default(0),
  verdict: z.string().default(''),
  matched: z.array(z.string()).default([]),
  gaps: z.array(z.string()).default([]),
  keywords: z.array(z.string()).default([]),
  advice: z.array(z.string()).default([]),
});

const ANALYSIS_SYSTEM = `你是一名资深的中文简历顾问兼招聘专家。请分析用户提供的简历原文，只输出一个 JSON 对象，不要输出解释、前后缀或 Markdown 代码围栏。
JSON 结构必须严格如下：
{
  "summary": "对简历整体情况的一段中文总结",
  "score": 0 到 100 的整数评分,
  "strengths": ["优势1", "优势2"],
  "weaknesses": ["不足1", "不足2"],
  "marketInsights": ["结合 2025 年国内就业市场与目标岗位趋势的洞察，2-4 条"],
  "keywords": ["简历中已有的关键词，以及建议补充的关键词"],
  "suggestions": [
    {
      "id": "由英文小写字母、数字和短横线组成的唯一标识，如 quantified-impact",
      "category": "内容、表达、结构、关键词、成果量化 五者之一",
      "title": "简短标题",
      "detail": "具体可执行的修改建议",
      "example": "可直接替换的示例句子"
    }
  ]
}
要求：suggestions 共 6-10 条，覆盖不同 category；所有文本使用中文；评分要客观，不要一味给高分。`;

const IMPROVE_SYSTEM = `你是一名资深的中文简历撰写专家。请根据简历原文与优化建议，输出一份可直接使用的 Markdown 简历。
要求：
1. 只输出 Markdown 正文，不要任何解释、前言、后记，也不要用代码围栏包裹；
2. 用一级标题写姓名，用二级标题划分「个人信息」「教育背景」「工作经历」「项目经历」「专业技能」「量化成果」等板块；
3. 用列表组织经历，每条尽量补充可量化的成果（数字、比例、规模），但不要编造原文无法推断的关键事实；
4. 语言简洁专业，突出与目标岗位相关的能力。`;

const MATCH_SYSTEM = `你是一名资深招聘专家。请对比简历与目标职位描述，只输出一个 JSON 对象，不要输出解释或 Markdown 代码围栏。
JSON 结构必须严格如下：
{
  "score": 0 到 100 的整数匹配度,
  "verdict": "一句话结论",
  "matched": ["已匹配的职位要求"],
  "gaps": ["缺失或不足的职位要求"],
  "keywords": ["职位描述中的关键要求关键词"],
  "advice": ["针对候选人的改进或面试准备建议"]
}
所有文本使用中文，评分要客观。`;

function truncate(text: string, max: number): string {
  const clean = text.trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max)}\n\n（原文过长，已截断至前 ${max} 字）`;
}

/**
 * 简历分析要求 JSON 结构完整：推理型模型默认思考会占用输出长度，容易把 JSON 截断。
 * 这里显式关闭思考；若仍被截断，自动放大输出上限重试一次。
 */
async function completeDocument(
  messages: ChatMessage[],
  opts: { json?: boolean; temperature?: number; maxTokens: number },
): Promise<string> {
  let result = await completeChat(messages, { ...opts, thinking: false });
  if (result.finishReason === 'length') {
    result = await completeChat(messages, {
      ...opts,
      maxTokens: Math.min(16000, opts.maxTokens * 2),
      thinking: false,
    });
    if (result.finishReason === 'length') {
      throw new HttpError(502, '模型输出被截断（思考过程占用输出长度），请重试或换用非推理模型');
    }
  }
  if (!result.content.trim()) {
    throw new HttpError(502, '模型只返回了思考过程，没有产出正文，请重试或换用非推理模型');
  }
  return result.content;
}

/** 去掉 ```json 围栏，并截取第一个 { 到最后一个 } 之间的内容 */
function extractJson(text: string): unknown {
  let source = (text || '').trim();
  const fence = source.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) source = fence[1].trim();
  const start = source.indexOf('{');
  const end = source.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) throw new HttpError(502, '模型返回格式异常');
  try {
    return JSON.parse(source.slice(start, end + 1));
  } catch {
    throw new HttpError(502, '模型返回格式异常');
  }
}

/** 去掉模型偶尔加上的 Markdown 代码围栏 */
function stripFence(text: string): string {
  const trimmed = (text || '').trim();
  const fence = trimmed.match(/^```(?:markdown|md)?\s*([\s\S]*?)```$/i);
  return (fence ? fence[1] : trimmed).trim();
}

function clampScore(value: number): number {
  return Math.round(Math.min(100, Math.max(0, value)));
}

/** 规范 id：只保留英文、数字和短横线，并保证唯一 */
function normalizeSuggestions(items: z.infer<typeof suggestionSchema>[]): ResumeSuggestion[] {
  const seen = new Set<string>();
  return items.map((item, index) => {
    let id = item.id.toLowerCase().replace(/[^a-z0-9-]/g, '');
    if (!id) id = `item-${index + 1}`;
    while (seen.has(id)) id = `${id}-${index + 1}`;
    seen.add(id);
    const category = CATEGORIES.includes(item.category as SuggestionCategory)
      ? (item.category as SuggestionCategory)
      : '内容';
    return {
      id,
      category,
      title: item.title,
      detail: item.detail,
      example: item.example,
    };
  });
}

export async function parseResumeFile(
  buffer: Buffer,
  filename: string,
  _mimetype: string,
): Promise<{ text: string; title: string }> {
  let extracted: { text: string; title: string };
  try {
    extracted = await extractText(filename, buffer);
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(400, '无法从文件中提取文字');
  }
  const text = (extracted.text || '').trim();
  if (!text) throw new HttpError(400, '无法从文件中提取文字');
  return { text, title: extracted.title || filename };
}

export async function analyzeResume(text: string, market?: string): Promise<ResumeAnalysis> {
  const source = truncate(text, MAX_SOURCE_CHARS);
  const target = market?.trim().slice(0, 2000);
  const userContent = target
    ? `【简历原文】\n${source}\n\n【目标市场/岗位】\n${target}`
    : `【简历原文】\n${source}`;

  const content = await completeDocument(
    [
      { role: 'system', content: ANALYSIS_SYSTEM },
      { role: 'user', content: userContent },
    ],
    { json: true, temperature: 0.3, maxTokens: 4000 },
  );

  const parsed = analysisSchema.safeParse(extractJson(content));
  if (!parsed.success) throw new HttpError(502, '模型返回格式异常');

  return {
    summary: parsed.data.summary,
    score: clampScore(parsed.data.score),
    strengths: parsed.data.strengths,
    weaknesses: parsed.data.weaknesses,
    marketInsights: parsed.data.marketInsights,
    keywords: parsed.data.keywords,
    suggestions: normalizeSuggestions(parsed.data.suggestions),
  };
}

const REFINE_SYSTEM = `你是一名资深的中文简历顾问。用户对一条优化建议给出了评价，请结合简历原文，重新给出这一条更贴合用户诉求的建议。只输出一个 JSON 对象，不要输出解释或 Markdown 代码围栏。
JSON 结构必须严格如下：
{
  "title": "新的简短标题",
  "detail": "吸收了用户评价后的具体可执行建议",
  "example": "可直接替换进简历的示例句子"
}
要求：保持原建议的核心目标，但正面回应用户的评价；若用户否定了某个方向，就换一种更合适的表达；所有文本使用中文。`;

/**
 * 根据用户对建议的评价，重新生成这一条建议
 */
export async function refineSuggestion(
  text: string,
  suggestion: ResumeSuggestion,
  feedback: string,
  market?: string,
): Promise<ResumeSuggestion> {
  const source = truncate(text, MAX_SOURCE_CHARS);
  const parts = [
    `【简历原文】\n${source}`,
    `【当前建议】\n[${suggestion.category}] ${suggestion.title}：${suggestion.detail}${
      suggestion.example ? `（示例：${suggestion.example}）` : ''
    }`,
    `【用户评价】\n${feedback.trim().slice(0, 1000)}`,
  ];
  if (market?.trim()) parts.push(`【目标市场/岗位】\n${market.trim().slice(0, 500)}`);

  const refinedContent = await completeDocument(
    [
      { role: 'system', content: REFINE_SYSTEM },
      { role: 'user', content: parts.join('\n\n') },
    ],
    { json: true, temperature: 0.5, maxTokens: 1200 },
  );

  const parsed = z
    .object({
      title: z.string().default(''),
      detail: z.string().default(''),
      example: z.string().default(''),
    })
    .safeParse(extractJson(refinedContent));
  if (!parsed.success) throw new HttpError(502, '模型返回格式异常');

  return {
    id: suggestion.id,
    category: suggestion.category,
    title: parsed.data.title || suggestion.title,
    detail: parsed.data.detail || suggestion.detail,
    example: parsed.data.example,
  };
}

export async function improveResume(
  text: string,
  analysis: ResumeAnalysis | null,
  suggestionIds: string[],
  targetRole?: string,
): Promise<string> {
  const source = truncate(text, MAX_SOURCE_CHARS);
  const picked = analysis
    ? analysis.suggestions.filter((s) => !suggestionIds.length || suggestionIds.includes(s.id))
    : [];
  const suggestionText = picked.length
    ? picked
        .map(
          (s, i) =>
            `${i + 1}. [${s.category}] ${s.title}：${s.detail}${s.example ? `（示例：${s.example}）` : ''}`,
        )
        .join('\n')
    : '（未指定具体建议，请按资深简历顾问的标准全面优化）';

  const parts = [`【简历原文】\n${source}`];
  if (analysis) {
    parts.push(`【原文分析摘要】\n${analysis.summary}`);
    if (analysis.keywords.length) parts.push(`【关键词】\n${analysis.keywords.join('、')}`);
  }
  parts.push(`【需要落实的优化建议】\n${suggestionText}`);
  if (targetRole?.trim()) parts.push(`【目标岗位】\n${targetRole.trim().slice(0, 80)}`);

  const content = stripFence(
    await completeDocument(
      [
        { role: 'system', content: IMPROVE_SYSTEM },
        { role: 'user', content: parts.join('\n\n') },
      ],
      { maxTokens: 6000, temperature: 0.4 },
    ),
  );
  if (!content) throw new HttpError(502, '模型未返回优化后的简历内容');
  return content;
}

export async function matchResume(
  text: string,
  analysis: ResumeAnalysis | null,
  jobTitle: string,
  jobDescription: string,
): Promise<ResumeMatch> {
  const source = truncate(text, MAX_SOURCE_CHARS);
  const jd = jobDescription.trim().slice(0, MAX_JD_CHARS);
  const parts = [`【简历原文】\n${source}`];
  if (analysis) {
    parts.push(`【此前分析摘要】\n${analysis.summary}`);
    if (analysis.keywords.length) parts.push(`【关键词】\n${analysis.keywords.join('、')}`);
  }
  parts.push(`【目标职位】\n${jobTitle}\n\n【职位描述】\n${jd}`);

  const content = await completeDocument(
    [
      { role: 'system', content: MATCH_SYSTEM },
      { role: 'user', content: parts.join('\n\n') },
    ],
    { json: true, temperature: 0.2, maxTokens: 2000 },
  );

  const parsed = matchSchema.safeParse(extractJson(content));
  if (!parsed.success) throw new HttpError(502, '模型返回格式异常');

  return {
    score: clampScore(parsed.data.score),
    verdict: parsed.data.verdict,
    matched: parsed.data.matched,
    gaps: parsed.data.gaps,
    keywords: parsed.data.keywords,
    advice: parsed.data.advice,
  };
}
