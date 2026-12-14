import { readSse } from './sse';
import { db, getSetting, saveSetting } from '../db';
import { decryptSecret, maskSecret } from '../crypto';
import { HttpError } from '../http';
import {
  DEFAULT_LLM_VALUES,
  findEnabledProviderByChatModel,
  getDefaultProviderRow,
  getProviderRow,
  updateProvider,
  type ProviderRow,
} from './providers';
import {
  recordRoleTest,
  roleDef,
  roleTarget,
  requireRoleTarget,
  type ModelRole,
} from './modelroles';

export interface LlmSettings {
  baseUrl: string;
  apiKeyEnc: string;
  chatModel: string;
  embeddingModel: string;
  embedBaseUrl: string;
  embedApiKeyEnc: string;
  temperature: number;
  maxTokens: number;
  systemPrompt: string;
  contextMessages: number;
}

export interface RagSettings {
  chunkSize: number;
  chunkOverlap: number;
  topK: number;
  minScore: number;
  mode: 'hybrid' | 'vector' | 'keyword';
}

export interface GeneralSettings {
  siteName: string;
}

export interface PricingSettings {
  inputPerMillion: number;
  outputPerMillion: number;
  currency: 'CNY' | 'USD';
}

export interface PromptItem {
  id: string;
  title: string;
  content: string;
}

export const DEFAULT_LLM: LlmSettings = { ...DEFAULT_LLM_VALUES };

export const DEFAULT_RAG: RagSettings = {
  chunkSize: 800,
  chunkOverlap: 120,
  topK: 6,
  minScore: 0.2,
  mode: 'hybrid',
};

export const DEFAULT_GENERAL: GeneralSettings = { siteName: '俊豪私人工作室' };

/** 单价单位：每百万 token。默认 0 表示未配置，费用按 0 展示。 */
export const DEFAULT_PRICING: PricingSettings = {
  inputPerMillion: 0,
  outputPerMillion: 0,
  currency: 'CNY',
};

export const DEFAULT_PROMPTS: PromptItem[] = [
  {
    id: 'summarize',
    title: '总结要点',
    content: '请用 5 条以内的要点总结下面的内容，每条一句话：\n\n',
  },
  {
    id: 'explain',
    title: '通俗解释',
    content: '请用通俗易懂的语言解释下面的概念，并举一个生活中的例子：\n\n',
  },
  {
    id: 'translate',
    title: '翻译成英文',
    content: '请把下面的内容翻译成地道的英文，保持原意：\n\n',
  },
];

/** 运行时配置始终来自「默认的模型服务」。 */
export function getLlmSettings(): LlmSettings {
  const row = getDefaultProviderRow();
  return {
    baseUrl: row.base_url,
    apiKeyEnc: row.api_key_enc || '',
    chatModel: row.chat_model,
    embeddingModel: row.embedding_model || '',
    embedBaseUrl: row.embed_base_url || '',
    embedApiKeyEnc: row.embed_api_key_enc || '',
    temperature: row.temperature,
    maxTokens: row.max_tokens,
    contextMessages: row.context_messages,
    systemPrompt: row.system_prompt || '',
  };
}

export function getRagSettings(): RagSettings {
  return getSetting<RagSettings>('rag', DEFAULT_RAG);
}

export function getGeneralSettings(): GeneralSettings {
  return getSetting<GeneralSettings>('general', DEFAULT_GENERAL);
}

export function getPricingSettings(): PricingSettings {
  return getSetting<PricingSettings>('pricing', DEFAULT_PRICING);
}

export function getPromptItems(): PromptItem[] {
  return getSetting<{ items: PromptItem[] }>('prompts', { items: DEFAULT_PROMPTS }).items;
}

export function publicLlmSettings() {
  const s = getLlmSettings();
  const key = decryptSecret(s.apiKeyEnc);
  const embedKey = decryptSecret(s.embedApiKeyEnc);
  return {
    baseUrl: s.baseUrl,
    chatModel: s.chatModel,
    embeddingModel: s.embeddingModel,
    embedBaseUrl: s.embedBaseUrl,
    temperature: s.temperature,
    maxTokens: s.maxTokens,
    systemPrompt: s.systemPrompt,
    contextMessages: s.contextMessages,
    hasApiKey: Boolean(key),
    apiKeyMasked: maskSecret(key),
    hasEmbedApiKey: Boolean(embedKey),
    embedApiKeyMasked: maskSecret(embedKey),
  };
}

