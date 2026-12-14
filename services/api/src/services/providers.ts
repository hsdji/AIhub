import { rootDb as db, getSetting, newId } from '../db';
import { decryptSecret, encryptSecret, maskSecret } from '../crypto';
import { HttpError } from '../http';

/** providers 表原始行（snake_case），仅在服务内部使用。 */
export interface ProviderRow {
  id: string;
  name: string;
  base_url: string;
  api_key_enc: string | null;
  embed_base_url: string | null;
  embed_api_key_enc: string | null;
  chat_model: string;
  embedding_model: string | null;
  temperature: number;
  max_tokens: number;
  context_messages: number;
  system_prompt: string | null;
  is_active: number;
  enabled: number;
  is_default: number;
  category: string;
  description: string;
  last_test_at: string;
  last_test_ms: number;
  last_test_ok: number;
  last_test_error: string;
  created_at: string;
  updated_at: string;
}

/** 最近一次连通性测试结果，卡片和详情页直接展示，不必重新发请求。 */
export interface ProviderTestInfo {
  at: string;
  ms: number;
  ok: boolean;
  error: string;
}

/** 对外返回的模型服务摘要，不含任何明文密钥。 */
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
  category: string;
  description: string;
  /** 能对话 / 能向量化，卡片上据此打能力标签，避免用户把纯向量服务当对话服务用 */
  canChat: boolean;
  canEmbed: boolean;
  lastTest: ProviderTestInfo | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProviderInput {
  name?: string;
  baseUrl?: string;
  apiKey?: string;
  chatModel?: string;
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

/**
 * 历史全局配置的默认值，迁移时作为兜底。
 * llm.ts 中的 DEFAULT_LLM 复用这份数据，避免两处默认值漂移。
 */
export const DEFAULT_LLM_VALUES = {
  baseUrl: 'https://api.openai.com/v1',
  apiKeyEnc: '',
  chatModel: 'gpt-4o-mini',
  embeddingModel: 'text-embedding-3-small',
  embedBaseUrl: '',
  embedApiKeyEnc: '',
  temperature: 0.7,
  maxTokens: 2048,
  systemPrompt:
    '你是一个严谨、友善的中文 AI 助手。回答要条理清晰，必要时使用 Markdown。若提供了知识库片段，请优先依据片段回答，并在末尾注明引用的编号；片段中没有的信息请明确说明。',
  contextMessages: 16,
};

/** settings 表里 'llm' 的历史结构，字段可能缺失。 */
interface LegacyLlmSettings {
  baseUrl?: string;
  apiKeyEnc?: string;
  embedBaseUrl?: string;
  embedApiKeyEnc?: string;
  chatModel?: string;
  embeddingModel?: string;
  temperature?: number;
  maxTokens?: number;
  contextMessages?: number;
  systemPrompt?: string;
}

function normalizeUrl(value: string): string {
  return value.trim().replace(/\/+$/, '');
}

/** 空字符串统一存为 NULL，读取时再归一成空字符串。 */
function optionalTrim(value?: string | null): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function optionalUrl(value?: string | null): string | null {
  const trimmed = optionalTrim(value);
  return trimmed ? normalizeUrl(trimmed) : null;
}

/** 多行文本保留原样，仅在为空时存 NULL。 */
function nullableText(value?: string | null): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  return value;
}

function clampTemperature(value?: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : 0.7;
  return Math.min(2, Math.max(0, n));
}

function clampMaxTokens(value?: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : 2048;
  return Math.min(32000, Math.max(64, Math.round(n)));
}

function clampContextMessages(value?: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : 12;
  return Math.min(100, Math.max(2, Math.round(n)));
}

/** 默认服务：is_default=1 且启用，数据异常时退回第一条启用的服务。 */
function findDefaultRow(): ProviderRow | undefined {
  return (
    db
      .prepare(
        'SELECT * FROM providers WHERE is_default = 1 AND enabled = 1 ORDER BY updated_at DESC, rowid DESC LIMIT 1',
      )
      .get() as ProviderRow | undefined
  ) ||
  (db
    .prepare('SELECT * FROM providers WHERE enabled = 1 ORDER BY created_at ASC, rowid ASC LIMIT 1')
    .get() as ProviderRow | undefined);
}

