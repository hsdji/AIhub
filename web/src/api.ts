import { readSse } from './sse';
export interface KnowledgeBase {
  id: string;
  name: string;
  description: string;
  doc_count: number;
  chunk_count: number;
  processing: number;
  created_at: string;
  updated_at: string;
}

export interface DocumentItem {
  id: string;
  title: string;
  source_type: string;
  source_name: string;
  char_count: number;
  chunk_count: number;
  status: 'pending' | 'indexing' | 'ready' | 'failed';
  error: string;
  created_at: string;
}

export interface SourceRef {
  index: number;
  kbId: string;
  kbName: string;
  docId: string;
  docTitle: string;
  chunkIdx: number;
  score: number;
  snippet: string;
  content?: string;
}

export interface ExecMeta {
  type: 'exec';
  status: 'pending' | 'running' | 'done' | 'failed' | 'cancelled';
  skillId: string;
  skillName: string;
  command: string;
  understanding?: string;
  explanation: string;
  stdout?: string;
  stderr?: string;
  exitCode?: number | null;
  durationMs?: number;
  error?: string;
}

export interface ToolCallMeta {
  id: string;
  toolName: string;
  skillName: string;
  args: Record<string, unknown>;
  output: string;
  preview: string;
  durationMs: number;
  error?: string;
}

export interface FileMeta {
  type: 'file';
  status: 'done' | 'failed';
  skillId?: string;
  skillName?: string;
  fileId: string;
  fileName: string;
  size?: number;
  error?: string;
  toolCalls?: ToolCallMeta[];
}

export interface ChatImageRef {
  id: string;
  url: string;
  name: string;
  text: string;
  warning?: string;
  status?: "uploading" | "ready" | "failed";
  error?: string;
  isFile?: boolean;
}

export interface ImagesMeta {
  type: 'images';
  images: { id: string; name?: string; text?: string; url?: string }[];
}

export interface ToolsMeta {
  type: 'tools';
  calls: ToolCallMeta[];
}

/**
 * 消息生成状态。running 由服务端在开始生成时写入、边生成边节流更新，
 * 终态为 done / stopped / failed；进程重启导致的悬挂读会话时自愈为 interrupted。
 */
export type MessageStatus = ExecMeta['status'] | 'stopped' | 'interrupted';

export type MessageMeta = (
  | ExecMeta
  | FileMeta
  | ImagesMeta
  | ToolsMeta
  | { type?: undefined }
) & {
  status?: MessageStatus;
  reasoning?: string;
  attachments?: {name:string;text?:string}[];
  /** 本条回答使用的模型（对比模式区分多路） */
  model?: string;
  /** 联网搜索来源 */
  webSources?: WebSource[];
  /** 生成过程中的告警（联网失败、额度不足等），刷新后仍可回看 */
  notices?: string[];
};

export interface WebSource {
  title: string;
  url: string;
  snippet: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  sources: SourceRef[];
  created_at: string;
  pending?: boolean;
  /** 对比模式本路使用的模型（仅本地态，落库后从 meta.model 读取） */
  laneModel?: string;
  meta?: MessageMeta | null;
  /** 流式过程中的工具调用（落库后改从 meta 读取） */
  tools?: ToolCallMeta[];
}

