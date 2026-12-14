import { Client } from 'ssh2';
import { db } from '../db';
import { HttpError } from '../http';
import { decryptSecret } from '../crypto';
import { parseMcpConfig, parseMcpTools, parseMcpToolsDoc } from './mcp';

export interface SkillRow {
  id: string;
  name: string;
  type: string;
  enabled: number;
  category: string;
  config: string;
  secret_enc: string;
  created_at: string;
  updated_at: string;
}

export interface TerminalConfig {
  host: string;
  port: number;
  username: string;
  /** 技能正文（管理员写的提示词，决策与回答时遵循） */
  prompt: string;
}

export interface PdfConfig {
  description: string;
  /** 技能正文（管理员写的提示词，挂载后注入对话） */
  prompt: string;
}

export type SkillType = 'terminal' | 'pdf' | 'mcp';

export interface ExecResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  durationMs: number;
}

const MAX_OUTPUT = 20_000;
const EXEC_TIMEOUT_MS = 30_000;

export function getSkill(id: string): SkillRow {
  const row = db.prepare('SELECT * FROM skills WHERE id = ?').get(id) as SkillRow | undefined;
  if (!row) throw new HttpError(404, '技能不存在');
  return row;
}

export function parseTerminalConfig(row: SkillRow): TerminalConfig {
  let raw: Record<string, unknown> = {};
  try {
    raw = JSON.parse(row.config) as Record<string, unknown>;
  } catch {
    raw = {};
  }
  return {
    host: typeof raw.host === 'string' ? raw.host : '',
    port: typeof raw.port === 'number' ? raw.port : 22,
    username: typeof raw.username === 'string' ? raw.username : 'root',
    prompt: typeof raw.prompt === 'string' ? raw.prompt : '',
  };
}

export function parsePdfConfig(row: SkillRow): PdfConfig {
  let raw: Record<string, unknown> = {};
  try {
    raw = JSON.parse(row.config) as Record<string, unknown>;
  } catch {
    raw = {};
  }
  return {
    description: typeof raw.description === 'string' ? raw.description : '',
    prompt: typeof raw.prompt === 'string' ? raw.prompt : '',
  };
}

/** 技能正文：适用于所有类型的可选提示词（≤3000 字），挂载后注入对话 */
export function parseSkillPrompt(row: SkillRow): string {
  let raw: Record<string, unknown> = {};
  try {
    raw = JSON.parse(row.config) as Record<string, unknown>;
  } catch {
    return '';
  }
  return typeof raw.prompt === 'string' ? raw.prompt.slice(0, 3000) : '';
}

/** 技能示例：管理员填写的用法示例，既在技能中心展示，也注入对话系统提示词 */
export function parseSkillExamples(row: SkillRow): string[] {
  let raw: Record<string, unknown> = {};
  try {
    raw = JSON.parse(row.config) as Record<string, unknown>;
  } catch {
    return [];
  }
  if (!Array.isArray(raw.examples)) return [];
  return raw.examples
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 20);
}

