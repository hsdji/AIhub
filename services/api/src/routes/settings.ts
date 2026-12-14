import { Router } from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { asyncHandler } from '../http';
import { requireAdmin } from '../auth';
import {
  getGeneralSettings,
  getPricingSettings,
  getPromptItems,
  getRagSettings,
  listModels,
  listModelsForProvider,
  listRoleModels,
  publicLlmSettings,
  runRoleTest,
  testChatModel,
  testEmbeddingModel,
  testProviderEmbedding,
  updateLlmSettings,
  updateRagSettings,
  getLlmSettings,
} from '../services/llm';
import {
  allProviderCategories,
  createProvider,
  deleteProvider,
  listEnabledProviderOptions,
  listProviders,
  listProviderCategories,
  recordProviderTest,
  saveProviderCategories,
  setDefaultProvider,
  setProviderEnabled,
  updateProvider,
} from '../services/providers';
import {
  copyRoleConfig,
  getRole,
  listRoles,
  pendingReindexCount,
  roleCapabilities,
  roleUpdateSchema,
  updateRole,
  type ModelRole,
} from '../services/modelroles';
import { db, saveSetting, getSetting } from '../db';

import { chatPolicySchema, getChatPolicy } from '../services/chatPolicy';

export const settingsRouter = Router();
settingsRouter.get('/accounts', requireAdmin, (_req, res) => res.json(getSetting('accounts', { registrationEnabled: process.env.ALLOW_REGISTRATION === 'true' })));
settingsRouter.put('/accounts', requireAdmin, (req, res) => {
  const settings = z.object({ registrationEnabled: z.boolean() }).parse(req.body);
  saveSetting('accounts', settings); res.json(settings);
});

settingsRouter.get('/readiness', (_req, res) => {
  const providers = listProviders().filter(p => p.enabled);
  const documents = db.prepare("SELECT COUNT(*) AS n FROM documents WHERE status = 'ready'").get() as { n: number };
  res.json({ chatReady: providers.some(p => p.hasApiKey), providers: providers.length, documents: documents.n });
});
settingsRouter.get('/chat-policy', (_req, res) => res.json(getChatPolicy()));
settingsRouter.put('/chat-policy', requireAdmin, (req, res) => {
  const policy = chatPolicySchema.parse(req.body);
  saveSetting('chatPolicy', policy);
  res.json(policy);
});

/** 新增/编辑模型服务的公共字段校验。 */
const providerFields = {
  name: z.string().trim().min(1, '服务名称不能为空').max(40),
  baseUrl: z.string().trim().url('Base URL 格式不正确'),
  apiKey: z.string().optional(),
  chatModel: z.string().trim().min(1, '对话模型不能为空').max(120),
  embeddingModel: z.string().trim().max(120).optional(),
  embedBaseUrl: z
    .union([z.string().trim().url('Embedding Base URL 格式不正确'), z.literal('')])
    .optional(),
  embedApiKey: z.string().optional(),
  temperature: z.number().min(0, '温度需在 0~2 之间').max(2, '温度需在 0~2 之间').optional(),
  maxTokens: z.number().min(64).max(32000).optional(),
  contextMessages: z.number().min(2).max(100).optional(),
  systemPrompt: z.string().max(8000).optional(),
  enabled: z.boolean().optional(),
  category: z.string().trim().max(20).optional(),
  description: z.string().trim().max(300).optional(),
};

const createProviderSchema = z.object(providerFields);
const updateProviderSchema = z.object(providerFields).partial();

settingsRouter.use((req, res, next) => {
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return requireAdmin(req, res, next);
  next();
});

settingsRouter.get('/', (req, res) => {
  if (!(req as import('../auth').AuthedRequest).user?.isAdmin) {
    const llm = publicLlmSettings();
    return res.json({ llm: { chatModel: llm.chatModel, hasApiKey: llm.hasApiKey }, providers: [], providerCategories: [], roles: [], capabilities: roleCapabilities(), rag: getRagSettings(), general: getGeneralSettings(), pricing: getPricingSettings(), prompts: getPromptItems() });
  }
  res.json({
    llm: publicLlmSettings(),
    providers: listProviders(),
    providerCategories: allProviderCategories(),
    roles: listRoles(),
    capabilities: roleCapabilities(),
    rag: getRagSettings(),
    general: getGeneralSettings(),
    pricing: getPricingSettings(),
    prompts: getPromptItems(),
  });
});

settingsRouter.get('/providers', requireAdmin, (_req, res) => {
  res.json({ items: listProviders(), categories: allProviderCategories() });
});

/** 会话内模型选择器：仅已启用的服务，不含密钥信息，普通用户可用。 */
settingsRouter.get('/provider-options', (_req, res) => {
  res.json({ items: listEnabledProviderOptions() });
});