/** MCP 工具的完整使用说明：名称、描述和参数表（来自 inputSchema） */
export interface McpToolDetail {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

/** 单个工具的中文使用说明（模型根据工具定义生成并缓存） */
export interface McpToolDocItem {
  name: string;
  usage: string;
  params: { name: string; desc: string }[];
  question: string;
  args: Record<string, unknown>;
}

export interface McpToolDoc {
  hash: string;
  generatedAt?: string;
  items: McpToolDocItem[];
}

export interface SkillSummary {
  id: string;
  name: string;
  type: 'terminal' | 'pdf' | 'other' | string;
  enabled: boolean;
  /** 自定义分类标签，可为空 */
  category?: string;
  description?: string;
  /** 技能正文/提示词（可选，挂载后注入对话） */
  prompt?: string;
  examples?: string[];
  /** 该技能提供的工具（MCP 技能缓存最近一次发现的清单） */
  tools?: McpToolDetail[];
  /** 工具的中文使用说明（含提问示例），与 tools 清单对应 */
  toolsDoc?: McpToolDoc | null;
  transport?: 'http' | 'sse' | 'stdio' | '';
  url?: string;
  command?: string;
  args?: string[];
  host: string;
  port: number;
  username: string;
  hasPassword: boolean;
  createdAt: string;
  updatedAt: string;
}

export type RetrievalMode = 'auto' | 'hybrid' | 'vector' | 'keyword';

export interface Conversation {
  id: string;
  title: string;
  kb_ids: string[];
  model: string;
  retrievalMode?: RetrievalMode;
  skillIds?: string[];
  groupId?: string | null;
  pinned?: boolean;
  /** 孩子专属对话：所属孩子 id；普通对话为 null */
  childId?: string | null;
  /** 孩子专属对话打开时带上孩子的名字等信息 */
  child?: { id: string; name: string; grade?: string; avatar?: string; color?: string } | null;
  /** 上下文压缩：更早对话的摘要与覆盖边界（消息 rowid） */
  summary?: string;
  summaryUpto?: number;
  summaryUpdatedAt?: string;
  message_count?: number;
  last_message?: string;
  created_at: string;
  updated_at: string;
}

export interface ConversationGroup {
  id: string;
  name: string;
  conversationCount: number;
  createdAt: string;
}

export interface LlmSettings {
  baseUrl: string;
  chatModel: string;
  embeddingModel: string;
  embedBaseUrl: string;
  temperature: number;
  maxTokens: number;
  systemPrompt: string;
  contextMessages: number;
  hasApiKey: boolean;
  apiKeyMasked: string;
  hasEmbedApiKey: boolean;
  embedApiKeyMasked: string;
}

export interface ProviderTestInfo {
  at: string;
  ms: number;
  ok: boolean;
  error: string;
}

export interface ProviderSummary {
  id: string;
  name: string;
  baseUrl: string;
  chatModel: string;
  embeddingModel: string;
  embedBaseUrl: string;
  hasApiKey: boolean;
  apiKeyMasked: string;
  hasEmbedApiKey: boolean;
  embedApiKeyMasked: string;
  temperature: number;
  maxTokens: number;
  contextMessages: number;
  systemPrompt: string;
  enabled: boolean;
  isDefault: boolean;
  /** 自定义分类标签，与技能中心同一套 chip 筛选交互 */
  category?: string;
  description?: string;
  /** 能力标签：有对话模型 / 有向量模型，卡片上据此判断能不能拿来出题 */
  canChat?: boolean;
  canEmbed?: boolean;
  lastTest?: ProviderTestInfo | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProviderInput {
  name: string;
  baseUrl: string;
  apiKey?: string;
  chatModel: string;
  embeddingModel?: string;
  embedBaseUrl?: string;
  embedApiKey?: string;
  temperature?: number;
  maxTokens?: number;
  contextMessages?: number;
  systemPrompt?: string;
  enabled?: boolean;
  category?: string;
  description?: string;
}

/** 会话内模型选择器选项：仅启用的服务，不含密钥信息 */
export interface ProviderOption {
  id: string;
  name: string;
  chatModel: string;
  isDefault: boolean;
}

export interface RagSettings {
  chunkSize: number;
  chunkOverlap: number;
  topK: number;
  minScore: number;
  mode: 'hybrid' | 'vector' | 'keyword';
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

interface UsageBucket {
  tokens: number;
  prompt_tokens: number;
  completion_tokens: number;
  calls: number;
  cost: number;
}

export interface RangeUsage {
  key: string;
  label: string;
  from: string;
  to: string;
  tokens: number;
  promptTokens: number;
  completionTokens: number;
  calls: number;
  cost: number;
}

export interface SeriesPoint {
  date: string;
  tokens: number;
  promptTokens: number;
  completionTokens: number;
  messages: number;
  cost: number;
}

export interface ModelConversation {
  id: string;
  title: string;
  conversationModel: string;
  groupId: string | null;
  models: string;
  calls: number;
  conversationCount: number;
  tokens: number;
  prompt_tokens: number;
  completion_tokens: number;
  firstUsedAt: string;
  lastUsedAt: string;
  updatedAt: string;
  cost: number;
}

export interface StatsOverview {
  filters: { model: string | null; providerId?: string | null };
  granularity?: 'hour' | 'day';
  counts: {
    conversations: number;
    messages: number;
    knowledge_bases: number;
    documents: number;
    chunks: number;
  };
  today: UsageBucket;
  week: UsageBucket;
  total: UsageBucket;
  pricing: PricingSettings;
  range?: RangeUsage;
  embedding?: {
    tokens: number;
    prompt_tokens: number;
    completion_tokens: number;
    calls: number;
    cost: number;
    models: string[];
  };
  series?: SeriesPoint[];
  heatmap: { date: string; tokens: number }[];
  daily: {
    date: string;
    messages: number;
    tokens: number;
    prompt_tokens: number;
    completion_tokens: number;
    cost: number;
  }[];
  models: {
    model: string;
    calls: number;
    prompt_tokens: number;
    completion_tokens: number;
    tokens: number;
    cost: number;
  }[];
  topConversations: {
    id: string;
    title: string;
    calls: number;
    conversationCount: number;
    tokens: number;
    cost: number;
  }[];
  recent: { id: string; title: string; updated_at: string }[];
}

export interface StatsModelUsage {
  model: string;
  tokens: number;
  calls: number;
  provider?: string | null;
  providerId?: string | null;
}

export interface StatsConversationItem {
  id: string;
  title: string;
  messageCount: number;
  tokens: number;
  createdAt: string;
  updatedAt: string;
}

export interface StatsMessageItem {
  id: string;
  conversationId: string;
  conversationTitle: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  createdAt: string;
}

export interface StatsChunkItem {
  id: string;
  docId: string;
  docTitle: string;
  kbName: string;
  idx: number;
  chars: number;
  preview: string;
  createdAt: string;
}

export type ResumeStatus = 'parsed' | 'analyzed' | 'failed';

export interface ResumeSummary {
  id: string;
  title: string;
  fileName: string | null;
  status: ResumeStatus;
  score: number | null;
  hasImproved: boolean;
  hasMatch: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ResumeSuggestion {
  id: string;
  category: string;
  title: string;
  detail: string;
  example: string;
}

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
  jobDescription?:string;
  score: number;
  verdict: string;
  matched: string[];
  gaps: string[];
  keywords: string[];
  advice: string[];
  jobTitle: string;
}

/** BOSS 直聘抓取并打分后的岗位推荐 */
export interface JobRecommendation {
  id: string;
  resumeId: string;
  jobId: string;
  keyword: string;
  title: string;
  company: string;
  salary: string;
  location: string;
  experience: string;
  degree: string;
  companyScale: string;
  companyStage: string;
  companyIndustry: string;
  hrName: string;
  hrActive: string;
  tags: string[];
  description: string;
  url: string;
  score: number;
  reason: string;
  strengths: string[];
  gaps: string[];
  createdAt: string;
}

export interface BossStatus {
  hasCookie: boolean;
  updatedAt: string;
  account: string;
  cities: { label: string; code: string }[];
}

export interface ResumePreferences {revision:number;suggestionIds?:string[];market?:string;targetRole?:string;jobTitle?:string;jobDescription?:string;}
export interface ResumeDetail {
  preferences?: ResumePreferences;
  id: string;
  title: string;
  fileName: string | null;
  sourceType: string;
  rawText: string;
  analysis: ResumeAnalysis | null;
  improvedText: string | null;
  adopted: string[];
  suggestionStates?: Record<string, SuggestionState>;
  market: string | null;
  match: ResumeMatch | null;
  status: ResumeStatus;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface UsageItem {
  id: number;
  kind: string;
  model: string;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  conversation_id: string | null;
  conversation_title: string;
  created_at: string;
  cost: number;
}

/** 学习模块（错题 / 练习 / 笔记 / 知识扩展 / 动画视频）的数据契约，与 services/api 同名类型对齐 */

export type MistakeStatus = 'open' | 'reviewing' | 'mastered';

export interface Mistake {
  id: string;
  kbId: string;
  kbName: string;
  subject: string;
  topic: string;
  question: string;
  options: string[];
  studentAnswer: string;
  answer: string;
  analysis: string;
  difficulty: number;
  tags: string[];
  source: string;
  sourceRef: string;
  hasImage: boolean;
  wrongCount: number;
  reviewCount: number;
  mastery: number;
  status: MistakeStatus;
  nextReviewAt: string;
  lastReviewAt: string;
  due: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface MistakeStats {
  total: number;
  due: number;
  mastered: number;
  masteryRate: number;
  statuses: { status: MistakeStatus; count: number }[];
  subjects: { subject: string; n: number }[];
  /** 去重后的全部学科，筛选条用 */
  subjectOptions: string[];
  tags: string[];
}

export interface MistakeInput {
  kbId?: string;
  subject?: string;
  topic?: string;
  question?: string;
  options?: string[];
  studentAnswer?: string;
  answer?: string;
  analysis?: string;
  difficulty?: number;
  tags?: string[];
  source?: string;
  sourceRef?: string;
}

export type QuestionType = 'choice' | 'multi' | 'fill' | 'judge' | 'short';

export interface PracticeQuestion {
  id: string;
  setId: string;
  idx: number;
  type: QuestionType;
  stem: string;
  options: string[];
  answer: string;
  analysis: string;
  knowledge: string;
  difficulty: number;
  mistakeId: string;
  answered: string;
  /** -1 未判定 / 0 错 / 1 对 */
  isCorrect: number;
}

export interface PracticeSet {
  id: string;
  title: string;
  kbIds: string[];
  stage: string;
  focus: string;
  summary: string;
  source: string;
  questionCount: number;
  score: number;
  correctCount: number;
  answeredCount: number;
  status: string;
  error: string;
  createdAt: string;
  updatedAt: string;
  questions: PracticeQuestion[];
}

export interface PracticeStats {
  sets: number;
  questions: number;
  avgScore: number;
  byType: { type: string; label: string; count: number; answered: number; correct: number }[];
  weakKnowledge: { knowledge: string; wrong: number; n: number }[];
}

export interface GradeResult {
  score: number;
  correct: number;
  answered: number;
  total: number;
  wrong: PracticeQuestion[];
  pending: PracticeQuestion[];
  addedMistakes: number;
}

export type NoteTargetType =
  | 'knowledge'
  | 'document'
  | 'mistake'
  | 'practice'
  | 'question'
  | 'video'
  | 'extension';

export interface NoteLink {
  targetType: NoteTargetType;
  targetId: string;
  label: string;
}

export interface Note {
  id: string;
  title: string;
  content: string;
  category: string;
  tags: string[];
  source: string;
  kbId: string;
  kbName: string;
  starred: boolean;
  links: NoteLink[];
  createdAt: string;
  updatedAt: string;
}

export interface NoteInput {
  title: string;
  content?: string;
  category?: string;
  tags?: string[];
  source?: string;
  kbId?: string;
  starred?: boolean;
  links?: NoteLink[];
}

export interface WebSourceItem {
  title: string;
  url: string;
  snippet: string;
}

export interface ExtensionItem {
  id: string;
  kbId: string;
  kbName: string;
  module: string;
  stage: string;
  title: string;
  summary: string;
  content: string;
  difficulty: number;
  tags: string[];
  sources: WebSourceItem[];
  noteId: string;
  status: string;
  error: string;
  createdAt: string;
  updatedAt: string;
}

export type VideoStatus =
  | 'queued'
  | 'scripting'
  | 'illustrating'
  | 'voicing'
  | 'compositing'
  | 'ready'
  | 'failed';

export interface VideoScene {
  idx: number;
  title: string;
  narration: string;
  caption: string;
  prompt: string;
  seconds: number;
  frame: string;
  audio: string;
  hasVoice: boolean;
}

export interface VideoRecord {
  id: string;
  title: string;
  category: string;
  kbIds: string[];
  topic: string;
  style: string;
  status: VideoStatus;
  stage: string;
  progress: number;
  error: string;
  fileKey: string;
  coverKey: string;
  durationMs: number;
  width: number;
  height: number;
  sizeBytes: number;
  hasAudio: boolean;
  scenes: VideoScene[];
  transcript: string;
  viewCount: number;
  likeCount: number;
  source: string;
  externalUrl: string;
  createdAt: string;
  updatedAt: string;
}

/** 视频分类聚合：后端按已就绪的视频分组统计，chip 上要显示条数 */
export interface VideoCategory {
  name: string;
  count: number;
}

export interface VideoSettings {
  ttsProviderId: string;
  ttsModel: string;
  ttsVoice: string;
  ttsSpeed: number;
  bgmEnabled: boolean;
  bgmVolume: number;
  aspect: '9:16' | '1:1' | '16:9';
  sceneCount: number;
  sceneSeconds: number;
  burnCaptions: boolean;
  maxMinutes: number;
}

export interface VideoCapabilities {
  ffmpeg: { available: boolean; version?: string; reason?: string };
  illustration: { configured: boolean; model: string };
  tts: { configured: boolean; reason: string; providerName: string; model: string; voice: string };
  settings: VideoSettings;
}

export interface LearningOverview {
  rangeDays: number;
  mistakes: MistakeStats;
  practice: PracticeStats;
  due: { count: number; items: Mistake[] };
  recentMistakes: Mistake[];
  weakSubjects: { subject: string; n: number }[];
  weakKnowledge: { knowledge: string; wrong: number; n: number }[];
  /** kbId → 错题数 */
  countsByKb: Record<string, number>;
  notes: { total: number; recent: Note[] };
  extensions: { modules: { name: string; count: number }[]; recent: ExtensionItem[] };
  videos: { categories: VideoCategory[]; recent: VideoRecord[] };
  activity: { day: string; n: number }[];
  reviews: { day: string; n: number }[];
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, {
    credentials: 'same-origin',
    ...init,
    headers: {
      ...(init?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...(init?.headers || {}),
    },
  });
  if (!res.ok) {
    let message = `请求失败（${res.status}）`;
    try {
      const data = await res.json();
      if (data?.error) message = data.error;
    } catch {
      // ignore
    }
    if (res.status === 401) window.dispatchEvent(new Event('aihub:unauthorized'));
    throw new ApiError(res.status, message);
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  return text ? (JSON.parse(text) as T) : (undefined as T);
}

export const api = {
  get: <T>(path: string) => request<T>(path),
  post: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: 'POST', body: body instanceof FormData ? body : JSON.stringify(body ?? {}) }),
  put: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: 'PUT', body: JSON.stringify(body ?? {}) }),
  patch: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: 'PATCH', body: JSON.stringify(body ?? {}) }),
  /** 删除：需要带确认信息时（如删学科要回填学科名）传 body，后端按 JSON 解析 */
  del: <T>(path: string, body?: unknown) =>
    request<T>(path, body === undefined ? { method: 'DELETE' } : { method: 'DELETE', body: JSON.stringify(body) }),
};