export function toSkillSummary(row: SkillRow) {
  const cfg = parseTerminalConfig(row);
  const pdf = parsePdfConfig(row);
  const mcp = row.type === 'mcp' ? parseMcpConfig(row) : null;
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    enabled: Boolean(row.enabled),
    category: row.category || '',
    description: mcp ? mcp.description : pdf.description,
    prompt: parseSkillPrompt(row),
    examples: parseSkillExamples(row),
    tools: row.type === 'mcp' ? parseMcpTools(row) : [],
    toolsDoc: row.type === 'mcp' ? parseMcpToolsDoc(row) : null,
    transport: mcp?.transport || '',
    url: mcp?.url || '',
    command: mcp?.command || '',
    args: mcp?.args || [],
    host: cfg.host,
    port: cfg.port,
    username: cfg.username,
    hasPassword: Boolean(row.secret_enc),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listEnabledSkills(): SkillRow[] {
  return db
    .prepare('SELECT * FROM skills WHERE enabled = 1 ORDER BY created_at ASC')
    .all() as SkillRow[];
}

export function listEnabledTerminalSkills(): SkillRow[] {
  return db
    .prepare("SELECT * FROM skills WHERE enabled = 1 AND type = 'terminal' ORDER BY created_at ASC")
    .all() as SkillRow[];
}

export function listEnabledMcpSkills(): SkillRow[] {
  return db
    .prepare("SELECT * FROM skills WHERE enabled = 1 AND type = 'mcp' ORDER BY created_at ASC")
    .all() as SkillRow[];
}

// ===== 自定义技能分类（标签）=====

const CATEGORY_KEY = 'skill_categories';
const CATEGORY_MAX = 30;

/** 管理员手动维护的分类清单（存 settings），技能自身可以不属于任何分类 */
export function listSavedCategories(): string[] {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(CATEGORY_KEY) as
    | { value: string }
    | undefined;
  try {
    const parsed = JSON.parse(row?.value || '[]') as unknown;
    if (!Array.isArray(parsed)) return [];
    return Array.from(
      new Set(parsed.filter((item): item is string => typeof item === 'string' && item.trim() !== '')),
    ).slice(0, CATEGORY_MAX);
  } catch {
    return [];
  }
}

export function saveSkillCategories(list: string[]): string[] {
  const clean = Array.from(
    new Set(list.map((item) => String(item).trim().slice(0, 20)).filter(Boolean)),
  ).slice(0, CATEGORY_MAX);
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(CATEGORY_KEY, JSON.stringify(clean));
  return clean;
}

/** 技能上正在使用的分类（手动清单 + 实际使用取并集展示） */
export function categoriesInUse(): string[] {
  return (
    db.prepare("SELECT DISTINCT category FROM skills WHERE category <> ''").all() as {
      category: string;
    }[]
  )
    .map((row) => row.category)
    .filter(Boolean);
}

function truncate(text: string): string {
  if (text.length <= MAX_OUTPUT) return text;
  return `${text.slice(0, MAX_OUTPUT)}\n…输出过长，已截断`;
}

export function execOverSsh(cfg: TerminalConfig, password: string, command: string): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const client = new Client();
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      fn();
      client.end();
    };

    client.on('ready', () => {
      client.exec(command, (err, stream) => {
        if (err) {
          finish(() => reject(new HttpError(502, `执行命令失败：${err.message}`)));
          return;
        }
        let stdout = '';
        let stderr = '';
        let exitCode: number | null = null;

        stream.on('data', (chunk: Buffer) => {
          stdout += chunk.toString('utf8');
        });
        stream.stderr.on('data', (chunk: Buffer) => {
          stderr += chunk.toString('utf8');
        });
        stream.on('close', (code: number | null) => {
          exitCode = typeof code === 'number' ? code : null;
          finish(() =>
            resolve({
              stdout: truncate(stdout),
              stderr: truncate(stderr),
              exitCode,
              durationMs: Date.now() - started,
            }),
          );
        });
      });
    });

    client.on('error', (err) => {
      finish(() => reject(new HttpError(502, `SSH 连接失败：${err.message}`)));
    });

    const timer = setTimeout(() => {
      finish(() => reject(new HttpError(504, '命令执行超时（30 秒）')));
    }, EXEC_TIMEOUT_MS);
    client.on('close', () => clearTimeout(timer));

    client.connect({
      host: cfg.host,
      port: cfg.port || 22,
      username: cfg.username,
      password,
      readyTimeout: 10_000,
    });
  });
}

export async function runSkillCommand(skillId: string, command: string): Promise<ExecResult> {
  const row = getSkill(skillId);
  if (row.type !== 'terminal') throw new HttpError(400, '该技能不支持执行命令');
  if (!row.enabled) throw new HttpError(400, '该技能已停用');
  const password = decryptSecret(row.secret_enc);
  if (!password) throw new HttpError(400, '该技能未配置 SSH 密码');
  return execOverSsh(parseTerminalConfig(row), password, command);
}
