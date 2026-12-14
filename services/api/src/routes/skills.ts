import { Router } from 'express';
import { z } from 'zod';
import { db, newId } from '../db';
import { asyncHandler, HttpError } from '../http';
import { decryptSecret, encryptSecret } from '../crypto';
import { completeChat } from '../services/llm';
import {
  execOverSsh,
  getSkill,
  parsePdfConfig,
  parseSkillExamples,
  parseTerminalConfig,
  runSkillCommand,
  toSkillSummary,
  type SkillRow,
  categoriesInUse,
  listSavedCategories,
  saveSkillCategories,
} from '../services/skills';
import {
  cacheMcpToolsDoc,
  listMcpTools,
  mcpToolsFingerprint,
  parseMcpConfig,
  parseMcpSecret,
  parseMcpTools,
  parseMcpToolsDoc,
} from '../services/mcp';

export const skillsRouter = Router();

const createSkillInput = z.object({
  type: z.enum(['terminal', 'pdf', 'mcp', 'other']).optional().default('terminal'),
  name: z.string().trim().min(1, '技能名称不能为空').max(40, '技能名称最多 40 个字符'),
  description: z.string().trim().max(3000).optional(),
  category: z.string().trim().max(20).optional(),
  host: z.string().trim().max(3000).optional(),
  port: z.coerce.number().int().min(1).max(65535).optional(),
  username: z.string().trim().max(64).optional(),
  password: z.string().max(3000).optional(),
  transport: z.enum(['http', 'sse', 'stdio']).optional(),
  url: z.string().trim().max(3000).optional(),
  command: z.string().trim().max(3000).optional(),
  argsText: z.string().max(3000).optional(),
  token: z.string().max(3000).optional(),
  envText: z.string().max(3000).optional(),
  examplesText: z.string().max(3000).optional(),
  /** 技能正文/提示词（可选，挂载后注入对话） */
  promptText: z.string().max(3000, '技能正文最多 3000 个字符').optional(),
  enabled: z.boolean().optional(),
});

const updateSkillInput = z.object({
  name: z.string().trim().min(1, '技能名称不能为空').max(40).optional(),
  description: z.string().trim().max(3000).optional(),
  category: z.string().trim().max(20).optional(),
  host: z.string().trim().max(3000).optional(),
  port: z.coerce.number().int().min(1).max(65535).optional(),
  username: z.string().trim().max(64).optional(),
  password: z.string().max(3000).optional(),
  transport: z.enum(['http', 'sse', 'stdio']).optional(),
  url: z.string().trim().max(3000).optional(),
  command: z.string().trim().max(3000).optional(),
  argsText: z.string().max(3000).optional(),
  token: z.string().max(3000).optional(),
  envText: z.string().max(3000).optional(),
  examplesText: z.string().max(3000).optional(),
  promptText: z.string().max(3000, '技能正文最多 3000 个字符').optional(),
  enabled: z.boolean().optional(),
});