function findLatestRow(): ProviderRow | undefined {
  return db
    .prepare('SELECT * FROM providers ORDER BY created_at DESC, rowid DESC LIMIT 1')
    .get() as ProviderRow | undefined;
}

function countProviders(): number {
  const row = db.prepare('SELECT COUNT(*) AS n FROM providers').get() as { n: number };
  return row.n;
}

/**
 * 首次启动迁移：providers 为空时，把 settings 里旧的全局 llm 配置复制成一条记录。
 * 从未保存过配置时，用默认值建一条，保证至少有一个启用的服务。
 */
function seedProvidersIfEmpty(): void {
  if (countProviders() > 0) return;

  const legacy = getSetting<LegacyLlmSettings>('llm', DEFAULT_LLM_VALUES);
  const baseUrl = optionalUrl(legacy.baseUrl) || DEFAULT_LLM_VALUES.baseUrl;
  const chatModel = optionalTrim(legacy.chatModel) || DEFAULT_LLM_VALUES.chatModel;

  db.prepare(
    `INSERT INTO providers (id, name, base_url, api_key_enc, embed_base_url, embed_api_key_enc,
       chat_model, embedding_model, temperature, max_tokens, context_messages, system_prompt, is_active, enabled, is_default)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 1)`,
  ).run(
    newId(),
    '默认服务',
    baseUrl,
    optionalTrim(legacy.apiKeyEnc),
    optionalUrl(legacy.embedBaseUrl),
    optionalTrim(legacy.embedApiKeyEnc),
    chatModel,
    optionalTrim(legacy.embeddingModel),
    clampTemperature(legacy.temperature),
    clampMaxTokens(legacy.maxTokens),
    clampContextMessages(legacy.contextMessages),
    nullableText(legacy.systemPrompt),
  );
}

// 模块加载即执行，保证路由被 import 之前 providers 表已有至少一条记录
seedProvidersIfEmpty();

