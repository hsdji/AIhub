import { z } from 'zod';
import { db as workspaceDb, rootDb } from '../db';
import { decryptSecret, encryptSecret, maskSecret } from '../crypto';
import { HttpError } from '../http';
import { getDefaultProviderRow, type ProviderRow } from './providers';

/**
 * 模型用途表：一行一个用途，每行直接填「地址 + Key + 模型」。
 * 取代旧的「模型池 / 模型服务卡片」概念——界面上不再让用户在多个服务里挑，
 * 而是按孩子学习功能的实际链路一项一项配。
 *
 * 密钥与 providers 一样只存主库，密文用同一个 APP_SECRET 加密，
 * 迁移时把旧密文原样搬过来，绝不重新生成。
 */

export type ModelRole = 'tutor' | 'practice' | 'ocr' | 'embed' | 'tts' | 'parent';
export type RoleKind = 'chat' | 'vision' | 'embed' | 'tts';

export interface RoleRow {
  role: string;
  base_url: string;
  api_key_enc: string;
  model: string;
  voice: string;
  temperature: number;
  max_tokens: number;
  last_test_at: string;
  last_test_ms: number;
  last_test_ok: number;
  last_test_error: string;
  updated_at: string;
}

export interface RoleDef {
  id: ModelRole;
  name: string;
  kind: RoleKind;
  desc: string;
  why: string;
  /** 这一项没配时功能怎么走退路，界面上如实写出来 */
  degrade: string;
  placeholder: string;
}

export const ROLE_DEFS: RoleDef[] = [
  {
    id: 'tutor',
    name: '作业讲题',
    kind: 'chat',
    desc: '孩子拍题、提问时的流式讲解，最常用',
    why: '建议用响应快、中文稳的对话模型。讲解是一句一句出给孩子的，慢一点孩子就等着发呆了。',
    degrade: '',
    placeholder: 'qwen-plus',
  },
  {
    id: 'practice',
    name: '出题与解析',
    kind: 'chat',
    desc: '按单元进度出题、写解析，要求返回结构完整的 JSON',
    why: '出题必须出成完整 JSON，太弱的模型会写成半截。这里已经把「思考模式」关掉，避免思考吃掉输出长度。',
    degrade: '',
    placeholder: 'glm-4-flash',
  },
  {
    id: 'ocr',
    name: '拍照认题',
    kind: 'vision',
    desc: '直接看作业原图解题，也用于独立识别文字，须支持图片输入。',
    why: '服务能对话不代表这个用途能用，它要的是图片输入。填带 vision 的模型名（如 qwen-vl-plus）。',
    degrade: '拍照讲题会尝试作业讲题模型，独立识别退回本机 OCR。',
    placeholder: 'qwen-vl-plus',
  },
  {
    id: 'embed',
    name: '资料向量化',
    kind: 'embed',
    desc: '把教材切成向量，讲解和出题才找得准',
    why: '向量用途没有温度、最大输出这些参数，所以这里不显示。换了向量模型必须重建向量。',
    degrade: '没配：讲解与出题退回关键词检索，不坏，只是找得不准',
    placeholder: 'BAAI/bge-m3',
  },
  {
    id: 'tts',
    name: '课文朗读 · 听写读音',
    kind: 'tts',
    desc: '听写时读词、讲解时朗读，可选',
    why: '不配也能用（走浏览器自带语音），配了专用音色会明显好听一些。',
    degrade: '没配：用浏览器语音',
    placeholder: 'cosyvoice-1 / tts-1',
  },
  {
    id: 'parent',
    name: '家长侧问答与报告',
    kind: 'chat',
    desc: '家长问「这周该怎么练」、报告里的建议文字',
    why: '这一路可以容忍慢一点，用便宜的大模型也行；和讲题分开配，就能给孩子单独留一个又快又温柔的。',
    degrade: '',
    placeholder: 'qwen-plus',
  },
];

export const ROLE_IDS = ROLE_DEFS.map((def) => def.id);
const ROLE_DEF_MAP = new Map(ROLE_DEFS.map((def) => [def.id as string, def]));

export function roleDef(role: string): RoleDef {
  const def = ROLE_DEF_MAP.get(role);
  if (!def) throw new HttpError(400, '没有这个模型用途');
  return def;
}

/** 掌握度阈值与口径：报告、单元进度、出题范围共用同一组常量，避免两处漂移 */
export const MASTERY_MASTERED_AT = 85;
export const MASTERY_WEAK_BELOW = 60;
/** 掌握度取样窗口：最近多少题、每道未订正错题扣多少个百分点 */
export const MASTERY_SAMPLE_SIZE = 20;
export const MASTERY_UNRESOLVED_PENALTY = 2;

function normalizeUrl(value: string): string {
  return value.trim().replace(/\/+$/, '');
}