export function updateLlmSettings(input: {
  baseUrl?: string;
  apiKey?: string;
  chatModel?: string;
  embeddingModel?: string;
  embedBaseUrl?: string;
  embedApiKey?: string;
  temperature?: number;
  maxTokens?: number;
  systemPrompt?: string;
  contextMessages?: number;
}): void {
  // 兼容旧的全局配置接口：等价于更新默认服务的配置
  const active = getDefaultProviderRow();
  updateProvider(active.id, input);
}

export function updateRagSettings(input: Partial<RagSettings>): void {
  const current = getRagSettings();
  const next: RagSettings = { ...current };
  if (typeof input.chunkSize === 'number')
    next.chunkSize = Math.min(4000, Math.max(200, Math.round(input.chunkSize)));
  if (typeof input.chunkOverlap === 'number')
    next.chunkOverlap = Math.min(1000, Math.max(0, Math.round(input.chunkOverlap)));
  if (next.chunkOverlap >= next.chunkSize) next.chunkOverlap = Math.floor(next.chunkSize / 4);
  if (typeof input.topK === 'number') next.topK = Math.min(20, Math.max(1, Math.round(input.topK)));
  if (typeof input.minScore === 'number') next.minScore = Math.min(1, Math.max(0, input.minScore));
  if (input.mode === 'hybrid' || input.mode === 'vector' || input.mode === 'keyword')
    next.mode = input.mode;
  saveSetting('rag', next);
}

export interface ChatToolCall {
  id: string;
  type?: 'function';
  function: { name: string; arguments: string };
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  /** 随消息附带的图片（data URL 或 http 地址）：只有支持图片输入的模型会用上 */
  images?: string[];
  tool_calls?: ChatToolCall[];
  tool_call_id?: string;
  name?: string;
}

export interface ToolCallDelta {
  index: number;
  id?: string;
  name?: string;
  arguments?: string;
}

export interface TokenUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
}

/**
 * 会话级模型路由：传入模型名时优先在「已启用」的服务里按模型名匹配；
 * 匹配不到（如模型名拼错或服务已停用）则回退默认服务，并把模型名换成默认服务的对话模型，
 * 避免把 A 家的模型名发到 B 家的接口。
 */
export function resolveLlmTarget(model?: string): { row: ProviderRow; chatModel: string } {
  const matched = model ? findEnabledProviderByChatModel(model) : undefined;
  if (matched) return { row: matched, chatModel: matched.chat_model };
  const row = getDefaultProviderRow();
  return { row, chatModel: row.chat_model };
}

function keyOf(row: ProviderRow): { baseUrl: string; apiKey: string } {
  const apiKey = decryptSecret(row.api_key_enc || '');
  if (!apiKey) {
    throw new HttpError(400, `模型服务「${row.name}」尚未配置 API Key，请先前往“设置”页面填写`);
  }
  return { baseUrl: row.base_url.replace(/\/+$/, ''), apiKey };
}

/** 一次调用需要的全部参数：地址、密钥、模型名与默认采样设置 */
export interface ChatTarget {
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
  maxTokens: number;
}

/**
 * 解析调用目标：
 * - 带 role（学习模块的六条链路）→ 只认「设置 - 模型配置」里那一行，缺配直接报「哪个用途缺什么」，不借别的用途；
 * - 带 providerId → 旧的指定服务调用（多模型对比等）；
 * - 其余（通用对话、简历、视频…）→ 会话模型名匹配，匹配不到退回内部兜底服务。
 */
