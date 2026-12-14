import { z } from 'zod';
import { db, newId } from '../db';
import { HttpError } from '../http';
import { completeJson } from './llm';
import { retrieveChunks } from './rag';
import { keywordQuery, searchWeb, type WebSearchResult } from './websearch';
import { createNote, deleteNote } from './notes';

/**
 * 知识扩展：以知识库为锚点，按学段联网搜索竞赛 / 拓展资料（奥数、思维、实验…），
 * 再由模型整理成「讲一道题 + 知识点 + 迁移练习」的条目，同时落成笔记便于检索。
 */

export const EXTENSION_MODULES = ['奥数', '思维训练', '实验探究', '阅读理解', '英语拓展', '科技前沿', '人文素养'];
export const EXTENSION_STAGES = ['学前', '小学', '初中', '高中', '成人'];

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
  sources: WebSearchResult[];
  noteId: string;
  status: string;
  error: string;
  createdAt: string;
  updatedAt: string;
}

interface ItemRow {
  id: string;
  kb_id: string;
  module: string;
  stage: string;
  title: string;
  summary: string;
  content: string;
  difficulty: number;
  tags: string;
  sources: string;
  note_id: string;
  status: string;
  error: string;
  created_at: string;
  updated_at: string;
  kb_name: string;
}

function jsonList(value: string): string[] {
  try {
    const parsed = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed.map(String).filter(Boolean).slice(0, 12) : [];
  } catch {
    return [];
  }
}

