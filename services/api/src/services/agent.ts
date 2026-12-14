import { db } from '../db';
import { completeChat } from './llm';

export interface DeepPlan {
  goal: string;
  deliverable: string;
  needsKb: boolean;
  scope: 'all' | 'partial' | 'none';
  focusDocs: string[];
  queries: string[];
  selfCheck: boolean;
}

const DEEP_WORDS =
  /(大纲|总结|概括|梳理|归纳|出题|试卷|练习|对比|比较|分析|评价|规划|方案|建议|原理|推导|设计|为什么|学习情况|掌握情况|知识清单)/;

/** 宽泛任务或明显的分析类提问，进入深度模式 */
export function isDeepQuery(query: string): boolean {
  return DEEP_WORDS.test(query);
}

export function parseJsonLoose(text: string): Record<string, unknown> | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** 知识库目录：让规划模型知道库里有哪些文档，才能决定读哪些 */
export function kbCatalog(kbIds: string[], limit = 120): string {
  if (!kbIds.length) return '（未选择知识库）';
  const ph = kbIds.map(() => '?').join(',');
  const rows = db
    .prepare(
      `SELECT k.name AS kb_name, d.title, d.chunk_count
         FROM documents d
         JOIN knowledge_bases k ON k.id = d.kb_id
        WHERE d.kb_id IN (${ph}) AND d.status = 'ready'
        ORDER BY k.name ASC, d.created_at ASC
        LIMIT ?`,
    )
    .all(...kbIds, limit) as { kb_name: string; title: string; chunk_count: number }[];
  if (!rows.length) return '（知识库暂无可用文档）';
  const groups = new Map<string, string[]>();
  rows.forEach((row) => {
    const list = groups.get(row.kb_name) || [];
    list.push(`${row.title}（${row.chunk_count} 段）`);
    groups.set(row.kb_name, list);
  });
  return Array.from(groups.entries())
    .map(([name, docs]) => `【${name}】\n- ${docs.join('\n- ')}`)
    .join('\n');
}

function toStringArray(value: unknown, limit: number): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => item.trim())
    .slice(0, limit);
}

/**
 * 推理型模型会把 max_tokens 全部用在思考上（finish_reason=length，正文为空）。
 * 此时逐步放大输出上限重试；若空正文并非长度截断（如内容过滤），不再浪费重试。
 */
export async function completeText(
  system: string,
  prompt: string,
  opts: {
    maxTokens: number;
    signal?: AbortSignal;
    model?: string;
    timeoutMs: number;
    json?: boolean;
    /** 日志标注：规划 / 自检 / 修订 */
    label: string;
  },
): Promise<string> {
  // 严格递增的放大梯子；起始值过大时不会再加档，避免"负向放大"
  const ladder = [opts.maxTokens];
  const mid = Math.min(8192, opts.maxTokens * 5);
  if (mid > ladder[ladder.length - 1]) ladder.push(mid);
  if (8192 > ladder[ladder.length - 1]) ladder.push(8192);

  for (let i = 0; i < ladder.length; i += 1) {
    const maxTokens = ladder[i];
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
    const signal = opts.signal ? AbortSignal.any([opts.signal, controller.signal]) : controller.signal;
    try {
      signal.throwIfAborted();
      const result = await completeChat(
        [{ role: 'system', content: system }, { role: 'user', content: prompt }],
        { json: opts.json, maxTokens, temperature: 0.1, model: opts.model, signal, kind: opts.label },
      );
      if (result.content.trim()) {
        if (i > 0) console.warn(`[deep] ${opts.label} 放大到 ${maxTokens} 后成功`);
        return result.content;
      }
      // 空正文但不是长度截断（模型拒绝输出 / 内容过滤），放大重试无意义
      if (result.finishReason && result.finishReason !== 'length') {
        console.warn(
          `[deep] ${opts.label} 空正文且 finish_reason=${result.finishReason}，不再重试`,
        );
        return '';
      }
      const isLast = i === ladder.length - 1;
      console.warn(
        `[deep] ${opts.label} 只返回了思考过程，输出上限 ${maxTokens}${
          isLast ? '（已是最大档位，放弃）' : '，尝试加大'
        }`,
      );
    } finally {
      clearTimeout(timer);
    }
  }
  return '';
}

async function completeJson(
  system: string,
  prompt: string,
  opts: { maxTokens: number; model?: string; signal?: AbortSignal; timeoutMs: number; label: string },
): Promise<string> {
  return completeText(system, prompt, { ...opts, json: true });
}