function resolveTarget(opts?: {
  role?: ModelRole;
  providerId?: string;
  model?: string;
}): ChatTarget {
  if (opts?.role) {
    const target = requireRoleTarget(opts.role);
    return {
      baseUrl: target.baseUrl,
      apiKey: target.apiKey,
      model: target.model,
      temperature: target.temperature,
      maxTokens: target.maxTokens,
    };
  }
  const provider = opts?.providerId ? getProviderRow(opts.providerId) : undefined;
  if (opts?.providerId && !provider) throw new HttpError(404, '模型服务不存在');
  const target = provider ? { row: provider, chatModel: provider.chat_model } : resolveLlmTarget(opts?.model);
  const { baseUrl, apiKey } = keyOf(target.row);
  return {
    baseUrl,
    apiKey,
    model: target.chatModel,
    temperature: target.row.temperature,
    maxTokens: target.row.max_tokens,
  };
}

/** 带图片的消息按 OpenAI 多模态数组形态发送，纯文本保持字符串形态（老网关更兼容） */
function toApiMessage(message: ChatMessage): Record<string, unknown> {
  const base: Record<string, unknown> = { role: message.role, content: message.content };
  if (message.tool_calls) base.tool_calls = message.tool_calls;
  if (message.tool_call_id) base.tool_call_id = message.tool_call_id;
  if (message.name) base.name = message.name;
  const images = (message.images || []).filter((url) => url.startsWith('data:') || url.startsWith('http'));
  if (!images.length) return base;
  return {
    ...base,
    content: [
      { type: 'text', text: message.content },
      ...images.map((url) => ({ type: 'image_url', image_url: { url } })),
    ],
  };
}

async function readError(res: Response): Promise<string> {
  const text = await res.text().catch(() => '');
  try {
    const json = JSON.parse(text);
    return json?.error?.message || json?.message || text.slice(0, 500);
  } catch {
    return text.slice(0, 500) || `HTTP ${res.status}`;
  }
}

/** 额度/限流类错误要直接告诉用户该做什么，而不是把网关的英文 JSON 抛到界面上。 */
function friendlyProviderError(status: number, message: string): string {
  const detail = (message || '').trim();
  if (status === 429 || /quota|rate.?limit|exceeded|too many requests|insufficient/i.test(detail)) {
    return `模型服务额度或限速已触发（${detail.slice(0, 120) || 'HTTP 429'}）。请等待额度重置后重试，或在「设置 - 模型服务」里启用其他已配置的服务。`;
  }
  return `模型服务返回错误${status ? `（HTTP ${status}）` : ''}：${detail.slice(0, 200) || '无返回内容'}`;
}

/**
 * 「思考模式」开关映射成各家网关的参数：GLM/智谱系用 thinking.type，
 * Qwen/DashScope 用 enable_thinking。不认识的网关不传，避免未知参数被拒。
 * 同一个网关（如 scnet）可能同时挂 Qwen 和 GLM，模型名比域名更能说明用哪个参数：
 * 实测在 scnet 上给 Qwen4-Max 发 thinking.type 不生效（照样长篇思考），必须发 enable_thinking。
 */
function thinkingParams(baseUrl: string, chatModel: string, thinking?: boolean): Record<string, unknown> {
  if (thinking === undefined) return {};
  const host = baseUrl.toLowerCase();
  const model = chatModel.toLowerCase();
  if (/qwen/.test(model) || /dashscope/.test(host)) {
    return { enable_thinking: Boolean(thinking) };
  }
  if (/glm/.test(model) || /bigmodel\.cn|zhipu|scnet\.cn/.test(host)) {
    return { thinking: { type: thinking ? 'enabled' : 'disabled' } };
  }
  return {};
}

