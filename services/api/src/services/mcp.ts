import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { db } from '../db';
import { HttpError } from '../http';
import { decryptSecret } from '../crypto';
import type { SkillRow } from './skills';

export type McpTransport = 'http' | 'sse' | 'stdio';

export interface McpConfig {
  description: string;
  transport: McpTransport;
  url: string;
  command: string;
  args: string[];
  /** 技能正文（管理员写的提示词，挂载后注入对话） */
  prompt: string;
}

export interface McpSecret {
  token: string;
  env: Record<string, string>;
}

export interface McpToolInfo {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

/** 单个工具的中文使用说明（由模型根据工具定义生成） */
export interface McpToolDocItem {
  name: string;
  usage: string;
  params: { name: string; desc: string }[];
  question: string;
  args: Record<string, unknown>;
}

export interface McpToolDoc {
  /** 对应的工具指纹（名称+描述），工具清单变化后文档自动失效 */
  hash: string;
  generatedAt?: string;
  items: McpToolDocItem[];
}

const CONNECT_TIMEOUT_MS = 20_000;
// 本地 stdio 首次运行可能要下载依赖（如 npx 安装），给足启动时间
const STDIO_CONNECT_TIMEOUT_MS = 180_000;
const CALL_TIMEOUT_MS = 90_000;
const IDLE_MS = 3 * 60_000;
const MAX_RESULT = 20_000;

interface CachedConnection {
  client: Client;
  lastUsed: number;
}

const connections = new Map<string, CachedConnection>();

export function parseMcpConfig(row: SkillRow): McpConfig {
  let raw: Record<string, unknown> = {};
  try {
    raw = JSON.parse(row.config) as Record<string, unknown>;
  } catch {
    raw = {};
  }
  const transport =
    raw.transport === 'stdio' || raw.transport === 'sse' ? raw.transport : 'http';
  return {
    description: typeof raw.description === 'string' ? raw.description : '',
    transport,
    url: typeof raw.url === 'string' ? raw.url : '',
    command: typeof raw.command === 'string' ? raw.command : '',
    args: Array.isArray(raw.args)
      ? raw.args.filter((item): item is string => typeof item === 'string')
      : [],
    prompt: typeof raw.prompt === 'string' ? raw.prompt : '',
  };
}

export function parseMcpSecret(row: SkillRow): McpSecret {
  if (!row.secret_enc) return { token: '', env: {} };
  try {
    const parsed = JSON.parse(decryptSecret(row.secret_enc)) as Record<string, unknown>;
    const env: Record<string, string> = {};
    if (parsed.env && typeof parsed.env === 'object') {
      for (const [key, value] of Object.entries(parsed.env as Record<string, unknown>)) {
        if (typeof value === 'string') env[key] = value;
      }
    }
    return { token: typeof parsed.token === 'string' ? parsed.token : '', env };
  } catch {
    return { token: '', env: {} };
  }
}

/** 上次成功发现的工具清单（持久缓存，技能中心不用每次点测试才能看到工具） */
export function parseMcpTools(row: SkillRow): McpToolInfo[] {
  let raw: Record<string, unknown> = {};
  try {
    raw = JSON.parse(row.config) as Record<string, unknown>;
  } catch {
    return [];
  }
  if (!Array.isArray(raw.tools)) return [];
  return raw.tools
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    .slice(0, 100)
    .map((item, index) => ({
      name: typeof item.name === 'string' ? item.name : `tool_${index}`,
      description: typeof item.description === 'string' ? item.description : '',
      inputSchema:
        item.inputSchema && typeof item.inputSchema === 'object'
          ? (item.inputSchema as Record<string, unknown>)
          : { type: 'object', properties: {} },
    }));
}

async function cacheMcpTools(row: SkillRow, tools: McpToolInfo[]): Promise<void> {
  const prev = parseMcpTools(row);
  if (JSON.stringify(prev) === JSON.stringify(tools)) return;
  let cfg: Record<string, unknown> = {};
  try {
    cfg = JSON.parse(row.config || '{}') as Record<string, unknown>;
  } catch {
    cfg = {};
  }
  cfg.tools = tools;
  db.prepare("UPDATE skills SET config = ?, updated_at = datetime('now') WHERE id = ?").run(
    JSON.stringify(cfg),
    row.id,
  );
}

export function parseMcpToolsDoc(row: SkillRow): McpToolDoc | null {
  let raw: Record<string, unknown> = {};
  try {
    raw = JSON.parse(row.config) as Record<string, unknown>;
  } catch {
    return null;
  }
  const doc = raw.toolsDoc as Record<string, unknown> | undefined;
  if (!doc || typeof doc !== 'object' || typeof doc.hash !== 'string') return null;
  if (!Array.isArray(doc.items)) return null;
  const items: McpToolDocItem[] = [];
  for (const item of doc.items) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    if (typeof record.name !== 'string') continue;
    items.push({
      name: record.name,
      usage: typeof record.usage === 'string' ? record.usage : '',
      params: Array.isArray(record.params)
        ? (record.params as unknown[])
            .filter((p): p is Record<string, unknown> => Boolean(p) && typeof p === 'object')
            .map((p) => ({
              name: typeof p.name === 'string' ? p.name : '',
              desc: typeof p.desc === 'string' ? p.desc : '',
            }))
            .filter((p) => p.name)
            .slice(0, 20)
        : [],
      question: typeof record.question === 'string' ? record.question : '',
      args: record.args && typeof record.args === 'object' ? (record.args as Record<string, unknown>) : {},
    });
  }
  if (!items.length) return null;
  return { hash: doc.hash, generatedAt: typeof doc.generatedAt === 'string' ? doc.generatedAt : undefined, items };
}