function toSummary(row: ProviderRow): ProviderSummary {
  const apiKey = decryptSecret(row.api_key_enc || '');
  const embedKey = decryptSecret(row.embed_api_key_enc || '');
  const testOk = row.last_test_ok === 1;
  return {
    id: row.id,
    name: row.name,
    baseUrl: row.base_url,
    chatModel: row.chat_model,
    embeddingModel: row.embedding_model || '',
    embedBaseUrl: row.embed_base_url || '',
    hasApiKey: Boolean(apiKey),
    apiKeyMasked: maskSecret(apiKey),
    hasEmbedApiKey: Boolean(embedKey),
    embedApiKeyMasked: maskSecret(embedKey),
    temperature: row.temperature,
    maxTokens: row.max_tokens,
    contextMessages: row.context_messages,
    systemPrompt: row.system_prompt || '',
    enabled: row.enabled === 1,
    isDefault: row.is_default === 1,
    category: row.category || '',
    description: row.description || '',
    canChat: Boolean(apiKey && row.chat_model),
    canEmbed: Boolean(embedKey && row.embedding_model),
    lastTest:
      row.last_test_ok === -1 && !row.last_test_at
        ? null
        : {
            at: row.last_test_at || '',
            ms: row.last_test_ms || 0,
            ok: testOk,
            error: row.last_test_error || '',
          },
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listProviders(): ProviderSummary[] {
  const rows = db
    .prepare('SELECT * FROM providers ORDER BY created_at ASC, rowid ASC')
    .all() as ProviderRow[];
  return rows.map(toSummary);
}

export function getProviderRow(id: string): ProviderRow | undefined {
  return db.prepare('SELECT * FROM providers WHERE id = ?').get(id) as ProviderRow | undefined;
}

export function getProvider(id: string): ProviderSummary {
  const row = getProviderRow(id);
  if (!row) throw new HttpError(404, '模型服务不存在');
  return toSummary(row);
}

/** 当前默认的服务；数据异常时退回最新一条，保证非空。 */
export function getDefaultProviderRow(): ProviderRow {
  const row = findDefaultRow() || findLatestRow();
  if (row) return row;
  // 理论上不可达（模块加载时已确保至少一条），兜底再尝试一次迁移
  seedProvidersIfEmpty();
  const seeded = findLatestRow();
  if (!seeded) throw new HttpError(500, '模型服务尚未初始化');
  return seeded;
}

/** 会话级模型路由：按模型名（忽略大小写）在「已启用」的服务里匹配。 */
export function findEnabledProviderByChatModel(model: string): ProviderRow | undefined {
  const key = model.trim().toLowerCase();
  if (!key) return undefined;
  return db
    .prepare(
      `SELECT * FROM providers
        WHERE enabled = 1 AND lower(chat_model) = ?
        ORDER BY is_default DESC, created_at ASC, rowid ASC LIMIT 1`,
    )
    .get(key) as ProviderRow | undefined;
}

/**
 * 当前 Embedding 配置的签名：默认服务 id + 向量端点 + 向量模型。
 * 文档落向量时记录该签名；签名变化说明新旧向量不可比，需要重建索引。
 */
export function currentEmbedSignature(): string {
  const row = getDefaultProviderRow();
  if (!row.embedding_model || !row.api_key_enc) return '';
  return `${row.id}|${row.embed_base_url || row.base_url}|${row.embedding_model}`;
}

/** 真的能调向量接口：模型与可解密的密钥都存在（签名本身不校验密钥能否解密） */
export function embeddingReady(): boolean {
  const row = getDefaultProviderRow();
  if (!row.embedding_model) return false;
  return Boolean(decryptSecret(row.embed_api_key_enc || '') || decryptSecret(row.api_key_enc || ''));
}

export interface ProviderOption {
  id: string;
  name: string;
  chatModel: string;
  isDefault: boolean;
}

/** 会话模型选择器用的轻量列表：只含已启用服务，不含任何密钥信息。 */
export function listEnabledProviderOptions(): ProviderOption[] {
  const rows = db
    .prepare(
      `SELECT id, name, chat_model, is_default FROM providers
        WHERE enabled = 1 ORDER BY is_default DESC, created_at ASC, rowid ASC`,
    )
    .all() as { id: string; name: string; chat_model: string; is_default: number }[];
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    chatModel: row.chat_model,
    isDefault: row.is_default === 1,
  }));
}