export async function* streamChat(
  messages: ChatMessage[],
  opts?: {
    model?: string;
    providerId?: string;
    /** 学习模块的用途：按「设置 - 模型配置」那一行调用，缺配直接报错不借其他用途 */
    role?: ModelRole;
    temperature?: number;
    maxTokens?: number;
    signal?: AbortSignal;
    tools?: unknown[];
    /** 思考模式：false=让支持的推理模型跳过思考，直接出正文 */
    thinking?: boolean;
  },
): AsyncGenerator<{
  delta?: string;
  reasoning?: string;
  finishReason?: string;
  toolCalls?: ToolCallDelta[];
  usage?: TokenUsage;
}> {
  const target = resolveTarget(opts);
  const { baseUrl, apiKey } = target;
  const extra = thinkingParams(baseUrl, target.model, opts?.thinking);
  const body = {
    model: target.model,
    messages: messages.map(toApiMessage),
    temperature: opts?.temperature ?? target.temperature,
    max_tokens: opts?.maxTokens ?? target.maxTokens,
    stream: true,
    stream_options: { include_usage: true },
    ...(opts?.tools?.length ? { tools: opts.tools, tool_choice: 'auto' } : {}),
    ...extra,
  };

  const call = (payload: object) =>
    fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        Accept: 'text/event-stream',
      },
      body: JSON.stringify(payload),
      signal: opts?.signal,
    });

  let res = await call(body);
  // 个别网关不认识思考参数会直接 400，去掉后按默认行为重试一次
  if (!res.ok && res.status === 400 && Object.keys(extra).length) {
    const { thinking, enable_thinking, ...rest } = body as Record<string, unknown>;
    void thinking;
    void enable_thinking;
    res = await call(rest);
  }
  if (!res.ok || !res.body) {
    throw new HttpError(res.status === 429 ? 429 : 502, friendlyProviderError(res.status, await readError(res)));
  }

  // 部分网关（如智谱 open.bigmodel.cn）出错时仍返回 200 + JSON 错误体。
  // 若响应不是 SSE 流，读取错误信息直接抛出，避免静默空流被误报为"输出长度不足"。
  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('text/event-stream')) {
    const text = await res.text().catch(() => '');
    let msg = text.slice(0, 300) || `HTTP ${res.status}`;
    try {
      const json = JSON.parse(text);
      msg = json?.error?.message || json?.msg || json?.message || msg;
    } catch {
      // keep raw text
    }
    throw new HttpError(res.status === 429 ? 429 : 502, friendlyProviderError(res.status, msg));
  }

  let terminal = false;
  for await (const data of readSse(res.body)) {
    if (data === '[DONE]') { terminal = true; break; }
    let json: any;
    try { json = JSON.parse(data); }
    catch { throw new HttpError(502, '模型服务返回了无效的流式数据'); }
    if (json.error) throw new HttpError(502, friendlyProviderError(0, json.error.message || '未知错误'));
    if (json?.choices?.[0]?.finish_reason) terminal = true;
          const choice = json?.choices?.[0];
          const delta: string | undefined = choice?.delta?.content;
          // 推理型模型会先输出思考过程（reasoning_content），正文要等思考结束后才有
          const reasoning: string | undefined = choice?.delta?.reasoning_content;
          if (json?.usage) {
            yield {
              usage: {
                prompt_tokens: json.usage.prompt_tokens || 0,
                completion_tokens: json.usage.completion_tokens || 0,
                total_tokens: json.usage.total_tokens || 0,
              },
            };
          }
          const toolCalls = choice?.delta?.tool_calls;
          if (Array.isArray(toolCalls) && toolCalls.length) {
            yield {
              toolCalls: toolCalls.map((call, index) => ({
                index: typeof call?.index === 'number' ? call.index : index,
                id: typeof call?.id === 'string' ? call.id : undefined,
                name: typeof call?.function?.name === 'string' ? call.function.name : undefined,
                arguments:
                  typeof call?.function?.arguments === 'string'
                    ? call.function.arguments
                    : undefined,
              })),
            };
          }
          if (reasoning) yield { reasoning };
          if (choice?.finish_reason) yield { finishReason: choice.finish_reason };
          if (delta) yield { delta };
  }
  if (!terminal && !opts?.signal?.aborted) throw new HttpError(502, '模型响应中断，请重新生成以获取完整回答');
}

/**
 * 非流式补全，用于简历分析这类需要一次性拿到完整结构化的场景。
 * 部分代理不支持 response_format，遇到 400 时自动去掉后重试一次。
 */