export async function planDeep(opts: {
  query: string;
  kbIds: string[];
  imageText?: string;
  model?: string;
  signal?: AbortSignal;
}): Promise<DeepPlan | null> {
  const catalog = kbCatalog(opts.kbIds);
  const prompt = `你是任务规划器。用户在私人知识库助手里的提问如下。

【用户问题】
${opts.query}
${opts.imageText ? `\n【随消息上传图片的 OCR 文字】\n${opts.imageText.slice(0, 2000)}` : ''}

【可用知识库文档目录】
${catalog}

请先理解任务目标，再决定检索范围。只输出一个 JSON 对象，不要解释，字段如下：
{
  "goal": "用一句话说明用户真正想要的产出",
  "deliverable": "大纲|试题|总结|对比分析|答疑|操作方案|其他",
  "needsKb": true,
  "scope": "all|partial|none",
  "focusDocs": ["需要重点阅读的文档标题，最多 8 个，没有就空数组"],
  "queries": ["用于检索知识库的 2-5 个不同角度查询词"],
  "selfCheck": true
}

判定规则：
- 要“全部/整体/大纲/总结/出题/学习情况”时 scope=all，queries 要覆盖不同主题，不要只重复原句
- 只问某个具体知识点时 scope=partial
- 与知识库无关的闲聊或通用常识 scope=none、queries 为空
- 需要覆盖多篇文档或产出较长内容时 selfCheck=true`;

  try {
    const text = await completeJson('你是严谨的中文任务规划器，只输出 JSON。', prompt, {
      maxTokens: 700,
      model: opts.model,
      signal: opts.signal,
      timeoutMs: 70_000,
      label: '规划',
    });
    const parsed = parseJsonLoose(text);
    if (!parsed) return null;
    const scope =
      parsed.scope === 'all' || parsed.scope === 'none' || parsed.scope === 'partial'
        ? parsed.scope
        : 'partial';
    return {
      goal: typeof parsed.goal === 'string' ? parsed.goal.slice(0, 300) : opts.query.slice(0, 200),
      deliverable:
        typeof parsed.deliverable === 'string' ? parsed.deliverable.slice(0, 30) : '答疑',
      needsKb: parsed.needsKb !== false,
      scope,
      focusDocs: toStringArray(parsed.focusDocs, 8),
      queries: toStringArray(parsed.queries, 5),
      selfCheck: parsed.selfCheck !== false,
    };
  } catch (err) {
    console.warn('[deep] 规划失败，退回普通检索', err instanceof Error ? err.message : err);
    return null;
  }
}

export interface SelfCheckResult {
  meets: boolean;
  gaps: string[];
  revised: string;
}

export async function selfCheckAnswer(opts: {
  query: string;
  context: string;
  draft: string;
  model?: string;
  signal?: AbortSignal;
}): Promise<SelfCheckResult | null> {
  if (opts.draft.trim().length < 30) return null;
  // 第一步只让模型判断缺口：输出短、稳定，避免把长回答塞进 JSON 被截断
  const prompt = `请审视下面这版回答是否真正满足用户需求，并对照知识库证据找缺口。

【用户问题】
${opts.query}

【知识库证据（节选）】
${opts.context.slice(0, 8000)}

【当前回答】
${opts.draft.slice(0, 12000)}

只输出 JSON：
{
  "meets": true/false,
  "gaps": ["缺失或错误的具体点，最多 3 条，每条不超过 40 字；没有就空数组"]
}

判得不准时宁可 meets=true。判断标准：回答遗漏知识库中的关键主题、结构不完整、或没有覆盖用户的真实产出要求时，meets=false。`;

  let meets = true;
  let gaps: string[] = [];
  try {
    const text = await completeJson('你是严格的中文答案审校员，只输出 JSON。', prompt, {
      maxTokens: 1200,
      model: opts.model,
      signal: opts.signal,
      timeoutMs: 75_000,
      label: '自检',
    });
    const parsed = parseJsonLoose(text);
    if (!parsed) {
      console.warn('[deep] 自检结果不是合法 JSON，长度', text.length);
      return null;
    }
    meets = parsed.meets !== false;
    gaps = toStringArray(parsed.gaps, 3);
  } catch (err) {
    console.warn('[deep] 自检失败', err instanceof Error ? err.message : err);
    return null;
  }
  if (meets || !gaps.length) return { meets, gaps, revised: '' };

  // 第二步按缺口重写：直接返回 Markdown，避免长文本塞进 JSON 导致截断
  try {
    const revised = await completeText(
      '你是严谨的中文编辑，直接输出修订后的完整回答（Markdown），不要输出 JSON、解释或前后缀。',
      `请根据审校意见，把下面这版回答补充完整。

【用户问题】
${opts.query}

【知识库证据（节选）】
${opts.context.slice(0, 8000)}

【当前回答】
${opts.draft.slice(0, 12000)}

【需要补上的缺口】
${gaps.map((gap, index) => `${index + 1}. ${gap}`).join('\n')}

要求：保留原有结构与已有内容，只补齐缺口；输出完整可直接使用的回答，不要写“同上”“略”。`,
      { maxTokens: 4000, model: opts.model, signal: opts.signal, timeoutMs: 90_000, label: '修订' },
    );
    return { meets, gaps, revised: revised.trim() };
  } catch (err) {
    console.warn('[deep] 修订失败', err instanceof Error ? err.message : err);
    return { meets, gaps, revised: '' };
  }
}