export function cacheMcpToolsDoc(row: SkillRow, doc: McpToolDoc): void {
  let cfg: Record<string, unknown> = {};
  try {
    cfg = JSON.parse(row.config || '{}') as Record<string, unknown>;
  } catch {
    cfg = {};
  }
  cfg.toolsDoc = doc;
  db.prepare("UPDATE skills SET config = ?, updated_at = datetime('now') WHERE id = ?").run(
    JSON.stringify(cfg),
    row.id,
  );
}

/** 工具清单指纹：与前端用同一算法，判断缓存的中文说明是否仍然适用 */
export function mcpToolsFingerprint(tools: McpToolInfo[]): string {
  let hash = 5381;
  const text = tools.map((tool) => `${tool.name}|${tool.description}`).join('\n');
  for (let i = 0; i < text.length; i += 1) {
    hash = ((hash * 33) ^ text.charCodeAt(i)) >>> 0;
  }
  return hash.toString(16);
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new HttpError(504, message)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function buildTransport(cfg: McpConfig, secret: McpSecret) {
  if (cfg.transport === 'stdio') {
    if (!cfg.command.trim()) throw new HttpError(400, '本地 MCP 需要填写启动命令，例如 npx');
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (typeof value === 'string') env[key] = value;
    }
    Object.assign(env, secret.env);
    return new StdioClientTransport({
      command: cfg.command.trim(),
      args: cfg.args,
      env,
      stderr: 'pipe',
    });
  }
  if (!cfg.url.trim()) throw new HttpError(400, '远程 MCP 需要填写服务地址');
  let url: URL;
  try {
    url = new URL(cfg.url.trim());
  } catch {
    throw new HttpError(400, 'MCP 服务地址不是合法的 URL');
  }
  const headers: Record<string, string> = {};
  if (secret.token) headers.Authorization = `Bearer ${secret.token}`;
  if (cfg.transport === 'sse') {
    return new SSEClientTransport(url, { requestInit: { headers } });
  }
  return new StreamableHTTPClientTransport(url, { requestInit: { headers } });
}

async function openConnection(row: SkillRow): Promise<CachedConnection> {
  const cfg = parseMcpConfig(row);
  const secret = parseMcpSecret(row);
  const client = new Client({ name: 'aihub', version: '1.0.0' }, { capabilities: {} });
  const timeout = cfg.transport === 'stdio' ? STDIO_CONNECT_TIMEOUT_MS : CONNECT_TIMEOUT_MS;
  try {
    await withTimeout(
      // SDK 默认请求超时 60 秒，本地 stdio 首次安装依赖会超过，这里显式放开
      client.connect(buildTransport(cfg, secret), { timeout }),
      timeout,
      `连接 MCP 服务超时（${Math.round(timeout / 1000)} 秒）`,
    );
  } catch (err) {
    await client.close().catch(() => undefined);
    if (err instanceof HttpError) throw err;
    throw new HttpError(
      502,
      `连接 MCP 服务失败：${err instanceof Error ? err.message : '未知错误'}`,
    );
  }
  const conn = { client, lastUsed: Date.now() };
  connections.set(row.id, conn);
  return conn;
}