export async function completeChat(
  messages: ChatMessage[],
  opts?: {
    json?: boolean;
    maxTokens?: number;
    temperature?: number;
    model?: string;
    providerId?: string;
    /** 学习模块的用途：按用途表那一行调用 */
    role?: ModelRole;
    thinking?: boolean;
    signal?: AbortSignal;
    kind?: string;
  },
): Promise<{ content: string; promptTokens: number; completionTokens: number; finishReason: string }> {
  const target = resolveTarget(opts);
  const { baseUrl, apiKey } = target;
  const useJson = Boolean(opts?.json);
  const extra = thinkingParams(baseUrl, target.model, opts?.thinking);

  const buildBody = (json: boolean, withThinking: boolean) => ({
    model: target.model,
    messages: messages.map(toApiMessage),
    temperature: opts?.temperature ?? target.temperature,
    max_tokens: opts?.maxTokens ?? target.maxTokens,
    stream: false,
    ...(json ? { response_format: { type: 'json_object' } } : {}),
    ...(withThinking ? extra : {}),
  });

  const call = (json: boolean, withThinking: boolean) =>
    fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(buildBody(json, withThinking)),
      signal: opts?.signal ? AbortSignal.any([opts.signal, AbortSignal.timeout(180_000)]) : AbortSignal.timeout(180_000),
    });

  let res = await call(useJson, true);
  // 代理不支持的字段会返回 400。先只丢 response_format、保住关思考参数（thinking:false 能显著省 token）；
  // 若仍 400 说明是思考参数本身不被接受，再把两者都去掉重试。
  if (!res.ok && res.status === 400 && useJson) {
    res = await call(false, true);
  }
  if (!res.ok && res.status === 400 && Object.keys(extra).length) {
    res = await call(false, false);
  }
  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).slice(0, 300);
    let message = detail;
    try {
      const parsed = JSON.parse(detail);
      message = parsed?.error?.message || parsed?.message || detail;
    } catch {
      // keep raw text
    }
    throw new HttpError(res.status === 429 ? 429 : 502, friendlyProviderError(res.status, message));
  }

  const json = (await res.json().catch(() => null)) as {
    choices?: { message?: { content?: string }; finish_reason?: string }[];
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  } | null;

  if (!json || !json.choices?.length) throw new HttpError(502, '模型服务没有返回有效回答，请检查配置或服务额度');
  const choice = json?.choices?.[0];
  const content = choice?.message?.content || '';
  const promptTokens =
    json?.usage?.prompt_tokens ??
    Math.max(1, Math.round(messages.map((m) => m.content).join('\n').length / 2.5));
  const completionTokens =
    json?.usage?.completion_tokens ?? Math.max(0, Math.round(content.length / 2.5));

  logUsage({
    kind: opts?.kind || 'completion',
    model: target.model,
    usage: {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: promptTokens + completionTokens,
    },
    conversationId: null,
  });

  return { content, promptTokens, completionTokens, finishReason: choice?.finish_reason || '' };
}

/**
 * 关闭「思考模式」的结构化补全：推理型模型的思考过程会吃掉输出长度，
 * 长 JSON（练习题、分镜脚本）极易被截断，这里统一关思考 + 截断后放大重试。
 */