/** 上传聊天图片，后端会先做 OCR 并返回识别文字 */
export async function uploadChatImage(file: File): Promise<ChatImageRef> {
  const form = new FormData();
  form.append('file', file);
  const data = await api.post<{ image: ChatImageRef }>('/chat/images', form);
  return data.image;
}

export interface AuthUser {
  id: string;
  username: string;
  isAdmin?: boolean;
}

export type StreamEvent =
  | {
      type: 'meta';
      conversationId: string;
      title: string;
      userMessageId: string;
      /** 服务端已提前落库的助手消息 id，刷新后可以接着看这条的进度 */
      assistantId: string;
    }
  | { type: 'sources'; sources: SourceRef[] }
  | { type: 'web_sources'; sources: WebSource[] }
  | { type: 'notice'; message: string }
  | { type: 'delta'; content: string }
  | { type: 'reasoning'; content?: string }
  | { type: 'replace'; content: string }
  | {
      type: 'tool';
      status: 'running' | 'done';
      id: string;
      toolName: string;
      skillName: string;
      args: Record<string, unknown>;
      preview?: string;
      output?: string;
      durationMs?: number;
      error?: string;
    }
  | { type: 'error'; message: string }
  | ({ type: 'exec'; messageId: string } & Omit<ExecMeta, 'type'>)
  | ({ type: 'file'; messageId: string } & Omit<FileMeta, 'type'>)
  | {
      type: 'done';
      conversationId: string;
      messageId: string | null;
      usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
      aborted: boolean;
      status?: MessageStatus;
    };

