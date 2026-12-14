import { Router } from 'express';
import { z } from 'zod';
import { db } from '../db';
import { getPricingSettings, type PricingSettings } from '../services/llm';

export const statsRouter = Router();

function costOf(prompt: number, completion: number, pricing: PricingSettings): number {
  return (
    (prompt * pricing.inputPerMillion + completion * pricing.outputPerMillion) / 1_000_000
  );
}

interface TokenRow {
  p: number;
  c: number;
  calls: number;
}

function tokenSum(where: string, ...params: unknown[]): TokenRow {
  return db
    .prepare(
      `SELECT COALESCE(SUM(prompt_tokens),0) AS p,
              COALESCE(SUM(completion_tokens),0) AS c,
              COUNT(*) AS calls
       FROM usage_logs ${where}`,
    )
    .get(...params) as TokenRow;
}

/** 统计区间：start/end 为相对今天的天数偏移（0 表示今天） */
const RANGE_DEFS = {
  today: { label: '今日', start: 0, end: 0 },
  yesterday: { label: '昨天', start: 1, end: 1 },
  day2: { label: '前天', start: 2, end: 2 },
  week: { label: '近一周', start: 6, end: 0 },
  month: { label: '近一月', start: 29, end: 0 },
  quarter: { label: '近三月', start: 89, end: 0 },
  year: { label: '近一年', start: 364, end: 0 },
} as const;

const rangeQuerySchema = z.object({
  range: z
    .enum(['today', 'yesterday', 'day2', 'week', 'month', 'quarter', 'year'])
    .default('week'),
  model: z.string().trim().max(120).optional(),
  providerId: z.string().trim().max(64).optional(),
});