/** 建表后即保证 6 个用途都有行；第一次遇到空行时从旧「默认模型服务」搬运一份配置。 */
export function ensureRoleRows(): void {
  const missing = ROLE_IDS.filter((id) => !rootDb.prepare('SELECT 1 FROM model_roles WHERE role = ?').get(id));
  if (!missing.length) return;
  const legacy = providerFallbackRow();
  const insert = rootDb.prepare(
    `INSERT INTO model_roles (role, base_url, api_key_enc, model, voice, temperature, max_tokens)
     VALUES (?, ?, ?, ?, '', ?, ?)`,
  );
  rootDb.transaction(() => {
    missing.forEach((role) => {
      let baseUrl = legacy?.base_url || '';
      let keyEnc = legacy?.api_key_enc || '';
      let model = '';
      let temperature = legacy?.temperature ?? 0.7;
      let maxTokens = legacy?.max_tokens ?? 2048;
      if (role === 'embed') {
        baseUrl = legacy?.embed_base_url || legacy?.base_url || '';
        keyEnc = legacy?.embed_api_key_enc || legacy?.api_key_enc || '';
        model = legacy?.embedding_model || '';
      } else if (role === 'ocr' || role === 'tts') {
        // 地址与 Key 可以沿用，但模型名各家不同，留空让用户自己填，避免「看着像配好其实跑不通」
        model = '';
      } else {
        model = legacy?.chat_model || '';
      }
      insert.run(role, baseUrl, keyEnc, model, temperature, maxTokens);
    });
  })();
}

/** 旧数据兜底：providers 可能一条都没有，取默认服务，退一步取任意一条启用服务。 */
function providerFallbackRow(): ProviderRow | undefined {
  try {
    return getDefaultProviderRow();
  } catch {
    return undefined;
  }
}

ensureRoleRows();

export function getRoleRow(role: string): RoleRow | undefined {
  return rootDb.prepare('SELECT * FROM model_roles WHERE role = ?').get(role) as RoleRow | undefined;
}

function roleRowOr404(role: string): RoleRow {
  ensureRoleRows();
  const row = getRoleRow(role);
  if (!row) throw new HttpError(404, '模型用途不存在');
  roleDef(role);
  return row;
}

export interface RoleTarget {
  baseUrl: string;
  apiKey: string;
  model: string;
  voice: string;
  temperature: number;
  maxTokens: number;
}

/** 用途是否真的能调用：地址、模型名、可解密的 Key 三者齐备。 */
export function roleTarget(role: ModelRole): RoleTarget | undefined {
  const row = getRoleRow(role);
  if (!row) return undefined;
  const model = (row.model || '').trim();
  const baseUrl = (row.base_url || '').trim();
  if (!model || !baseUrl) return undefined;
  const apiKey = decryptSecret(row.api_key_enc || '');
  if (!apiKey) return undefined;
  return {
    baseUrl: normalizeUrl(baseUrl),
    apiKey,
    model,
    voice: row.voice || '',
    temperature: row.temperature,
    maxTokens: row.max_tokens,
  };
}

/** 取用途配置，缺配时抛出「哪个用途缺什么」，让界面能说清为什么不能用。 */
export function requireRoleTarget(role: ModelRole): RoleTarget {
  const target = roleTarget(role);
  if (target) return target;
  const def = roleDef(role);
  const row = getRoleRow(role);
  const missing: string[] = [];
  if (!row?.base_url) missing.push('接口地址');
  if (!row?.model) missing.push('模型名');
  if (row?.model && row?.base_url && !decryptSecret(row.api_key_enc || '')) missing.push('API Key');
  throw new HttpError(
    400,
    `「${def.name}」还没配置好（缺 ${missing.join('、') || '必填项'}）。请到「设置 - 模型配置」填这一行；${def.degrade || '配好后功能立即生效，无需重启。'}`,
  );
}

export type RoleState = 'ok' | 'err' | 'warn' | 'saved' | 'off';

export interface RoleView {
  role: ModelRole;
  name: string;
  kind: RoleKind;
  desc: string;
  why: string;
  degrade: string;
  placeholder: string;
  baseUrl: string;
  model: string;
  voice: string;
  temperature: number;
  maxTokens: number;
  hasApiKey: boolean;
  apiKeyMasked: string;
  configured: boolean;
  /** 配置改动后尚未试跑 = saved；试跑失败 = err；向量待重建 = warn */
  state: RoleState;
  stateLabel: string;
  lastTest: { at: string; ms: number; ok: boolean; error: string } | null;
  /** 仅向量用途：换模型后有多少文档的向量和新模型不可比 */
  pendingReindex: number;
  updatedAt: string;
}