/** 服务分类标签：和技能中心一致，删除标签只清标签不删服务 */
settingsRouter.post('/providers/categories', (req, res) => {
  const body = z.object({ name: z.string().trim().min(1, '请填写分类名称').max(20) }).parse(req.body);
  const saved = saveProviderCategories(Array.from(new Set([...listProviderCategories(), body.name])));
  res.json({ categories: Array.from(new Set([...saved, ...allProviderCategories()])) });
});

settingsRouter.delete('/providers/categories/:name', (req, res) => {
  const name = decodeURIComponent(req.params.name).trim().slice(0, 20);
  const saved = saveProviderCategories(listProviderCategories().filter((item) => item !== name));
  db.prepare("UPDATE providers SET category = '' WHERE category = ?").run(name);
  res.json({ categories: Array.from(new Set([...saved, ...allProviderCategories()])) });
});

settingsRouter.get(
  '/providers/:id/models',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const models = await listModelsForProvider(req.params.id);
    res.json({ models });
  }),
);

settingsRouter.post('/providers/:id/test', requireAdmin, asyncHandler(async (req, res) => {
  const started = Date.now();
  try {
    const message = await testChatModel(req.params.id);
    recordProviderTest(req.params.id, { ok: true, ms: Date.now() - started });
    res.json({ message, ms: Date.now() - started, ok: true });
  } catch (err) {
    const ms = Date.now() - started;
    recordProviderTest(req.params.id, {
      ok: false,
      ms,
      error: err instanceof Error ? err.message : '调用失败',
    });
    throw err;
  }
}));

/** 单服务向量测试：卡片上能分别验证「能对话」「能向量化」两条链路 */
settingsRouter.post('/providers/:id/test-embedding', requireAdmin, asyncHandler(async (req, res) => {
  const started = Date.now();
  try {
    const message = await testProviderEmbedding(req.params.id);
    recordProviderTest(req.params.id, { ok: true, ms: Date.now() - started });
    res.json({ message, ms: Date.now() - started, ok: true });
  } catch (err) {
    const ms = Date.now() - started;
    recordProviderTest(req.params.id, {
      ok: false,
      ms,
      error: err instanceof Error ? err.message : '向量化失败',
    });
    throw err;
  }
}));

settingsRouter.post('/providers', (req, res) => {
  const body = createProviderSchema.parse(req.body);
  const provider = createProvider(body);
  res.json({ provider, items: listProviders() });
});

settingsRouter.put('/providers/:id', (req, res) => {
  const body = updateProviderSchema.parse(req.body);
  const provider = updateProvider(req.params.id, body);
  res.json({ provider, items: listProviders() });
});

settingsRouter.post('/providers/:id/enabled', (req, res) => {
  const body = z.object({ enabled: z.boolean() }).parse(req.body);
  setProviderEnabled(req.params.id, body.enabled);
  res.json({ items: listProviders() });
});

settingsRouter.post('/providers/:id/default', (req, res) => {
  setDefaultProvider(req.params.id);
  res.json({ items: listProviders() });
});

settingsRouter.delete('/providers/:id', (req, res) => {
  deleteProvider(req.params.id);
  res.json({ items: listProviders() });
});

/* ------------------------------ 模型用途表 ------------------------------ *
 * 一个用途一行，直接填「地址 + Key + 模型」，用途之间互不借用：
 * 讲题/出题缺配就是不可用（界面说清缺哪一项），拍照缺配退回本机 OCR，
 * 向量化缺配退回关键词检索，朗读缺配用浏览器语音。
 * ---------------------------------------------------------------------- */

/** 孩子侧只问「哪些入口能点」，不含任何密钥信息，普通登录用户可用 */
settingsRouter.get('/roles/capabilities', (_req, res) => {
  res.json({ capabilities: roleCapabilities() });
});

settingsRouter.get('/roles', requireAdmin, (_req, res) => {
  res.json({ items: listRoles(), capabilities: roleCapabilities(), pendingReindex: pendingReindexCount() });
});

settingsRouter.get(
  '/roles/:role',
  requireAdmin,
  (req, res) => {
    res.json({ item: getRole(req.params.role as ModelRole) });
  },
);

/** 拉这一行自己地址的模型列表（取消模型池后，只认这一行填的地址） */
settingsRouter.get(
  '/roles/:role/models',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const models = await listRoleModels(req.params.role as ModelRole);
    res.json({ models });
  }),
);