export async function streamChat(
  payload: {
    conversationId?: string;
    message?: string;
    kbIds: string[];
    useKnowledge: boolean;
    model?: string;
    /** 新建孩子专属对话：不传 conversationId 时由服务端按孩子建档并命名 */
    childId?: string;
    retrievalMode?: RetrievalMode;
    regenerate?: boolean;
    /** 编辑某条历史用户消息后重发 */
    editMessageId?: string;
    /** 多模型对比：本路不重复落库用户消息 */
    skipUserMessage?: boolean;
    /** 本轮开启联网搜索 */
    webSearch?: boolean;
    /** 思考模式：false=让支持的推理模型跳过思考直接回答（更快） */
    thinking?: boolean;
    skillIds?: string[];
    imageIds?: string[];
    attachments?: {name:string;text:string}[];
    execFollowUp?: string;
  },
  onEvent: (event: StreamEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  const res = await fetch('/api/chat/stream', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });

  if (!res.ok) {
    let message = `请求失败（${res.status}）`;
    try {
      const data = await res.json();
      if (data?.error) message = data.error;
    } catch {
      // ignore
    }
    if (res.status === 401) window.dispatchEvent(new Event('aihub:unauthorized'));
    throw new ApiError(res.status, message);
  }
  if (!res.body) throw new ApiError(500, '浏览器不支持流式响应');

  let completed = false;
  for await (const data of readSse(res.body)) {
    let event: StreamEvent;
    try { event = JSON.parse(data) as StreamEvent; }
    catch { throw new ApiError(502, '收到无法解析的响应，请重新打开会话查看保存的进度'); }
    // Handler failures are real errors; never swallow them as malformed JSON.
    onEvent(event);
    if (event.type === 'done') completed = true;
  }
  if (!completed && !signal.aborted) throw new ApiError(502, '连接已断开，正在恢复服务端生成进度');
}