function jsonSources(value: string): WebSearchResult[] {
  try {
    const parsed = JSON.parse(value || '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item) => item && typeof item.url === 'string')
      .slice(0, 8)
      .map((item) => ({
        title: String(item.title || '').slice(0, 200),
        url: String(item.url).slice(0, 500),
        snippet: String(item.snippet || '').slice(0, 500),
      }));
  } catch {
    return [];
  }
}

function toItem(row: ItemRow): ExtensionItem {
  return {
    id: row.id,
    kbId: row.kb_id,
    kbName: row.kb_name || '',
    module: row.module,
    stage: row.stage,
    title: row.title,
    summary: row.summary,
    content: row.content,
    difficulty: row.difficulty,
    tags: jsonList(row.tags),
    sources: jsonSources(row.sources),
    noteId: row.note_id,
    status: row.status,
    error: row.error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const SELECT = `SELECT e.*, k.name AS kb_name FROM extension_items e
  LEFT JOIN knowledge_bases k ON k.id = e.kb_id`;

export function listExtensions(filter: { kbId?: string; module?: string; stage?: string; query?: string; limit?: number } = {}): ExtensionItem[] {
  const where: string[] = [];
  const params: unknown[] = [];
  if (filter.kbId) {
    where.push('e.kb_id = ?');
    params.push(filter.kbId);
  }
  if (filter.module && filter.module !== 'all') {
    where.push('e.module = ?');
    params.push(filter.module);
  }
  if (filter.stage && filter.stage !== 'all') {
    where.push('e.stage = ?');
    params.push(filter.stage);
  }
  if (filter.query?.trim()) {
    where.push('(e.title LIKE ? OR e.content LIKE ? OR e.tags LIKE ?)');
    const like = `%${filter.query.trim().slice(0, 50)}%`;
    params.push(like, like, like);
  }
  const clause = where.length ? ` WHERE ${where.join(' AND ')}` : '';
  const rows = db
    .prepare(`${SELECT}${clause} ORDER BY e.updated_at DESC LIMIT ?`)
    .all(...params, Math.min(100, filter.limit ?? 30)) as ItemRow[];
  return rows.map(toItem);
}

export function getExtension(id: string): ExtensionItem {
  const row = db.prepare(`${SELECT} WHERE e.id = ?`).get(id) as ItemRow | undefined;
  if (!row) throw new HttpError(404, '扩展条目不存在');
  return toItem(row);
}

export function deleteExtension(id: string): void {
  const row = db.prepare('SELECT id, note_id FROM extension_items WHERE id = ?').get(id) as
    | { id: string; note_id: string }
    | undefined;
  if (!row) throw new HttpError(404, '扩展条目不存在');
  db.prepare('DELETE FROM extension_items WHERE id = ?').run(id);
  // 其他笔记里指向这条扩展的关联也要一起清掉，避免留下点不开的死链
  db.prepare("DELETE FROM note_links WHERE target_type = 'extension' AND target_id = ?").run(id);
  if (row.note_id) {
    try {
      deleteNote(row.note_id);
    } catch {
      // 笔记可能已被用户删除
    }
  }
}

const PRIVATE_HOST_RE =
  /^(localhost|.*\.local|127\.|10\.|192\.168\.|169\.254\.|0\.|::1|f[cd][0-9a-f]{2}:|\[::1\])/i;

function htmlToText(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|iframe|head)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(br|hr)\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|section|article|li|tr|h[1-6]|blockquote|pre|table)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 抓取网页正文做参考材料：拒绝内网地址、只取 html/text、限时截断 */
async function fetchPageText(url: string, maxChars = 4000): Promise<string> {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return '';
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') return '';
  if (PRIVATE_HOST_RE.test(target.hostname)) return '';
  try {
    const res = await fetch(target, {
      redirect: 'follow',
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; aihub-kb/1.0)', 'Accept-Language': 'zh-CN,zh;q=0.9' },
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) return '';
    const contentType = res.headers.get('content-type') || '';
    if (!/text\/html|text\/plain|application\/xhtml/.test(contentType)) return '';
    const raw = (await res.text()).slice(0, 1_500_000);
    const text = contentType.includes('html') || /^\s*<(!doctype|html)/i.test(raw) ? htmlToText(raw) : raw.trim();
    return text.slice(0, maxChars);
  } catch {
    return '';
  }
}

const rawExtensionSchema = z.object({
  title: z.string().default(''),
  items: z
    .array(
      z.object({
        title: z.string().default(''),
        summary: z.string().default(''),
        content: z.string().default(''),
        difficulty: z.coerce.number().default(3),
        tags: z.array(z.string()).default([]),
      }),
    )
    .default([]),
});

const EXTENSION_SYSTEM = `你是一名学科竞赛教练兼拓展课老师。请把联网检索到的资料整理成「知识扩展」条目，只输出一个 JSON 对象，不要解释或代码围栏。
JSON 结构必须严格如下：
{
  "title": "这批扩展的标题",
  "items": [
    {
      "title": "单个拓展主题（如：鸡兔同笼的三种解法）",
      "summary": "40 字以内说清楚这个条目讲什么",
      "content": "Markdown 正文：1) 知识点说明；2) 一道典型竞赛/拓展例题（含题干）；3) 逐步解析；4) 一道迁移练习题（只给题目，答案附在最后）",
      "difficulty": 1 到 5 的整数,
      "tags": ["标签，最多 4 个"]
    }
  ]
}
要求：贴合给定学段，不要超纲；例题要有真实竞赛风格但可讲解；不要编造来源里没有的机构名称或赛事年份；全部中文。`;

export interface ExtensionInput {
  kbId?: string;
  module?: string;
  stage?: string;
  topic?: string;
  count?: number;
  /** 知识库检索到的锚点资料，用来把扩展内容和用户自己的知识库对齐 */
  anchor?: string;
  createNotes?: boolean;
  /** 跳过联网检索（测试或离线场景），只用 anchor 生成 */
  offline?: boolean;
  signal?: AbortSignal;
}

export interface ExtensionGeneration {
  items: ExtensionItem[];
  searched: WebSearchResult[];
  title: string;
}

/** 联网搜索该学段该模块的竞赛/拓展资料，整理成条目并（可选）落成笔记 */
export async function generateExtensions(input: ExtensionInput): Promise<ExtensionGeneration> {
  const module = (input.module || '奥数').trim().slice(0, 20);
  const stage = (input.stage || '小学').trim().slice(0, 20);
  const topic = (input.topic || '').trim().slice(0, 100);
  const count = Math.min(6, Math.max(1, Math.round(input.count ?? 3)));
  if (input.kbId && !db.prepare('SELECT id FROM knowledge_bases WHERE id = ?').get(input.kbId)) {
    throw new HttpError(400, '知识库不存在');
  }

  let searched: WebSearchResult[] = [];
  const materials: string[] = [];
  // 没显式给锚点时，自动从知识库里检索相关段落，让扩展内容和用户自己的资料对齐
  let anchor = input.anchor || '';
  if (!anchor && input.kbId) {
    try {
      const chunks = await retrieveChunks([input.kbId], topic || `${module} 知识点`, { topK: 6 });
      anchor = chunks.map((chunk, i) => `[${i + 1}] ${chunk.docTitle}\n${chunk.content.slice(0, 900)}`).join('\n\n');
    } catch (err) {
      console.warn('[extension] 知识库锚点检索失败', err instanceof Error ? err.message : err);
    }
  }
  if (!input.offline) {
    const query = keywordQuery(`${topic || module} ${stage} ${module} 竞赛题 例题 解析`, 60) || `${stage} ${module} 竞赛题`;
    try {
      searched = await searchWeb(query, 6);
    } catch (err) {
      // 搜索不可用时不整体失败：退回纯模型生成，但要如实告知
      searched = [];
      materials.push(`（联网搜索失败：${err instanceof Error ? err.message.slice(0, 120) : '未知原因'}，以下按模型知识整理）`);
    }
    for (const result of searched.slice(0, 3)) {
      const text = await fetchPageText(result.url);
      materials.push(`【来源：${result.title}｜${result.url}】\n${(text || result.snippet).slice(0, 2500)}`);
    }
  } else {
    materials.push('（本次未联网，按模型已有知识整理）');
  }
  if (anchor.trim()) materials.push(`【用户知识库中的相关段落】\n${anchor.trim().slice(0, 6000)}`);

  const parsed = rawExtensionSchema.parse(
    await completeJson(
      [
        { role: 'system', content: EXTENSION_SYSTEM },
        {
          role: 'user',
          content: [
            `【学段】${stage}`,
            `【模块】${module}`,
            topic ? `【主题】${topic}` : `【主题】请覆盖该模块最常见的 3 类题型`,
            `【条目数量】${count}`,
            materials.length ? `【参考资料】\n${materials.join('\n\n---\n\n').slice(0, 14000)}` : '',
          ]
            .filter(Boolean)
            .join('\n\n'),
        },
      ],
      { maxTokens: Math.min(9000, 1200 + count * 1400), temperature: 0.5, kind: 'extension', signal: input.signal },
    ),
  );

  const batchTitle = (parsed.title || `${stage}${module}拓展`).trim().slice(0, 80);
  const items: ExtensionItem[] = [];
  for (const raw of parsed.items.slice(0, count)) {
    const title = (raw.title || '').trim().slice(0, 120);
    const content = (raw.content || '').trim();
    if (!title || content.length < 20) continue;
    const id = newId();
    db.prepare(
      `INSERT INTO extension_items (id, kb_id, module, stage, title, summary, content, difficulty, tags, sources, note_id, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', 'ready')`,
    ).run(
      id,
      input.kbId || '',
      module,
      stage,
      title,
      (raw.summary || '').trim().slice(0, 200),
      content.slice(0, 20000),
      Math.min(5, Math.max(1, Math.round(raw.difficulty || 3))),
      JSON.stringify(jsonListTags(raw.tags)),
      JSON.stringify(searched.slice(0, 6)),
    );
    // 先落扩展条目再建笔记，笔记关联的展示名才能查到真实标题
    if (input.createNotes !== false) {
      const note = createNote({
        title,
        content,
        category: module,
        tags: [stage, ...jsonListTags(raw.tags)],
        source: 'extension',
        kbId: input.kbId || '',
        links: { extension: [id] },
      });
      db.prepare("UPDATE extension_items SET note_id = ? WHERE id = ?").run(note.id, id);
    }
    items.push(getExtension(id));
  }
  if (!items.length) throw new HttpError(502, '模型没有返回可用的扩展条目，请重试或换个主题');
  return { items, searched, title: batchTitle };
}

function jsonListTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) return [];
  return Array.from(new Set(tags.map((tag) => String(tag).trim().slice(0, 20)).filter(Boolean))).slice(0, 8);
}

/** 模块下拉用：带上已生成的条目数，前端卡片显示「奥数 · 12 条」 */
export function extensionModuleStats() {
  const rows = db
    .prepare('SELECT module, COUNT(*) AS n FROM extension_items GROUP BY module')
    .all() as { module: string; n: number }[];
  const names = Array.from(new Set([...EXTENSION_MODULES, ...rows.map((row) => row.module).filter(Boolean)]));
  return names.map((name) => ({ name, count: rows.find((row) => row.module === name)?.n || 0 }));
}

/** 视频脚本用的素材：把某知识库的扩展条目拼成旁白素材 */
export function extensionDigest(kbId: string, module: string, limit = 4): string {
  const rows = db
    .prepare(
      `SELECT title, summary, content FROM extension_items
        WHERE (? = '' OR kb_id = ?) AND (? = '' OR module = ?)
        ORDER BY created_at DESC LIMIT ?`,
    )
    .all(kbId, kbId, module, module, Math.max(1, limit)) as { title: string; summary: string; content: string }[];
  return rows.map((row) => `【${row.title}】${row.summary}\n${row.content.slice(0, 800)}`).join('\n\n');
}