statsRouter.get('/overview', (req, res) => {
  const { range: rangeKey, model: rawModel, providerId: rawProviderId } = rangeQuerySchema.parse(
    req.query,
  );
  const model = rawModel || null;
  const providerId = rawProviderId || null;
  // 模型优先；否则按模型服务聚合该服务下的全部模型
  let modelClause = '';
  let modelParams: unknown[] = [];
  if (model) {
    modelClause = 'model = ?';
    modelParams = [model];
  } else if (providerId) {
    modelClause = 'model IN (SELECT chat_model FROM providers WHERE id = ?)';
    modelParams = [providerId];
  }
  const modelFilter = modelClause ? ` AND ${modelClause}` : '';
  const aliasModelFilter = modelClause
    ? ` AND ${modelClause.replace(/\bmodel\b/, 'u.model')}`
    : '';
  const rangeDef = RANGE_DEFS[rangeKey];
  const offset = (days: number) => `-${days} days`;

  const one = <T>(sql: string, ...params: unknown[]): T => db.prepare(sql).get(...params) as T;
  const pricing = getPricingSettings();

  const counts = one<{
    conversations: number;
    messages: number;
    knowledge_bases: number;
    documents: number;
    chunks: number;
  }>(`SELECT
      (SELECT COUNT(*) FROM conversations) AS conversations,
      (SELECT COUNT(*) FROM messages) AS messages,
      (SELECT COUNT(*) FROM knowledge_bases) AS knowledge_bases,
      (SELECT COUNT(*) FROM documents) AS documents,
      (SELECT COUNT(*) FROM chunks) AS chunks`);

  const today = tokenSum(
    `WHERE date(created_at) = date('now','localtime')${modelFilter}`,
    ...modelParams,
  );
  const week = tokenSum(
    `WHERE created_at >= datetime('now','-6 days')${modelFilter}`,
    ...modelParams,
  );
  const total = tokenSum(`WHERE 1 = 1${modelFilter}`, ...modelParams);
  const pack = (r: TokenRow) => ({
    tokens: r.p + r.c,
    prompt_tokens: r.p,
    completion_tokens: r.c,
    calls: r.calls,
    cost: costOf(r.p, r.c, pricing),
  });

  const rangeRow = tokenSum(
    `WHERE date(created_at,'localtime') BETWEEN date('now','localtime', ?)
       AND date('now','localtime', ?)${modelFilter}`,
    offset(rangeDef.start),
    offset(rangeDef.end),
    ...modelParams,
  );

  // 向量化消耗单独统计，不受对话模型/服务筛选影响
  const embeddingRow = tokenSum(
    `WHERE kind = 'embedding' AND date(created_at,'localtime') BETWEEN date('now','localtime', ?)
       AND date('now','localtime', ?)`,
    offset(rangeDef.start),
    offset(rangeDef.end),
  );
  const embeddingModels = db
    .prepare(
      `SELECT model, COUNT(*) AS calls FROM usage_logs
       WHERE kind = 'embedding'
         AND date(created_at,'localtime') BETWEEN date('now','localtime', ?)
           AND date('now','localtime', ?)
       GROUP BY model ORDER BY calls DESC`,
    )
    .all(offset(rangeDef.start), offset(rangeDef.end)) as { model: string; calls: number }[];

  // 用递归 CTE 一次性生成区间内的每一天，避免逐日查库
  const seriesModelFilter = aliasModelFilter;
  const seriesModelParams = modelParams.length ? [...modelParams, ...modelParams, ...modelParams] : [];
  // 单天区间按小时聚合，其余区间按天聚合
  const hourly = rangeKey === 'today' || rangeKey === 'yesterday' || rangeKey === 'day2';
  const series = (
    hourly
      ? db
          .prepare(
            `WITH RECURSIVE hrs(h) AS (
        SELECT datetime(date('now','localtime', ?) || ' 00:00:00')
        UNION ALL SELECT datetime(h,'+1 hour') FROM hrs
          WHERE h < datetime(date('now','localtime', ?) || ' 23:00:00')
      )
      SELECT strftime('%Y-%m-%d %H:00', hrs.h) AS date,
        (SELECT COALESCE(SUM(u.total_tokens),0) FROM usage_logs u
          WHERE strftime('%Y-%m-%d %H', u.created_at, 'localtime') = strftime('%Y-%m-%d %H', hrs.h)${seriesModelFilter}) AS tokens,
        (SELECT COALESCE(SUM(u.prompt_tokens),0) FROM usage_logs u
          WHERE strftime('%Y-%m-%d %H', u.created_at, 'localtime') = strftime('%Y-%m-%d %H', hrs.h)${seriesModelFilter}) AS prompt_tokens,
        (SELECT COALESCE(SUM(u.completion_tokens),0) FROM usage_logs u
          WHERE strftime('%Y-%m-%d %H', u.created_at, 'localtime') = strftime('%Y-%m-%d %H', hrs.h)${seriesModelFilter}) AS completion_tokens,
        (SELECT COUNT(*) FROM messages m
          WHERE strftime('%Y-%m-%d %H', m.created_at, 'localtime') = strftime('%Y-%m-%d %H', hrs.h)) AS messages
      FROM hrs`,
          )
          .all(offset(rangeDef.start), offset(rangeDef.end), ...seriesModelParams)
      : db
          .prepare(
            `WITH RECURSIVE days(d) AS (
        SELECT date('now','localtime', ?)
        UNION ALL SELECT date(d,'+1 day') FROM days WHERE d < date('now','localtime', ?)
      )
      SELECT days.d AS date,
        (SELECT COALESCE(SUM(total_tokens),0) FROM usage_logs u
          WHERE date(u.created_at,'localtime') = days.d${seriesModelFilter}) AS tokens,
        (SELECT COALESCE(SUM(prompt_tokens),0) FROM usage_logs u
          WHERE date(u.created_at,'localtime') = days.d${seriesModelFilter}) AS prompt_tokens,
        (SELECT COALESCE(SUM(completion_tokens),0) FROM usage_logs u
          WHERE date(u.created_at,'localtime') = days.d${seriesModelFilter}) AS completion_tokens,
        (SELECT COUNT(*) FROM messages m
          WHERE date(m.created_at,'localtime') = days.d) AS messages
      FROM days`,
          )
          .all(offset(rangeDef.start), offset(rangeDef.end), ...seriesModelParams)
  ) as {
    date: string;
    tokens: number;
    prompt_tokens: number;
    completion_tokens: number;
    messages: number;
  }[];

  const daily = db
    .prepare(
      `WITH RECURSIVE days(d) AS (
        SELECT date('now','localtime','-29 days')
        UNION ALL SELECT date(d,'+1 day') FROM days WHERE d < date('now','localtime')
      )
      SELECT days.d AS date,
        (SELECT COUNT(*) FROM messages m WHERE date(m.created_at,'localtime') = days.d) AS messages,
        (SELECT COALESCE(SUM(total_tokens),0) FROM usage_logs u
          WHERE date(u.created_at,'localtime') = days.d) AS tokens,
        (SELECT COALESCE(SUM(prompt_tokens),0) FROM usage_logs u
          WHERE date(u.created_at,'localtime') = days.d) AS prompt_tokens,
        (SELECT COALESCE(SUM(completion_tokens),0) FROM usage_logs u
          WHERE date(u.created_at,'localtime') = days.d) AS completion_tokens
      FROM days`,
    )
    .all() as {
    date: string;
    messages: number;
    tokens: number;
    prompt_tokens: number;
    completion_tokens: number;
  }[];

  const models = db
    .prepare(
      `SELECT model,
              COUNT(*) AS calls,
              COALESCE(SUM(prompt_tokens),0) AS prompt_tokens,
              COALESCE(SUM(completion_tokens),0) AS completion_tokens,
              COALESCE(SUM(total_tokens),0) AS tokens
       FROM usage_logs
       WHERE created_at >= datetime('now','-29 days')${modelFilter}
       GROUP BY model ORDER BY tokens DESC LIMIT 8`,
    )
    .all(...modelParams) as {
    model: string;
    calls: number;
    prompt_tokens: number;
    completion_tokens: number;
    tokens: number;
  }[];

  const topConversations = db
    .prepare(
      `SELECT CASE WHEN c.id IS NULL THEN '__deleted__' ELSE u.conversation_id END AS id,
              CASE WHEN c.id IS NULL THEN '已删除的会话' ELSE COALESCE(c.title, '已删除的会话') END AS title,
              COUNT(*) AS calls,
              COUNT(DISTINCT u.conversation_id) AS conversationCount,
              SUM(u.prompt_tokens) AS prompt_tokens,
              SUM(u.completion_tokens) AS completion_tokens,
              SUM(u.total_tokens) AS tokens
       FROM usage_logs u
       LEFT JOIN conversations c ON c.id = u.conversation_id
       WHERE u.conversation_id IS NOT NULL
         AND u.created_at >= datetime('now','-29 days')${model ? ' AND u.model = ?' : ''}
       GROUP BY CASE WHEN c.id IS NULL THEN '__deleted__' ELSE u.conversation_id END
       ORDER BY tokens DESC LIMIT 5`,
    )
    .all(...modelParams) as {
    id: string;
    title: string;
    calls: number;
    conversationCount: number;
    prompt_tokens: number;
    completion_tokens: number;
    tokens: number;
  }[];

  const heatmap = db
    .prepare(
      `WITH RECURSIVE days(d) AS (
        SELECT date('now','localtime','-364 days')
        UNION ALL SELECT date(d,'+1 day') FROM days WHERE d < date('now','localtime')
      )
      SELECT days.d AS date,
        COALESCE((SELECT SUM(u.total_tokens) FROM usage_logs u
          WHERE date(u.created_at,'localtime') = days.d${aliasModelFilter}), 0) AS tokens
      FROM days`,
    )
    .all(...modelParams) as { date: string; tokens: number }[];

  const recent = db
    .prepare(
      `SELECT id, title, updated_at FROM conversations ORDER BY updated_at DESC LIMIT 6`,
    )
    .all();

  res.json({
    filters: { model, providerId },
    granularity: hourly ? 'hour' : 'day' as 'hour' | 'day',
    counts,
    today: pack(today),
    week: pack(week),
    total: pack(total),
    range: {
      key: rangeKey,
      label: rangeDef.label,
      from: series[0]?.date || '',
      to: series[series.length - 1]?.date || '',
      ...pack(rangeRow),
    },
    embedding: {
      ...pack(embeddingRow),
      models: embeddingModels.map((m) => m.model),
    },
    pricing,
    daily: daily.map((d) => ({
      ...d,
      cost: costOf(d.prompt_tokens, d.completion_tokens, pricing),
    })),
    series: series.map((d) => ({
      ...d,
      cost: costOf(d.prompt_tokens, d.completion_tokens, pricing),
    })),
    models: models.map((m) => ({
      ...m,
      cost: costOf(m.prompt_tokens, m.completion_tokens, pricing),
    })),
    topConversations: topConversations.map((c) => ({
      ...c,
      cost: costOf(c.prompt_tokens, c.completion_tokens, pricing),
    })),
    heatmap,
    recent,
  });
});