/** 保存一行：Key 留空表示不改，'__clear__' 表示清除；配置一变就退回「已保存 · 未试跑」 */
settingsRouter.put('/roles/:role', (req, res) => {
  const body = roleUpdateSchema.parse(req.body);
  const item = updateRole(req.params.role as ModelRole, body);
  res.json({ item, items: listRoles(), capabilities: roleCapabilities(), pendingReindex: pendingReindexCount() });
});

/** 试跑 = 真调用一次，会消耗一点额度，也只证明这一行能用 */
settingsRouter.post(
  '/roles/:role/test',
  asyncHandler(async (req, res) => {
    const role = req.params.role as ModelRole;
    const result = await runRoleTest(role);
    res.json({ ...result, item: getRole(role), items: listRoles(), capabilities: roleCapabilities() });
  }),
);

/** 复制只搬地址与模型名（同类型才带模型名），Key 要重新输入 */
settingsRouter.post('/roles/copy', (req, res) => {
  const body = z
    .object({ from: z.string().trim().min(1).max(20), to: z.string().trim().min(1).max(20) })
    .parse(req.body);
  const item = copyRoleConfig(body.from as ModelRole, body.to as ModelRole);
  res.json({ item, items: listRoles(), capabilities: roleCapabilities() });
});

settingsRouter.put(
  '/llm',
  asyncHandler(async (req, res) => {
    const body = z
      .object({
        baseUrl: z.string().url('Base URL 格式不正确').optional(),
        apiKey: z.string().optional(),
        chatModel: z.string().max(120).optional(),
        embeddingModel: z.string().max(120).optional(),
        embedBaseUrl: z.union([z.string().url('Embedding Base URL 格式不正确'), z.literal('')]).optional(),
        embedApiKey: z.string().optional(),
        temperature: z.number().min(0).max(2).optional(),
        maxTokens: z.number().min(64).max(32000).optional(),
        systemPrompt: z.string().max(8000).optional(),
        contextMessages: z.number().min(2).max(100).optional(),
      })
      .parse(req.body);
    updateLlmSettings(body);
    res.json({ llm: publicLlmSettings() });
  }),
);

settingsRouter.put('/rag', (req, res) => {
  const body = z
    .object({
      chunkSize: z.number().optional(),
      chunkOverlap: z.number().optional(),
      topK: z.number().optional(),
      minScore: z.number().optional(),
      mode: z.enum(['hybrid', 'vector', 'keyword']).optional(),
    })
    .parse(req.body);
  updateRagSettings(body);
  res.json({ rag: getRagSettings() });
});

settingsRouter.put('/general', (req, res) => {
  const body = z.object({ siteName: z.string().trim().min(1).max(40) }).parse(req.body);
  saveSetting('general', body);
  res.json({ general: getGeneralSettings() });
});

settingsRouter.put('/pricing', (req, res) => {
  const body = z
    .object({
      inputPerMillion: z.number().min(0).max(100000),
      outputPerMillion: z.number().min(0).max(100000),
      currency: z.enum(['CNY', 'USD']),
    })
    .parse(req.body);
  saveSetting('pricing', body);
  res.json({ pricing: getPricingSettings() });
});

settingsRouter.put('/prompts', (req, res) => {
  const body = z
    .object({
      items: z
        .array(
          z.object({
            id: z.string().trim().min(1).max(40),
            title: z.string().trim().min(1, '模板名称不能为空').max(40),
            content: z.string().trim().min(1, '模板内容不能为空').max(4000),
          }),
        )
        .max(30),
    })
    .parse(req.body);
  saveSetting('prompts', body);
  res.json({ prompts: getPromptItems() });
});

settingsRouter.get(
  '/models',
  requireAdmin,
  asyncHandler(async (_req, res) => {
    const models = await listModels();
    const current = getLlmSettings();
    res.json({ models, chatModel: current.chatModel, embeddingModel: current.embeddingModel });
  }),
);

settingsRouter.post(
  '/test',
  asyncHandler(async (_req, res) => {
    const message = await testChatModel();
    res.json({ ok: true, message });
  }),
);

/** 下载数据库快照备份（SQLite 在线 backup，含管理员主工作区数据，不含成员独立数据库和原始文件） */
settingsRouter.get(
  '/backup',
  requireAdmin,
  asyncHandler(async (_req, res) => {
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    const tmp = path.join(os.tmpdir(), `aihub-backup-${stamp}.db`);
    await db.backup(tmp);
    res.download(tmp, `aihub-backup-${stamp}.db`, (err) => {
      fs.rm(tmp, { force: true }, () => undefined);
      if (err && !res.headersSent) res.status(500).json({ error: '备份生成失败' });
    });
  }),
);

settingsRouter.post(
  '/test-embedding',
  asyncHandler(async (_req, res) => {
    const message = await testEmbeddingModel();
    res.json({ ok: true, message });
  }),
);