function stateOf(row: RoleRow, def: RoleDef): { state: RoleState; label: string } {
  const configured = Boolean(row.base_url && row.model && decryptSecret(row.api_key_enc || ''));
  if (!configured) return { state: 'off', label: '未配置' };
  if (row.last_test_ok === 0) return { state: 'err', label: '试跑失败' };
  if (row.last_test_ok === -1) return { state: 'saved', label: '已保存 · 未试跑' };
  if (def.kind === 'embed' && pendingReindexCount() > 0) {
    return { state: 'warn', label: '可用 · 待重建' };
  }
  return { state: 'ok', label: '可用' };
}

/** 有多少文档的向量签名和当前向量配置不一致（只查当前工作区，设置页是管理员视角） */
export function pendingReindexCount(): number {
  try {
    const row = workspaceDb
      .prepare(
        "SELECT COUNT(*) AS n FROM documents WHERE chunk_count > 0 AND media_kind = '' AND (embed_sig = '' OR embed_sig <> ?)",
      )
      .get(currentEmbedSignature()) as { n: number };
    return row.n || 0;
  } catch {
    return 0;
  }
}

function toView(row: RoleRow): RoleView {
  const def = roleDef(row.role);
  const apiKey = decryptSecret(row.api_key_enc || '');
  const state = stateOf(row, def);
  return {
    role: def.id,
    name: def.name,
    kind: def.kind,
    desc: def.desc,
    why: def.why,
    degrade: def.degrade,
    placeholder: def.placeholder,
    baseUrl: row.base_url,
    model: row.model,
    voice: row.voice,
    temperature: row.temperature,
    maxTokens: row.max_tokens,
    hasApiKey: Boolean(apiKey),
    apiKeyMasked: maskSecret(apiKey),
    configured: state.state !== 'off',
    state: state.state,
    stateLabel: state.label,
    lastTest:
      row.last_test_ok === -1 && !row.last_test_at
        ? null
        : {
            at: row.last_test_at || '',
            ms: row.last_test_ms || 0,
            ok: row.last_test_ok === 1,
            error: row.last_test_error || '',
          },
    pendingReindex: def.kind === 'embed' && state.state !== 'off' ? pendingReindexCount() : 0,
    updatedAt: row.updated_at,
  };
}

export function listRoles(): RoleView[] {
  ensureRoleRows();
  const rows = rootDb.prepare('SELECT * FROM model_roles').all() as RoleRow[];
  return ROLE_IDS.map((id) => rows.find((row) => row.role === id)).filter(
    (row): row is RoleRow => Boolean(row),
  ).map(toView);
}

export interface RoleInput {
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  voice?: string;
  temperature?: number;
  maxTokens?: number;
}