statsRouter.get('/models', (_req, res) => {
  const rows = db
    .prepare(
      `SELECT model,
              COALESCE(SUM(total_tokens), 0) AS tokens,
              COUNT(*) AS calls
       FROM usage_logs
       WHERE model <> ''
       GROUP BY model
       ORDER BY tokens DESC LIMIT 50`,
    )
    .all() as { model: string; tokens: number; calls: number }[];

  // 模型 → 所属服务（按当前配置匹配，启用的服务优先）
  const providers = db
    .prepare(
      `SELECT id, name, chat_model FROM providers
       ORDER BY is_active DESC, updated_at DESC`,
    )
    .all() as { id: string; name: string; chat_model: string }[];
  const providerOf = (model: string) => providers.find((p) => p.chat_model === model) ?? null;

  res.json({
    items: rows.map((r) => {
      const provider = providerOf(r.model);
      return { ...r, provider: provider?.name ?? null, providerId: provider?.id ?? null };
    }),
  });
});

statsRouter.get('/model-conversations', (req, res) => {
  const q = z
    .object({
      model: z.string().trim().max(120).optional(),
      providerId: z.string().trim().max(64).optional(),
      sort: z.enum(['tokens', 'active']).default('tokens'),
      limit: z.coerce.number().min(1).max(100).default(20),
    })
    .parse(req.query);

  let where = "u.conversation_id IS NOT NULL AND u.kind <> 'embedding'";
  const params: unknown[] = [];
  if (q.model) {
    where += ' AND u.model = ?';
    params.push(q.model);
  } else if (q.providerId) {
    where += ' AND u.model IN (SELECT chat_model FROM providers WHERE id = ?)';
    params.push(q.providerId);
  }

  const order =
    q.sort === 'active'
      ? 'last_used_at DESC, tokens DESC'
      : 'tokens DESC, last_used_at DESC';

  const rows = db
    .prepare(
      `SELECT CASE WHEN c.id IS NULL THEN '__deleted__' ELSE u.conversation_id END AS id,
              CASE WHEN c.id IS NULL THEN '已删除的会话' ELSE COALESCE(c.title, '已删除的会话') END AS title,
              COALESCE(c.model, '') AS conversationModel,
              c.group_id AS groupId,
              GROUP_CONCAT(DISTINCT u.model) AS models,
              COUNT(*) AS calls,
              COUNT(DISTINCT u.conversation_id) AS conversationCount,
              SUM(u.total_tokens) AS tokens,
              SUM(u.prompt_tokens) AS prompt_tokens,
              SUM(u.completion_tokens) AS completion_tokens,
              MIN(u.created_at) AS firstUsedAt,
              MAX(u.created_at) AS last_used_at,
              COALESCE(c.updated_at, '') AS updatedAt
       FROM usage_logs u
       LEFT JOIN conversations c ON c.id = u.conversation_id
       WHERE ${where}
       GROUP BY CASE WHEN c.id IS NULL THEN '__deleted__' ELSE u.conversation_id END
       ORDER BY ${order}
       LIMIT ?`,
    )
    .all(...params, q.limit) as {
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
    last_used_at: string;
    updatedAt: string;
  }[];

  const pricing = getPricingSettings();
  res.json({
    items: rows.map((r) => ({
      ...r,
      tokens: r.tokens ?? 0,
      prompt_tokens: r.prompt_tokens ?? 0,
      completion_tokens: r.completion_tokens ?? 0,
      lastUsedAt: r.last_used_at,
      cost: costOf(r.prompt_tokens ?? 0, r.completion_tokens ?? 0, pricing),
    })),
  });
});