export function createProvider(input: ProviderInput): ProviderSummary {
  const name = (input.name || '').trim();
  const baseUrl = normalizeUrl(input.baseUrl || '');
  const chatModel = (input.chatModel || '').trim();
  if (!name) throw new HttpError(400, '服务名称不能为空');
  if (!baseUrl) throw new HttpError(400, 'Base URL 不能为空');
  if (!chatModel) throw new HttpError(400, '对话模型不能为空');

  const id = newId();
  // 第一条服务自动启用并设为默认；新建服务不会挤掉已有默认
  const enabled = countProviders() === 0 || input.enabled !== false;
  const becomesDefault = countProviders() === 0;
  const apiKey =
    typeof input.apiKey === 'string' && input.apiKey.trim() && input.apiKey !== '__clear__'
      ? encryptSecret(input.apiKey.trim())
      : null;
  const embedApiKey =
    typeof input.embedApiKey === 'string' &&
    input.embedApiKey.trim() &&
    input.embedApiKey !== '__clear__'
      ? encryptSecret(input.embedApiKey.trim())
      : null;

  db.prepare(
    `INSERT INTO providers (id, name, base_url, api_key_enc, embed_base_url, embed_api_key_enc,
       chat_model, embedding_model, temperature, max_tokens, context_messages, system_prompt, enabled, is_default,
       category, description)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    name,
    baseUrl,
    apiKey,
    optionalUrl(input.embedBaseUrl),
    embedApiKey,
    chatModel,
    optionalTrim(input.embeddingModel),
    clampTemperature(input.temperature),
    clampMaxTokens(input.maxTokens),
    clampContextMessages(input.contextMessages),
    nullableText(input.systemPrompt),
    enabled ? 1 : 0,
    becomesDefault ? 1 : 0,
    (input.category || '').trim().slice(0, 20),
    (input.description || '').trim().slice(0, 300),
  );

  return getProvider(id);
}

export function updateProvider(id: string, input: ProviderInput): ProviderSummary {
  const row = getProviderRow(id);
  if (!row) throw new HttpError(404, '模型服务不存在');

  const sets: string[] = [];
  const params: unknown[] = [];

  if (typeof input.name === 'string') {
    const name = input.name.trim();
    if (!name) throw new HttpError(400, '服务名称不能为空');
    sets.push('name = ?');
    params.push(name);
  }
  if (typeof input.baseUrl === 'string') {
    const baseUrl = normalizeUrl(input.baseUrl);
    if (!baseUrl) throw new HttpError(400, 'Base URL 不能为空');
    sets.push('base_url = ?');
    params.push(baseUrl);
  }
  if (typeof input.chatModel === 'string') {
    const chatModel = input.chatModel.trim();
    if (!chatModel) throw new HttpError(400, '对话模型不能为空');
    sets.push('chat_model = ?');
    params.push(chatModel);
  }
  if (typeof input.embeddingModel === 'string') {
    sets.push('embedding_model = ?');
    params.push(optionalTrim(input.embeddingModel));
  }
  if (typeof input.embedBaseUrl === 'string') {
    sets.push('embed_base_url = ?');
    params.push(optionalUrl(input.embedBaseUrl));
  }
  if (typeof input.temperature === 'number') {
    sets.push('temperature = ?');
    params.push(clampTemperature(input.temperature));
  }
  if (typeof input.maxTokens === 'number') {
    sets.push('max_tokens = ?');
    params.push(clampMaxTokens(input.maxTokens));
  }
  if (typeof input.contextMessages === 'number') {
    sets.push('context_messages = ?');
    params.push(clampContextMessages(input.contextMessages));
  }
  if (typeof input.systemPrompt === 'string') {
    sets.push('system_prompt = ?');
    params.push(nullableText(input.systemPrompt));
  }
  // apiKey：'__clear__' 清空，非空字符串重新加密，未传或空串保持原值
  if (typeof input.apiKey === 'string') {
    if (input.apiKey === '__clear__') {
      sets.push('api_key_enc = ?');
      params.push(null);
    } else if (input.apiKey.trim()) {
      sets.push('api_key_enc = ?');
      params.push(encryptSecret(input.apiKey.trim()));
    }
  }
  if (typeof input.embedApiKey === 'string') {
    if (input.embedApiKey === '__clear__') {
      sets.push('embed_api_key_enc = ?');
      params.push(null);
    } else if (input.embedApiKey.trim()) {
      sets.push('embed_api_key_enc = ?');
      params.push(encryptSecret(input.embedApiKey.trim()));
    }
  }

  if (input.enabled === true || input.enabled === false) {
    sets.push('enabled = ?');
    params.push(input.enabled ? 1 : 0);
  }
  if (typeof input.category === 'string') {
    sets.push('category = ?');
    params.push(input.category.trim().slice(0, 20));
  }
  if (typeof input.description === 'string') {
    sets.push('description = ?');
    params.push(input.description.trim().slice(0, 300));
  }

  sets.push("updated_at = datetime('now')");
  db.prepare(`UPDATE providers SET ${sets.join(', ')} WHERE id = ?`).run(...params, id);

  return getProvider(id);
}

/** 启用/停用单个服务；停用默认服务时自动把默认转移给第一条启用的服务。 */
export function setProviderEnabled(id: string, enabled: boolean): void {
  const row = getProviderRow(id);
  if (!row) throw new HttpError(404, '模型服务不存在');
  if (row.enabled === (enabled ? 1 : 0)) return;
  db.transaction(() => {
    db.prepare('UPDATE providers SET enabled = ?, updated_at = datetime(\'now\') WHERE id = ?').run(
      enabled ? 1 : 0,
      id,
    );
    if (!enabled && row.is_default === 1) {
      db.prepare(
        "UPDATE providers SET is_default = 1, updated_at = datetime('now') WHERE rowid = (SELECT rowid FROM providers WHERE enabled = 1 ORDER BY created_at ASC, rowid ASC LIMIT 1)",
      ).run();
    }
  })();
}

/** 设置默认服务（用于向量化与未指定模型时的兜底），目标服务必须处于启用状态。 */
export function setDefaultProvider(id: string): void {
  const row = getProviderRow(id);
  if (!row) throw new HttpError(404, '模型服务不存在');
  if (row.enabled !== 1) throw new HttpError(400, '请先启用该服务，再设为默认');
  db.transaction(() => {
    db.prepare('UPDATE providers SET is_default = 0').run();
    db.prepare("UPDATE providers SET is_default = 1, updated_at = datetime('now') WHERE id = ?").run(id);
  })();
}

export function deleteProvider(id: string): void {
  const row = getProviderRow(id);
  if (!row) throw new HttpError(404, '模型服务不存在');
  if (countProviders() <= 1) throw new HttpError(400, '至少保留一个模型服务');
  db.transaction(() => {
    db.prepare('DELETE FROM providers WHERE id = ?').run(id);
    if (row.is_default === 1) {
      db.prepare(
        "UPDATE providers SET is_default = 1, updated_at = datetime('now') WHERE rowid = (SELECT rowid FROM providers WHERE enabled = 1 ORDER BY created_at ASC, rowid ASC LIMIT 1)",
      ).run();
    }
  })();
}

/** 连通性测试结果落库，卡片直接展示「多久前测过、耗时、失败原因」 */
export function recordProviderTest(id: string, result: { ok: boolean; ms: number; error?: string }): void {
  db.prepare(
    `UPDATE providers SET last_test_at = datetime('now'), last_test_ms = ?, last_test_ok = ?,
       last_test_error = ?, updated_at = datetime('now') WHERE id = ?`,
  ).run(Math.max(0, Math.round(result.ms)), result.ok ? 1 : 0, (result.error || '').slice(0, 300), id);
}

const PROVIDER_CATEGORY_KEY = 'provider_categories';
const CATEGORY_MAX = 30;

/** 手工维护的服务分类标签（和技能中心同一套机制：删标签不影响服务本身） */
export function listProviderCategories(): string[] {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(PROVIDER_CATEGORY_KEY) as
    | { value: string }
    | undefined;
  if (!row) return [];
  try {
    const parsed = JSON.parse(row.value);
    return (Array.isArray(parsed) ? parsed : [])
      .filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
      .map((item) => item.trim().slice(0, 20))
      .slice(0, CATEGORY_MAX);
  } catch {
    return [];
  }
}

export function saveProviderCategories(list: string[]): string[] {
  const clean = Array.from(
    new Set(list.map((item) => item.trim().slice(0, 20)).filter(Boolean)),
  ).slice(0, CATEGORY_MAX);
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(PROVIDER_CATEGORY_KEY, JSON.stringify(clean));
  return clean;
}

export function providerCategoriesInUse(): string[] {
  return (
    db.prepare("SELECT DISTINCT category FROM providers WHERE category <> ''").all() as {
      category: string;
    }[]
  ).map((row) => row.category);
}

/** 合并「已保存的标签」和「服务上实际存在的标签」，供筛选条渲染 */
export function allProviderCategories(): string[] {
  return Array.from(new Set([...listProviderCategories(), ...providerCategoriesInUse()]));
}