function parseArgs(text?: string): string[] {
  return (text || '')
    .split(/\s+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function parseEnv(text?: string): Record<string, string> {
  const env: Record<string, string> = {};
  (text || '').split('\n').forEach((line) => {
    const at = line.indexOf('=');
    if (at <= 0) return;
    const key = line.slice(0, at).trim();
    const value = line.slice(at + 1).trim();
    if (key) env[key] = value;
  });
  return env;
}

/** 示例一行一条，去重后最多 20 条 */
function parseExamples(text?: string): string[] {
  const seen = new Set<string>();
  (text || '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .forEach((line) => seen.add(line.slice(0, 200)));
  return Array.from(seen).slice(0, 20);
}

/** 新建技能没写示例时给一份类型默认示例，编辑时清空不会被覆盖 */
const DEFAULT_EXAMPLES: Record<string, string[]> = {
  terminal: [
    '查看服务器当前运行状态',
    '查看磁盘占用，找出最占空间的目录',
    '查看正在运行的容器或服务',
  ],
  pdf: ['把这份总结导出成 A4 PDF', '根据这些知识点生成一份试卷 PDF'],
  mcp: ['这个技能提供哪些工具？分别怎么用？', '用它的工具帮我查一个实际问题'],
  other: ['按技能正文里的说明帮我完成需求', '你能帮我做什么？'],
};

function examplesFor(body: { type: string; examplesText?: string }): string[] {
  const parsed = parseExamples(body.examplesText);
  return parsed.length ? parsed : DEFAULT_EXAMPLES[body.type] || [];
}

function listSkills(): SkillRow[] {
  return db.prepare('SELECT * FROM skills ORDER BY created_at ASC').all() as SkillRow[];
}

function readMeta(messageId: string): Record<string, unknown> | null {
  const row = db.prepare('SELECT meta FROM messages WHERE id = ?').get(messageId) as
    | { meta: string }
    | undefined;
  if (!row) return null;
  try {
    return row.meta ? (JSON.parse(row.meta) as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function writeMeta(messageId: string, meta: Record<string, unknown>): void {
  db.prepare('UPDATE messages SET meta = ? WHERE id = ?').run(JSON.stringify(meta), messageId);
}

skillsRouter.get('/', (_req, res) => {
  const items = listSkills().map(toSkillSummary);
  // 手动维护的分类 + 技能上正在使用的分类，取并集
  const categories = Array.from(
    new Set([...listSavedCategories(), ...items.map((item) => item.category).filter(Boolean)]),
  );
  res.json({ items, categories });
});

/** 手动添加分类（标签）；分类可以没有任何技能 */
skillsRouter.post('/categories', (req, res) => {
  const body = z
    .object({ name: z.string().trim().min(1, '分类名称不能为空').max(20, '分类最多 20 个字符') })
    .parse(req.body ?? {});
  const categories = Array.from(new Set([...listSavedCategories(), body.name]));
  const saved = saveSkillCategories(categories);
  res.json({
    categories: Array.from(new Set([...saved, ...categoriesInUse()])),
  });
});

/** 删除分类只删标签，技能保留（归类清空） */
skillsRouter.delete('/categories/:name', (req, res) => {
  const name = decodeURIComponent(req.params.name || '').trim();
  const remaining = listSavedCategories().filter((item) => item !== name);
  const saved = saveSkillCategories(remaining);
  db.prepare('UPDATE skills SET category = ? WHERE category = ?').run('', name);
  res.json({
    categories: Array.from(new Set([...saved, ...categoriesInUse()])),
  });
});

skillsRouter.post(
  '/',
  asyncHandler(async (req, res) => {
    const body = createSkillInput.parse(req.body ?? {});
    const id = newId();
    const enabled = body.enabled === false ? 0 : 1;
    if (body.type === 'mcp') {
      const transport = body.transport || 'http';
      if (transport === 'stdio') {
        if (!body.command?.trim()) throw new HttpError(400, '本地 MCP 需要填写启动命令');
      } else if (!body.url?.trim()) {
        throw new HttpError(400, '远程 MCP 需要填写服务地址');
      }
      db.prepare(
        `INSERT INTO skills (id, name, type, enabled, category, config, secret_enc)
         VALUES (?, ?, 'mcp', ?, ?, ?, ?)`,
      ).run(
        id,
        body.name,
        enabled,
        body.category || '',
        JSON.stringify({
          description: body.description || '',
          transport,
          url: body.url || '',
          command: body.command || '',
          args: parseArgs(body.argsText),
          examples: examplesFor(body),
          prompt: body.promptText || '',
        }),
        encryptSecret(
          JSON.stringify({ token: body.token || '', env: parseEnv(body.envText) }),
        ),
      );
      res.status(201).json({ skill: toSkillSummary(getSkill(id)) });
      return;
    }

    if (body.type === 'pdf') {
      db.prepare(
        `INSERT INTO skills (id, name, type, enabled, category, config, secret_enc)
         VALUES (?, ?, 'pdf', ?, ?, ?, '')`,
      ).run(
        id,
        body.name,
        body.enabled === false ? 0 : 1,
        body.category || '',
        JSON.stringify({
          description: body.description || '',
          examples: examplesFor(body),
          prompt: body.promptText || '',
        }),
      );
      res.status(201).json({ skill: toSkillSummary(getSkill(id)) });
      return;
    }

    if (body.type === 'other') {
      // 纯提示词技能：没有连接配置，正文/示例挂载后注入对话
      db.prepare(
        `INSERT INTO skills (id, name, type, enabled, category, config, secret_enc)
         VALUES (?, ?, 'other', ?, ?, ?, '')`,
      ).run(
        id,
        body.name,
        body.enabled === false ? 0 : 1,
        body.category || '',
        JSON.stringify({
          description: body.description || '',
          examples: examplesFor(body),
          prompt: body.promptText || '',
        }),
      );
      res.status(201).json({ skill: toSkillSummary(getSkill(id)) });
      return;
    }

    if (!body.host || !body.username || !body.password) {
      throw new HttpError(400, '请填写服务器地址、用户名和 SSH 密码');
    }
    db.prepare(
      `INSERT INTO skills (id, name, type, enabled, category, config, secret_enc)
       VALUES (?, ?, 'terminal', ?, ?, ?, ?)`,
    ).run(
      id,
      body.name,
      body.enabled === false ? 0 : 1,
      body.category || '',
      JSON.stringify({
        host: body.host,
        port: body.port || 22,
        username: body.username,
        examples: examplesFor(body),
        prompt: body.promptText || '',
      }),
      encryptSecret(body.password),
    );
    res.status(201).json({ skill: toSkillSummary(getSkill(id)) });
  }),
);

skillsRouter.patch(
  '/:id',
  asyncHandler(async (req, res) => {
    const row = getSkill(req.params.id);
    const body = updateSkillInput.parse(req.body ?? {});
    const enabled = body.enabled === undefined ? row.enabled : body.enabled ? 1 : 0;
    const examples =
      body.examplesText === undefined ? parseSkillExamples(row) : parseExamples(body.examplesText);

    if (row.type === 'mcp') {
      const cfg = parseMcpConfig(row);
      const secret = parseMcpSecret(row);
      const nextConfig = {
        description: body.description ?? cfg.description,
        transport: body.transport ?? cfg.transport,
        url: body.url ?? cfg.url,
        command: body.command ?? cfg.command,
        args: body.argsText === undefined ? cfg.args : parseArgs(body.argsText),
        examples,
        prompt: body.promptText ?? cfg.prompt,
        // 保留上次发现的工具清单与中文说明，连接信息变更后会在下次测试/对话时刷新
        tools: parseMcpTools(row),
        toolsDoc: parseMcpToolsDoc(row),
      };
      const nextSecret = {
        token: body.token === undefined ? secret.token : body.token,
        env: body.envText === undefined ? secret.env : parseEnv(body.envText),
      };
      db.prepare(
        `UPDATE skills SET name = ?, enabled = ?, category = ?, config = ?, secret_enc = ?, updated_at = datetime('now')
         WHERE id = ?`,
      ).run(
        body.name ?? row.name,
        enabled,
        body.category ?? row.category ?? '',
        JSON.stringify(nextConfig),
        encryptSecret(JSON.stringify(nextSecret)),
        row.id,
      );
      res.json({ skill: toSkillSummary(getSkill(row.id)) });
      return;
    }

    if (row.type === 'pdf') {
      const cfg = parsePdfConfig(row);
      db.prepare(
        `UPDATE skills SET name = ?, enabled = ?, category = ?, config = ?, updated_at = datetime('now')
         WHERE id = ?`,
      ).run(
        body.name ?? row.name,
        enabled,
        body.category ?? row.category ?? '',
        JSON.stringify({
          description: body.description ?? cfg.description,
          examples,
          prompt: body.promptText ?? cfg.prompt,
        }),
        row.id,
      );
      res.json({ skill: toSkillSummary(getSkill(row.id)) });
      return;
    }

    if (row.type === 'other') {
      const cfg = parsePdfConfig(row);
      db.prepare(
        `UPDATE skills SET name = ?, enabled = ?, category = ?, config = ?, updated_at = datetime('now')
         WHERE id = ?`,
      ).run(
        body.name ?? row.name,
        enabled,
        body.category ?? row.category ?? '',
        JSON.stringify({
          description: body.description ?? cfg.description,
          examples,
          prompt: body.promptText ?? cfg.prompt,
        }),
        row.id,
      );
      res.json({ skill: toSkillSummary(getSkill(row.id)) });
      return;
    }

    const cfg = parseTerminalConfig(row);
    const nextConfig = {
      host: body.host ?? cfg.host,
      port: body.port ?? cfg.port,
      username: body.username ?? cfg.username,
      examples,
      prompt: body.promptText ?? cfg.prompt,
    };
    db.prepare(
      `UPDATE skills SET name = ?, enabled = ?, category = ?, config = ?, secret_enc = ?, updated_at = datetime('now')
       WHERE id = ?`,
    ).run(
      body.name ?? row.name,
      enabled,
      body.category ?? row.category ?? '',
      JSON.stringify(nextConfig),
      body.password ? encryptSecret(body.password) : row.secret_enc,
      row.id,
    );
    res.json({ skill: toSkillSummary(getSkill(row.id)) });
  }),
);

skillsRouter.delete('/:id', (req, res) => {
  getSkill(req.params.id);
  db.prepare('DELETE FROM skills WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

skillsRouter.post(
  '/:id/test',
  asyncHandler(async (req, res) => {
    const row = getSkill(req.params.id);
    if (row.type === 'mcp') {
      const tools = await listMcpTools(row);
      res.json({ ok: true, tools });
      return;
    }
    if (row.type !== 'terminal') throw new HttpError(400, '该技能不支持测试连接');
    const cfg = parseTerminalConfig(row);
    const password = row.secret_enc ? decryptSecret(row.secret_enc) : '';
    if (!password) throw new HttpError(400, '该技能未配置 SSH 密码');
    const started = Date.now();
    await execOverSsh(cfg, password, 'echo aihub-ok');
    res.json({ ok: true, durationMs: Date.now() - started });
  }),
);

/** 实时拉取 MCP 工具清单（含每个工具的参数说明），结果会缓存进技能配置 */
skillsRouter.get(
  '/:id/tools',
  asyncHandler(async (req, res) => {
    const row = getSkill(req.params.id);
    if (row.type !== 'mcp') throw new HttpError(400, '只有 MCP 技能提供工具清单');
    const tools = await listMcpTools(row);
    res.json({ tools });
  }),
);

const DOC_CHUNK = 8;

/** 模型生成中文使用说明：用途 / 参数中文说明 / 提问示例（一次最多 8 个工具，避免输出截断） */
skillsRouter.post(
  '/:id/tools-doc',
  asyncHandler(async (req, res) => {
    const row = getSkill(req.params.id);
    if (row.type !== 'mcp') throw new HttpError(400, '只有 MCP 技能需要生成工具说明');
    const tools = parseMcpTools(row);
    if (!tools.length) throw new HttpError(400, '还没有工具清单，请先「刷新工具列表」');

    const hash = mcpToolsFingerprint(tools);
    const existing = parseMcpToolsDoc(row);
    if (existing && existing.hash === hash) {
      res.json({ doc: existing });
      return;
    }

    const specFor = (list: typeof tools) =>
      list.map((tool) => {
        const schema = tool.inputSchema as {
          properties?: Record<string, { type?: string; description?: string } | undefined>;
          required?: unknown;
        };
        const required = Array.isArray(schema.required)
          ? (schema.required as unknown[]).filter((item): item is string => typeof item === 'string')
          : [];
        const params = Object.entries(schema.properties || {}).map(([name, p]) => ({
          name,
          type: p?.type || 'any',
          required: required.includes(name),
          description: (p?.description || '').slice(0, 200),
        }));
        return { name: tool.name, description: tool.description.slice(0, 500), params };
      });

    const docPrompt = (list: typeof tools) =>
      [
        '你是 MCP 工具文档助手。下面是一个技能提供的工具清单（JSON）。',
        '请为其中每个工具生成中文使用说明，并严格输出 JSON 对象（不要输出任何其他文字）：',
        '{"items":[{"name":"工具原名称","usage":"一到两句中文：这个工具做什么、什么时候该用","params":[{"name":"参数名","desc":"中文说明：含义、类型、是否必填"}],"question":"一句用户可以直接对 AI 助手说的中文提问示例","args":{该工具一次最小可用调用的参数示例}}]}',
        '要求：usage 和 desc 必须是中文，口语化、准确；不要编造清单里不存在的参数；question 要具体、像真实用户会说的话。',
        '工具清单：',
        JSON.stringify(specFor(list)),
      ].join('\n');

    const items: {
      name: string;
      usage: string;
      params: { name: string; desc: string }[];
      question: string;
      args: Record<string, unknown>;
    }[] = [];
    for (let start = 0; start < tools.length; start += DOC_CHUNK) {
      const chunk = tools.slice(start, start + DOC_CHUNK);
      const { content } = await completeChat([{ role: 'user', content: docPrompt(chunk) }], {
        json: true,
        temperature: 0.2,
        maxTokens: 4000,
      });
      let parsed: { items?: unknown } = {};
      try {
        const text = content.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
        parsed = JSON.parse(text) as { items?: unknown };
      } catch {
        throw new HttpError(502, '模型返回的说明不是合法 JSON，请重新生成');
      }
      const valid = new Set(chunk.map((tool) => tool.name));
      for (const item of Array.isArray(parsed.items) ? parsed.items : []) {
        if (!item || typeof item !== 'object') continue;
        const record = item as Record<string, unknown>;
        if (typeof record.name !== 'string' || !valid.has(record.name)) continue;
        items.push({
          name: record.name,
          usage: typeof record.usage === 'string' ? record.usage.slice(0, 400) : '',
          params: Array.isArray(record.params)
            ? (record.params as unknown[])
                .filter((p): p is Record<string, unknown> => Boolean(p) && typeof p === 'object')
                .map((p) => ({
                  name: typeof p.name === 'string' ? p.name : '',
                  desc: typeof p.desc === 'string' ? p.desc.slice(0, 300) : '',
                }))
                .filter((p) => p.name)
                .slice(0, 20)
            : [],
          question: typeof record.question === 'string' ? record.question.slice(0, 200) : '',
          args:
            record.args && typeof record.args === 'object'
              ? (record.args as Record<string, unknown>)
              : {},
        });
      }
    }

    if (!items.length) throw new HttpError(502, '模型没有生成有效的工具说明，请重新生成');

    // 按工具清单的顺序输出，缺的工具跳过（前端会回退显示原始描述）
    const byName = new Map(items.map((item) => [item.name, item]));
    const doc = {
      hash,
      generatedAt: new Date().toISOString(),
      items: tools.filter((tool) => byName.has(tool.name)).map((tool) => byName.get(tool.name)!),
    };
    cacheMcpToolsDoc(row, doc);
    res.json({ doc });
  }),
);

skillsRouter.post(
  '/:id/exec',
  asyncHandler(async (req, res) => {
    const body = z
      .object({
        command: z.string().trim().min(1, '命令不能为空').max(4000),
        messageId: z.string().optional(),
        conversationId: z.string().optional(),
      })
      .parse(req.body ?? {});

    const row = getSkill(req.params.id);
    const baseMeta = body.messageId ? readMeta(body.messageId) : null;
    const meta = {
      ...(baseMeta ?? {}),
      type: 'exec',
      skillId: row.id,
      skillName: row.name,
      command: body.command,
      status: 'running',
    };
    if (body.messageId) writeMeta(body.messageId, meta);

    try {
      const result = await runSkillCommand(row.id, body.command);
      const doneMeta = { ...meta, status: 'done', ...result };
      if (body.messageId) writeMeta(body.messageId, doneMeta);
      res.json({ meta: doneMeta });
    } catch (err) {
      const message = err instanceof HttpError ? err.message : '命令执行失败';
      const failedMeta = { ...meta, status: 'failed', error: message };
      if (body.messageId) writeMeta(body.messageId, failedMeta);
      res.json({ meta: failedMeta });
    }
  }),
);