async function getConnection(row: SkillRow): Promise<CachedConnection> {
  const cached = connections.get(row.id);
  if (cached) {
    cached.lastUsed = Date.now();
    return cached;
  }
  return openConnection(row);
}

async function dropConnection(skillId: string): Promise<void> {
  const conn = connections.get(skillId);
  connections.delete(skillId);
  if (conn) await conn.client.close().catch(() => undefined);
}

export function closeAllMcpConnections(): void {
  for (const [id, conn] of connections) {
    connections.delete(id);
    void conn.client.close().catch(() => undefined);
  }
}

setInterval(() => {
  const now = Date.now();
  for (const [id, conn] of connections) {
    if (now - conn.lastUsed > IDLE_MS) {
      connections.delete(id);
      void conn.client.close().catch(() => undefined);
    }
  }
}, 60_000).unref();

/** Cancel this run's wait without cancelling another run's shared connection. */
async function abortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) { void promise.catch(() => undefined); throw signal.reason || new Error('已停止'); }
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason || new Error('已停止'));
    signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

export async function listMcpTools(row: SkillRow, signal?: AbortSignal): Promise<McpToolInfo[]> {
  const conn = await abortable(getConnection(row), signal);
  const cfg = parseMcpConfig(row);
  const timeout = cfg.transport === 'stdio' ? STDIO_CONNECT_TIMEOUT_MS : CONNECT_TIMEOUT_MS;
  try {
    const result = await withTimeout(
      conn.client.listTools(undefined, { timeout, signal }),
      timeout,
      '获取 MCP 工具列表超时',
    );
    const tools = (result.tools || []).map((tool, index) => ({
      name: tool.name,
      description: tool.description || '',
      inputSchema:
        tool.inputSchema && typeof tool.inputSchema === 'object'
          ? (tool.inputSchema as Record<string, unknown>)
          : { type: 'object', properties: {} },
    }));
    // 写入缓存失败不影响本次发现结果
    await cacheMcpTools(row, tools).catch(() => undefined);
    return tools;
  } catch (err) {
    await dropConnection(row.id);
    if (err instanceof HttpError) throw err;
    throw new HttpError(
      502,
      `获取 MCP 工具列表失败：${err instanceof Error ? err.message : '未知错误'}`,
    );
  }
}

function stringifyResult(result: unknown): string {
  const content = (result as { content?: unknown[] })?.content;
  if (Array.isArray(content)) {
    const parts = content.map((item) => {
      const block = item as { type?: string; text?: string; data?: string; mimeType?: string };
      if (block.type === 'text' && typeof block.text === 'string') return block.text;
      if (block.type === 'image') return `[图片 ${block.mimeType || ''}]`.trim();
      if (block.type === 'resource') return JSON.stringify(block).slice(0, 2000);
      return JSON.stringify(block).slice(0, 2000);
    });
    return parts.join('\n').trim();
  }
  return JSON.stringify(result).slice(0, MAX_RESULT);
}

export async function callMcpTool(
  row: SkillRow,
  toolName: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<{ output: string; isError: boolean; durationMs: number }> {
  const started = Date.now();
  const conn = await abortable(getConnection(row), signal);
  try {
    const result = (await withTimeout(
      conn.client.callTool({ name: toolName, arguments: args }, undefined, {
        timeout: CALL_TIMEOUT_MS, signal,
      }),
      CALL_TIMEOUT_MS,
      `工具执行超时（${CALL_TIMEOUT_MS / 1000} 秒）`,
    )) as { content?: unknown[]; isError?: boolean };
    const output = stringifyResult(result).slice(0, MAX_RESULT);
    return {
      output: output || '（工具没有返回文本内容）',
      isError: Boolean(result.isError),
      durationMs: Date.now() - started,
    };
  } catch (err) {
    await dropConnection(row.id);
    throw err instanceof HttpError
      ? err
      : new HttpError(
          502,
          `工具执行失败：${err instanceof Error ? err.message : '未知错误'}`,
        );
  }
}