statsRouter.get('/usage', (req, res) => {
  const q = z.object({ days: z.coerce.number().min(1).max(365).default(30) }).parse(req.query);
  const pricing = getPricingSettings();
  const rows = db
    .prepare(
      `SELECT u.id, u.kind, u.model, u.prompt_tokens, u.completion_tokens, u.total_tokens,
              u.conversation_id, COALESCE(c.title,'') AS conversation_title, u.created_at
       FROM usage_logs u
       LEFT JOIN conversations c ON c.id = u.conversation_id
       WHERE u.created_at >= datetime('now', ?)
       ORDER BY u.id DESC LIMIT 500`,
    )
    .all(`-${q.days} days`) as {
    id: number;
    kind: string;
    model: string;
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
    conversation_id: string | null;
    conversation_title: string;
    created_at: string;
  }[];
  res.json({
    items: rows.map((r) => ({
      ...r,
      cost: costOf(r.prompt_tokens, r.completion_tokens, pricing),
    })),
  });
});

statsRouter.get('/usage.csv', (req, res) => {
  const q = z.object({ days: z.coerce.number().min(1).max(365).default(30) }).parse(req.query);
  const pricing = getPricingSettings();
  const rows = db
    .prepare(
      `SELECT u.kind, u.model, u.prompt_tokens, u.completion_tokens, u.total_tokens,
              COALESCE(c.title,'') AS conversation_title, u.created_at
       FROM usage_logs u
       LEFT JOIN conversations c ON c.id = u.conversation_id
       WHERE u.created_at >= datetime('now', ?)
       ORDER BY u.id DESC`,
    )
    .all(`-${q.days} days`) as {
    kind: string;
    model: string;
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
    conversation_title: string;
    created_at: string;
  }[];

  const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [
    ['时间', '类型', '模型', '输入tokens', '输出tokens', '总tokens', '会话', `费用(${pricing.currency})`]
      .map(esc)
      .join(','),
    ...rows.map((r) =>
      [
        r.created_at,
        r.kind,
        r.model,
        r.prompt_tokens,
        r.completion_tokens,
        r.total_tokens,
        r.conversation_title,
        costOf(r.prompt_tokens, r.completion_tokens, pricing).toFixed(6),
      ]
        .map(esc)
        .join(','),
    ),
  ];

  const filename = encodeURIComponent(`usage-${new Date().toISOString().slice(0, 10)}.csv`);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${filename}`);
  res.send('\uFEFF' + lines.join('\r\n'));
});

statsRouter.get('/conversations', (_req, res) => {
  const rows = db
    .prepare(
      `SELECT c.id, c.title,
              COALESCE(m.message_count, 0) AS messageCount,
              COALESCE(u.tokens, 0) AS tokens,
              c.created_at AS createdAt, c.updated_at AS updatedAt
       FROM conversations c
       LEFT JOIN (SELECT conversation_id, COUNT(*) AS message_count
                    FROM messages GROUP BY conversation_id) m
         ON m.conversation_id = c.id
       LEFT JOIN (SELECT conversation_id, SUM(total_tokens) AS tokens
                    FROM usage_logs WHERE conversation_id IS NOT NULL
                   GROUP BY conversation_id) u
         ON u.conversation_id = c.id
       ORDER BY c.updated_at DESC LIMIT 200`,
    )
    .all();
  res.json({ items: rows });
});

statsRouter.get('/messages', (req, res) => {
  const q = z
    .object({
      keyword: z.string().trim().max(200).optional(),
      limit: z.coerce.number().min(1).max(300).default(100),
    })
    .parse(req.query);
  const like = q.keyword ? `%${q.keyword}%` : null;
  const rows = db
    .prepare(
      `SELECT m.id, m.conversation_id AS conversationId,
              COALESCE(c.title,'') AS conversationTitle,
              m.role, substr(m.content, 1, 200) AS content, m.created_at AS createdAt
       FROM messages m
       LEFT JOIN conversations c ON c.id = m.conversation_id
       ${like ? 'WHERE m.content LIKE ? OR c.title LIKE ?' : ''}
       ORDER BY m.created_at DESC, m.rowid DESC LIMIT ?`,
    )
    .all(...(like ? [like, like, q.limit] : [q.limit]));
  res.json({ items: rows });
});

statsRouter.get('/chunks', (req, res) => {
  const q = z
    .object({
      keyword: z.string().trim().max(200).optional(),
      limit: z.coerce.number().min(1).max(300).default(100),
    })
    .parse(req.query);
  const like = q.keyword ? `%${q.keyword}%` : null;
  const rows = db
    .prepare(
      `SELECT c.id, c.doc_id AS docId, d.title AS docTitle, k.name AS kbName, c.idx,
              LENGTH(c.content) AS chars, substr(c.content, 1, 200) AS preview,
              COALESCE(c.created_at, d.created_at, '') AS createdAt
       FROM chunks c
       JOIN documents d ON d.id = c.doc_id
       JOIN knowledge_bases k ON k.id = c.kb_id
       ${like ? 'WHERE c.content LIKE ? OR d.title LIKE ?' : ''}
       ORDER BY c.id DESC LIMIT ?`,
    )
    .all(...(like ? [like, like, q.limit] : [q.limit]));
  res.json({ items: rows });
});