/** 保存一项用途：Key 留空不改、'__clear__' 清除；配置一旦变化就退回「未试跑」。 */
export function updateRole(role: ModelRole, input: RoleInput): RoleView {
  const row = roleRowOr404(role);
  const sets: string[] = [];
  const params: (string | number | null)[] = [];
  let changed = false;

  if (typeof input.baseUrl === 'string') {
    const value = input.baseUrl.trim();
    if (value && !/^https?:\/\//i.test(value)) throw new HttpError(400, '接口地址要以 http:// 或 https:// 开头');
    if (value !== row.base_url) changed = true;
    sets.push('base_url = ?');
    params.push(value ? normalizeUrl(value) : '');
  }
  if (typeof input.model === 'string') {
    const value = input.model.trim().slice(0, 120);
    if (value !== row.model) changed = true;
    sets.push('model = ?');
    params.push(value);
  }
  if (typeof input.voice === 'string') {
    const value = input.voice.trim().slice(0, 60);
    if (value !== row.voice) changed = true;
    sets.push('voice = ?');
    params.push(value);
  }
  if (typeof input.apiKey === 'string') {
    if (input.apiKey === '__clear__') {
      sets.push('api_key_enc = ?');
      params.push('');
      changed = true;
    } else if (input.apiKey.trim()) {
      sets.push('api_key_enc = ?');
      params.push(encryptSecret(input.apiKey.trim()));
      changed = true;
    }
  }
  if (typeof input.temperature === 'number' && Number.isFinite(input.temperature)) {
    sets.push('temperature = ?');
    params.push(Math.min(2, Math.max(0, input.temperature)));
  }
  if (typeof input.maxTokens === 'number' && Number.isFinite(input.maxTokens)) {
    sets.push('max_tokens = ?');
    params.push(Math.min(32000, Math.max(64, Math.round(input.maxTokens))));
  }

  if (changed) {
    sets.push('last_test_ok = -1');
    sets.push("last_test_error = ''");
  }
  if (!sets.length) return getRole(role);
  sets.push("updated_at = datetime('now')");
  rootDb.prepare(`UPDATE model_roles SET ${sets.join(', ')} WHERE role = ?`).run(...params, role);
  // 向量用途换了模型：签名变了，旧向量不可比，这里不自动重建，只由界面提示「待重建」
  return getRole(role);
}

export function getRole(role: ModelRole): RoleView {
  return toView(roleRowOr404(role));
}

/** 试跑成功后落库；state 退回「可用」。 */
export function recordRoleTest(role: string, result: { ok: boolean; ms: number; error?: string }): void {
  rootDb
    .prepare(
      `UPDATE model_roles SET last_test_at = datetime('now'), last_test_ms = ?, last_test_ok = ?,
         last_test_error = ?, updated_at = datetime('now') WHERE role = ?`,
    )
    .run(Math.max(0, Math.round(result.ms)), result.ok ? 1 : 0, (result.error || '').slice(0, 300), role);
}

/**
 * 把某个用途的地址（同类型时连模型名一起）复制到另一个用途。
 * Key 不复制，界面上会提示重新输入：各家网关的 Key 与地址是绑定的，悄悄搬过去最容易 401。
 */
export function copyRoleConfig(from: ModelRole, to: ModelRole): RoleView {
  if (from === to) throw new HttpError(400, '来源与目标不能是同一个用途');
  const source = roleRowOr404(from);
  const def = roleDef(to);
  const sourceKind = ROLE_DEF_MAP.get(source.role)?.kind;
  const sameKind = sourceKind === def.kind;
  rootDb
    .prepare(
      `UPDATE model_roles SET base_url = ?, model = ?, last_test_ok = -1, last_test_error = '',
         updated_at = datetime('now') WHERE role = ?`,
    )
    .run(source.base_url, sameKind ? source.model : '', to);
  return getRole(to);
}

/** 用途能力：儿童侧界面据此决定拍照入口、朗读按钮、向量提示是否出现 */
export function roleCapabilities() {
  ensureRoleRows();
  const tutor = Boolean(roleTarget('tutor'));
  const practice = Boolean(roleTarget('practice'));
  const visionOcr = Boolean(roleTarget('ocr'));
  const embed = Boolean(roleTarget('embed'));
  const tts = Boolean(roleTarget('tts'));
  const parent = Boolean(roleTarget('parent'));
  const fallback = providerFallbackRow();
  const hasFallback = Boolean(fallback && fallback.base_url && fallback.chat_model && decryptSecret(fallback.api_key_enc || ''));
  return {
    tutor,
    practice,
    visionOcr,
    embed,
    tts,
    parent,
    /** 讲题、出题严格按用途表走：没配就不可用，不借兜底服务，避免「看着能用其实调错地址」 */
    askReady: tutor,
    /** 出题严格按用途表走，没配就不可用（不借讲题那套，避免状态解释不清） */
    practiceReady: practice,
    /** 拍照认题：用途没配时退回本机 OCR，功能不消失，只是手写识别弱一些 */
    ocrReady: true,
    embedReady: embed,
    ttsReady: tts,
    fallbackReady: hasFallback,
    missing: ROLE_DEFS.filter((def) => (def.degrade ? false : !roleTarget(def.id))).map((def) => def.name),
  };
}

/* ------------------------- 向量用途的对外口径 ------------------------- */

/**
 * 当前向量配置签名：端点 + 模型（旧格式再带上服务 id）。
 * 用途表没配时沿用旧默认服务；两者等价时返回旧签名，
 * 否则一升级就把线上已有向量全标成「待重建」，那是假警报。
 */
export function currentEmbedSignature(): string {
  const row = providerFallbackRow();
  const legacyBase = normalizeUrl(row?.embed_base_url || row?.base_url || '');
  const legacySig =
    row && row.embedding_model && row.api_key_enc ? `${row.id}|${legacyBase}|${row.embedding_model}` : '';
  const target = roleTarget('embed');
  if (!target) return legacySig;
  if (legacySig && row?.embedding_model === target.model && legacyBase === target.baseUrl) return legacySig;
  return `${target.baseUrl}|${target.model}`;
}

/** 真的能调向量接口 */
export function embeddingReady(): boolean {
  if (roleTarget('embed')) return true;
  const row = providerFallbackRow();
  if (!row?.embedding_model) return false;
  return Boolean(decryptSecret(row.embed_api_key_enc || '') || decryptSecret(row.api_key_enc || ''));
}

/* ------------------------------ 校验 ------------------------------ */

export const roleUpdateSchema = z.object({
  baseUrl: z.string().trim().max(300).optional(),
  apiKey: z.string().max(400).optional(),
  model: z.string().trim().max(120).optional(),
  voice: z.string().trim().max(60).optional(),
  temperature: z.number().min(0).max(2).optional(),
  maxTokens: z.number().min(64).max(32000).optional(),
});