export async function completeThinkingOff(
  messages: ChatMessage[],
  opts: {
    json?: boolean;
    temperature?: number;
    maxTokens: number;
    model?: string;
    providerId?: string;
    role?: ModelRole;
    kind?: string;
    signal?: AbortSignal;
  },
): Promise<string> {
  let result = await completeChat(messages, { ...opts, thinking: false });
  if (result.finishReason === 'length') {
    result = await completeChat(messages, {
      ...opts,
      maxTokens: Math.min(16000, Math.round(opts.maxTokens * 2)),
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

/** 从模型输出里挖出 JSON：兼容 ```json 围栏、前后解释文字与数组返回 */
export function parseJsonReply(text: string): unknown {
  let source = (text || '').trim();
  const fence = source.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) source = fence[1].trim();
  const starts = [source.indexOf('{'), source.indexOf('[')].filter((i) => i >= 0);
  const ends = [source.lastIndexOf('}'), source.lastIndexOf(']')];
  const start = starts.length ? Math.min(...starts) : -1;
  const end = Math.max(...ends);
  if (start === -1 || end <= start) throw new HttpError(502, '模型返回格式异常：没有可解析的 JSON');
  try {
    return JSON.parse(source.slice(start, end + 1));
  } catch {
    throw new HttpError(502, '模型返回格式异常：JSON 解析失败，请重试');
  }
}

/** 请求 + 解析一步到位，供练习生成、知识扩展、视频分镜等结构化任务复用 */
export async function completeJson(
  messages: ChatMessage[],
  opts: {
    temperature?: number;
    maxTokens: number;
    model?: string;
    providerId?: string;
    role?: ModelRole;
    kind?: string;
    signal?: AbortSignal;
  },
): Promise<unknown> {
  const content = await completeThinkingOff(messages, { ...opts, json: true });
  return parseJsonReply(content);
}

/** 向量调用目标：优先「设置 - 模型配置」里的「资料向量化」那一行，没配全才退回旧默认服务。 */
export function resolveEmbedTarget(): { baseUrl: string; apiKey: string; model: string } {
  const role = roleTarget('embed');
  if (role) return { baseUrl: role.baseUrl, apiKey: role.apiKey, model: role.model };
  const settings = getLlmSettings();
  if (!settings.embeddingModel) {
    throw new HttpError(
      400,
      '尚未配置向量化模型。到「设置 - 模型配置」的「资料向量化」一行填接口地址、API Key 和模型名；没配时讲解与出题自动退回关键词检索，不影响使用。',
    );
  }
  const baseUrl = (settings.embedBaseUrl || settings.baseUrl).replace(/\/+$/, '');
  const apiKey = decryptSecret(settings.embedApiKeyEnc) || decryptSecret(settings.apiKeyEnc);
  if (!apiKey)
    throw new HttpError(400, '尚未配置 API Key（对话或 Embedding），请先前往“设置”页面填写');
  return { baseUrl, apiKey, model: settings.embeddingModel };
}

export async function embedTexts(texts: string[]): Promise<number[][]> {
  const { baseUrl, apiKey, model } = resolveEmbedTarget();
  const out: number[][] = [];

  // 不同服务商对单次 input 条数限制不同（例如 5 条），失败时对半拆分重试
  const callBatch = async (batch: string[]): Promise<number[][]> => {
    const res = await fetch(`${baseUrl}/embeddings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model, input: batch }),
      signal: AbortSignal.timeout(120_000),
    });
    if (!res.ok) {
      const message = `向量化失败(${res.status})：${await readError(res)}`;
      const err = new HttpError(502, message) as HttpError & { status?: number };
      err.status = res.status;
      throw err;
    }
    const json = (await res.json()) as {
      data: { embedding: number[] }[];
      usage?: { prompt_tokens?: number; total_tokens?: number };
    };
    const vectors = json.data.map((d) => d.embedding);
    if (vectors.length !== batch.length) throw new HttpError(502, '向量化返回数量不匹配');
    // 记录向量模型消耗（部分服务不返回 usage，则无法统计）
    const tokens = json.usage?.prompt_tokens ?? json.usage?.total_tokens ?? 0;
    if (tokens > 0) {
      logUsage({
        kind: 'embedding',
        model,
        usage: { prompt_tokens: tokens, completion_tokens: 0, total_tokens: tokens },
      });
    }
    return vectors;
  };

  const embedBatch = async (batch: string[]): Promise<number[][]> => {
    try {
      return await callBatch(batch);
    } catch (err) {
      const status = (err as HttpError & { status?: number }).status;
      const tooMany = status === 400 || status === 413 || status === 422;
      if (batch.length > 1 && tooMany) {
        const mid = Math.ceil(batch.length / 2);
        return [
          ...(await embedBatch(batch.slice(0, mid))),
          ...(await embedBatch(batch.slice(mid))),
        ];
      }
      throw err;
    }
  };

  for (let i = 0; i < texts.length; i += 32) {
    out.push(...(await embedBatch(texts.slice(i, i + 32))));
  }

  return out.map((v) => {
    const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
    return v.map((x) => x / norm);
  });
}

export async function testEmbeddingModel(): Promise<string> {
  const started = Date.now();
  const [vec] = await embedTexts(['连接测试']);
  if (!vec) throw new HttpError(502, '向量化未返回结果');
  return `向量化正常，维度 ${vec.length}，耗时 ${Date.now() - started} ms`;
}

/**
 * 指定模型服务的向量测试：向量端点/密钥留空时回退到该服务自身的 base_url 与 key。
 * 卡片上的「能向量化」标签以此为准，避免只看全局默认服务。
 */
export async function testProviderEmbedding(providerId: string): Promise<string> {
  const row = getProviderRow(providerId);
  if (!row) throw new HttpError(404, '模型服务不存在');
  const model = (row.embedding_model || '').trim();
  if (!model) throw new HttpError(400, '该服务尚未填写 Embedding 模型');
  const baseUrl = (row.embed_base_url || row.base_url || '').replace(/\/+$/, '');
  const apiKey = decryptSecret(row.embed_api_key_enc || '') || decryptSecret(row.api_key_enc || '');
  if (!baseUrl || !apiKey) throw new HttpError(400, '该服务尚未配置向量端点或 API Key');
  const started = Date.now();
  const res = await fetch(`${baseUrl}/embeddings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ model, input: ['连接测试'] }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new HttpError(502, `向量化失败(${res.status})：${friendlyProviderError(res.status, await readError(res))}`);
  const json = (await res.json()) as { data?: { embedding: number[] }[] };
  const vec = json.data?.[0]?.embedding;
  if (!Array.isArray(vec) || !vec.length) throw new HttpError(502, '向量化未返回结果');
  return `${model} 向量化正常，维度 ${vec.length}，耗时 ${Date.now() - started} ms`;
}

export async function listModels(): Promise<string[]> {
  const { baseUrl, apiKey } = keyOf(getDefaultProviderRow());
  const res = await fetch(`${baseUrl}/models`, {
    headers: { Authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new HttpError(502, `获取模型列表失败：${await readError(res)}`);
  const json = (await res.json()) as { data?: { id: string }[] };
  return (json.data || []).map((m) => m.id).sort();
}

/** 按模型服务 id 拉取该服务支持的全部模型 */
export async function listModelsForProvider(providerId: string): Promise<string[]> {
  const row = getProviderRow(providerId);
  if (!row) throw new HttpError(404, '模型服务不存在');
  const apiKey = decryptSecret(row.api_key_enc || '');
  if (!apiKey) throw new HttpError(400, '该服务尚未配置 API Key');
  const baseUrl = row.base_url.replace(/\/+$/, '');
  const res = await fetch(`${baseUrl}/models`, {
    headers: { Authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new HttpError(502, `获取模型列表失败：${await readError(res)}`);
  const json = (await res.json()) as { data?: { id: string }[] };
  return (json.data || []).map((m) => m.id).sort();
}

export async function testChatModel(providerId?: string): Promise<string> {
  const settings = getLlmSettings();
  let reply = '';
  for await (const evt of streamChat([{ role: 'user', content: '请回复：OK' }], {
    maxTokens: 256,
    temperature: 0,
    providerId,
    thinking: false,
    signal: AbortSignal.timeout(30000),
  })) {
    if (evt.delta) reply += evt.delta;
  }
  if (!reply.trim()) throw new HttpError(502, '连接建立但模型未返回正文，请检查模型名与输出长度');
  return `${providerId ? getProviderRow(providerId)?.chat_model : settings.chatModel} 连接成功：${reply.trim().slice(0, 40)}`;
}

/**
 * 64×64 纯白 PNG（132 字节）：试跑「拍照认题」的占位图。
 * 只验证「这个模型接不接受图片输入」，不代表识别质量——这正是旧版最容易骗人的地方：
 * 服务测速通过（能对话）不代表图片用途能用。
 */
const TEST_IMAGE =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAS0lEQVR42u3PMQ0AAAwDoPo33UrYvQQckD4XAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAYHLAMpT0sIcNbcEAAAAAElFTkSuQmCC';

export interface RoleTestResult {
  ok: boolean;
  ms: number;
  message: string;
  error: string;
}

/**
 * 按用途真调用一次：对话发两个字、图片发一张空白 PNG、向量发一个词、语音合成一句「测试」。
 * 结果写回 model_roles，界面上的「可用 / 试跑失败」就是这个状态的体现。
 */
export async function runRoleTest(role: ModelRole): Promise<RoleTestResult> {
  const def = roleDef(role);
  // 缺配直接抛错（不进试跑记录）：状态应继续显示「未配置」，而不是「试跑失败」
  const target = requireRoleTarget(role);
  const started = Date.now();
  try {
    const result =
      def.kind === 'embed'
        ? await testEmbedRole(target)
        : def.kind === 'tts'
          ? await testTtsRole(target)
          : await testChatRole(role, def.kind === 'vision');
    const ms = Date.now() - started;
    recordRoleTest(role, { ok: true, ms, error: '' });
    return { ok: true, ms, message: result, error: '' };
  } catch (err) {
    const ms = Date.now() - started;
    const error = err instanceof Error ? err.message : String(err);
    recordRoleTest(role, { ok: false, ms, error });
    return { ok: false, ms, message: '', error };
  }
}

async function testChatRole(role: ModelRole, vision: boolean): Promise<string> {
  const messages: ChatMessage[] = vision
    ? [{ role: 'user', content: '图中有任何文字就原样写出来；没有文字就只回答两个字：无', images: [TEST_IMAGE] }]
    : [{ role: 'user', content: '请只回复两个字：正常' }];
  let reply = '';
  for await (const evt of streamChat(messages, {
    role,
    maxTokens: vision ? 128 : 64,
    temperature: 0,
    thinking: false,
    signal: AbortSignal.timeout(45_000),
  })) {
    if (evt.delta) reply += evt.delta;
    if (reply.length > 200) break;
  }
  if (!reply.trim()) throw new Error('连接建立但模型没有返回正文，请检查模型名与输出长度');
  return `连接成功：${reply.trim().slice(0, 30)}`;
}

async function testEmbedRole(target: { baseUrl: string; apiKey: string; model: string }): Promise<string> {
  const res = await fetch(`${target.baseUrl}/embeddings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${target.apiKey}` },
    body: JSON.stringify({ model: target.model, input: ['连接测试'] }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(friendlyProviderError(res.status, await readError(res)));
  const json = (await res.json().catch(() => null)) as { data?: { embedding: number[] }[] } | null;
  const vec = json?.data?.[0]?.embedding;
  if (!Array.isArray(vec) || !vec.length) throw new Error('向量接口没有返回结果，请确认这是 Embedding 模型而不是对话模型');
  return `向量化正常，维度 ${vec.length}`;
}

async function testTtsRole(target: {
  baseUrl: string;
  apiKey: string;
  model: string;
  voice: string;
}): Promise<string> {
  const res = await fetch(`${target.baseUrl}/audio/speech`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${target.apiKey}` },
    body: JSON.stringify({
      model: target.model,
      voice: target.voice || 'alloy',
      input: '测试',
      response_format: 'mp3',
      speed: 1,
    }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(friendlyProviderError(res.status, await readError(res)));
  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length < 200 || buffer.subarray(0, 1).toString() === '{') {
    throw new Error('接口返回的不是音频，请确认这个模型支持 /audio/speech');
  }
  return `语音合成正常，${(buffer.length / 1024).toFixed(1)} KB`;
}

/** 拉某一行用途自己地址的模型列表（取消模型池后，这里只认那一行） */
export async function listRoleModels(role: ModelRole): Promise<string[]> {
  const row = requireRoleTarget(role);
  const res = await fetch(`${row.baseUrl}/models`, {
    headers: { Authorization: `Bearer ${row.apiKey}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new HttpError(502, `获取模型列表失败：${await readError(res)}`);
  const json = (await res.json()) as { data?: { id: string }[] };
  return (json.data || []).map((m) => m.id).sort();
}

export function logUsage(params: {
  kind: string;
  model: string;
  usage: TokenUsage;
  conversationId?: string | null;
}): void {
  db.prepare(
    `INSERT INTO usage_logs (kind, model, prompt_tokens, completion_tokens, total_tokens, conversation_id)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    params.kind,
    params.model,
    params.usage.prompt_tokens,
    params.usage.completion_tokens,
    params.usage.total_tokens,
    params.conversationId || null,
  );
}
