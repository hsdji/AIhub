import { db, getSetting, newId, saveSetting } from '../db';
import { HttpError } from '../http';

/**
 * 笔记模块：手动笔记、知识扩展、视频笔记共用一张表，靠 note_links 关联到
 * 知识库 / 文档 / 错题 / 练习 / 视频 / 扩展条目，删除对象时关联自动清理。
 */

export const NOTE_TARGET_TYPES = ['knowledge', 'document', 'mistake', 'practice', 'question', 'video', 'extension'] as const;
export type NoteTargetType = (typeof NOTE_TARGET_TYPES)[number];

export interface NoteRow {
  id: string;
  title: string;
  content: string;
  category: string;
  tags: string;
  source: string;
  kb_id: string;
  starred: number;
  created_at: string;
  updated_at: string;
}

export interface NoteLinkRow {
  note_id: string;
  target_type: string;
  target_id: string;
  label: string;
}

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
  title?: string;
  content?: string;
  category?: string;
  tags?: string[];
  source?: string;
  kbId?: string;
  starred?: boolean;
  links?: Partial<Record<NoteTargetType, string[]>> | NoteLink[];
}

const CATEGORY_KEY = 'note_categories';
const CATEGORY_MAX = 30;

function jsonList(value: string): string[] {
  try {
    const parsed = JSON.parse(value || '[]');
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string' && Boolean(item.trim())).slice(0, 20)
      : [];
  } catch {
    return [];
  }
}

function cleanTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) return [];
  return Array.from(
    new Set(tags.map((tag) => String(tag).trim().slice(0, 20)).filter(Boolean)),
  ).slice(0, 12);
}

function normalizeTitle(title: string): string {
  const clean = (title || '').trim();
  if (!clean) throw new HttpError(400, '笔记标题不能为空');
  return clean.slice(0, 120);
}

/** 关联对象统一收敛成 [{targetType, targetId, label}]，非法类型直接拒绝 */
function normalizeLinks(input: NoteInput['links']): NoteLink[] {
  if (!input) return [];
  const out: NoteLink[] = [];
  const push = (targetType: string, targetId: string, label = '') => {
    if (!NOTE_TARGET_TYPES.includes(targetType as NoteTargetType)) return;
    const id = String(targetId || '').trim().slice(0, 80);
    if (!id) return;
    if (out.some((item) => item.targetType === targetType && item.targetId === id)) return;
    out.push({ targetType: targetType as NoteTargetType, targetId: id, label: label.slice(0, 120) });
  };
  if (Array.isArray(input)) {
    input.forEach((item) => push(String(item.targetType), String(item.targetId), String(item.label || '')));
  } else {
    Object.entries(input).forEach(([targetType, ids]) => {
      (Array.isArray(ids) ? ids : []).forEach((id) => push(targetType, String(id)));
    });
  }
  return out.slice(0, 40);
}

const KNOWN_LABELS: Record<string, string> = {
  knowledge: '知识库',
  document: '文档',
  mistake: '错题',
  practice: '练习',
  question: '题目',
  video: '视频',
  extension: '知识扩展',
};

/** 关联对象的展示名，供笔记详情和「相关笔记」列表渲染 */
export function targetLabel(targetType: string, targetId: string): string {
  const table: Record<string, { sql: string; column: string }> = {
    knowledge: { sql: 'SELECT name AS label FROM knowledge_bases WHERE id = ?', column: 'label' },
    document: { sql: 'SELECT title AS label FROM documents WHERE id = ?', column: 'label' },
    mistake: { sql: 'SELECT question AS label FROM mistakes WHERE id = ?', column: 'label' },
    practice: { sql: 'SELECT title AS label FROM practice_sets WHERE id = ?', column: 'label' },
    question: { sql: 'SELECT stem AS label FROM practice_questions WHERE id = ?', column: 'label' },
    video: { sql: 'SELECT title AS label FROM videos WHERE id = ?', column: 'label' },
    extension: { sql: 'SELECT title AS label FROM extension_items WHERE id = ?', column: 'label' },
  };
  const entry = table[targetType];
  if (!entry) return '';
  try {
    const row = db.prepare(entry.sql).get(targetId) as { label: string } | undefined;
    return (row?.label || '').replace(/\s+/g, ' ').slice(0, 80);
  } catch {
    return '';
  }
}

function linksOf(noteId: string): NoteLink[] {
  const rows = db
    .prepare('SELECT note_id, target_type, target_id, label FROM note_links WHERE note_id = ? ORDER BY created_at ASC')
    .all(noteId) as NoteLinkRow[];
  return rows.map((row) => ({
    targetType: row.target_type as NoteTargetType,
    targetId: row.target_id,
    label: row.label || targetLabel(row.target_type, row.target_id) || KNOWN_LABELS[row.target_type] || '',
  }));
}

function toNote(row: NoteRow & { kb_name?: string }): Note {
  return {
    id: row.id,
    title: row.title,
    content: row.content,
    category: row.category,
    tags: jsonList(row.tags),
    source: row.source,
    kbId: row.kb_id,
    kbName: row.kb_name || '',
    starred: row.starred === 1,
    links: linksOf(row.id),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const SELECT = `SELECT n.*, k.name AS kb_name FROM notes n
  LEFT JOIN knowledge_bases k ON k.id = n.kb_id`;

function replaceLinks(noteId: string, links: NoteLink[]): void {
  db.prepare('DELETE FROM note_links WHERE note_id = ?').run(noteId);
  const insert = db.prepare(
    'INSERT OR IGNORE INTO note_links (note_id, target_type, target_id, label) VALUES (?, ?, ?, ?)',
  );
  db.transaction(() => {
    links.forEach((link) => insert.run(noteId, link.targetType, link.targetId, link.label || targetLabel(link.targetType, link.targetId)));
  })();
}

export interface NoteFilter {
  category?: string;
  query?: string;
  kbId?: string;
  targetType?: string;
  targetId?: string;
  starredOnly?: boolean;
  limit?: number;
  offset?: number;
}

export function listNotes(filter: NoteFilter): { items: Note[]; total: number } {
  const where: string[] = [];
  const params: unknown[] = [];
  if (filter.category && filter.category !== 'all') {
    where.push('n.category = ?');
    params.push(filter.category);
  }
  if (!filter.category && filter.category !== undefined) where.push("n.category = ''");
  if (filter.kbId) {
    where.push('n.kb_id = ?');
    params.push(filter.kbId);
  }
  if (filter.starredOnly) where.push('n.starred = 1');
  if (filter.query?.trim()) {
    where.push('(n.title LIKE ? OR n.content LIKE ? OR n.tags LIKE ?)');
    const like = `%${filter.query.trim().slice(0, 60)}%`;
    params.push(like, like, like);
  }
  if (filter.targetType && filter.targetId) {
    where.push('EXISTS (SELECT 1 FROM note_links l WHERE l.note_id = n.id AND l.target_type = ? AND l.target_id = ?)');
    params.push(filter.targetType, filter.targetId);
  }
  const clause = where.length ? ` WHERE ${where.join(' AND ')}` : '';
  const total = (db.prepare(`SELECT COUNT(*) AS n FROM notes n${clause}`).get(...params) as { n: number }).n;
  const rows = db
    .prepare(`${SELECT}${clause} ORDER BY n.starred DESC, n.updated_at DESC LIMIT ? OFFSET ?`)
    .all(...params, Math.min(200, Math.max(1, filter.limit ?? 50)), Math.max(0, filter.offset ?? 0)) as (NoteRow & { kb_name: string })[];
  return { items: rows.map(toNote), total };
}

export function getNote(id: string): Note {
  const row = db.prepare(`${SELECT} WHERE n.id = ?`).get(id) as (NoteRow & { kb_name: string }) | undefined;
  if (!row) throw new HttpError(404, '笔记不存在');
  return toNote(row);
}

export function createNote(input: NoteInput): Note {
  const title = normalizeTitle(input.title || '');
  if (input.kbId && !db.prepare('SELECT id FROM knowledge_bases WHERE id = ?').get(input.kbId)) {
    throw new HttpError(400, '知识库不存在');
  }
  const links = normalizeLinks(input.links);
  const category = (input.category || '').trim().slice(0, 20);
  const id = newId();
  db.prepare(
    `INSERT INTO notes (id, title, content, category, tags, source, kb_id, starred)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    title,
    (input.content || '').slice(0, 20000),
    category,
    JSON.stringify(cleanTags(input.tags)),
    (input.source || 'manual').slice(0, 20),
    input.kbId || '',
    input.starred ? 1 : 0,
  );
  if (links.length) replaceLinks(id, links);
  if (category) saveNoteCategories(Array.from(new Set([...listNoteCategories(), category])));
  return getNote(id);
}

export function updateNote(id: string, input: NoteInput): Note {
  const row = db.prepare('SELECT id FROM notes WHERE id = ?').get(id) as { id: string } | undefined;
  if (!row) throw new HttpError(404, '笔记不存在');
  const sets: string[] = [];
  const params: unknown[] = [];
  const put = (column: string, value: unknown) => {
    sets.push(`${column} = ?`);
    params.push(value);
  };
  if (typeof input.title === 'string') put('title', normalizeTitle(input.title));
  if (typeof input.content === 'string') put('content', input.content.slice(0, 20000));
  if (typeof input.category === 'string') {
    const category = input.category.trim().slice(0, 20);
    put('category', category);
    if (category) saveNoteCategories(Array.from(new Set([...listNoteCategories(), category])));
  }
  if (Array.isArray(input.tags)) put('tags', JSON.stringify(cleanTags(input.tags)));
  if (typeof input.kbId === 'string') put('kb_id', input.kbId.trim());
  if (typeof input.starred === 'boolean') put('starred', input.starred ? 1 : 0);
  if (sets.length) {
    sets.push("updated_at = datetime('now')");
    db.prepare(`UPDATE notes SET ${sets.join(', ')} WHERE id = ?`).run(...params, id);
  }
  if (input.links) replaceLinks(id, normalizeLinks(input.links));
  return getNote(id);
}

export function deleteNote(id: string): void {
  const row = db.prepare('SELECT id FROM notes WHERE id = ?').get(id) as { id: string } | undefined;
  if (!row) throw new HttpError(404, '笔记不存在');
  db.prepare('DELETE FROM notes WHERE id = ?').run(id);
  db.prepare('DELETE FROM note_links WHERE note_id = ?').run(id);
}

/** 追加关联：视频/错题页面上的「记笔记并关联」走这个入口，避免整份覆盖 */
export function linkNote(noteId: string, targetType: string, targetId: string, label = ''): Note {
  if (!db.prepare('SELECT id FROM notes WHERE id = ?').get(noteId)) throw new HttpError(404, '笔记不存在');
  const links = normalizeLinks([{ targetType, targetId, label } as NoteLink]);
  if (!links.length) throw new HttpError(400, '关联对象类型不支持');
  replaceLinks(noteId, [...linksOf(noteId), ...links]);
  db.prepare("UPDATE notes SET updated_at = datetime('now') WHERE id = ?").run(noteId);
  return getNote(noteId);
}

export function unlinkNote(noteId: string, targetType: string, targetId: string): Note {
  db.prepare('DELETE FROM note_links WHERE note_id = ? AND target_type = ? AND target_id = ?').run(
    noteId,
    targetType,
    targetId,
  );
  return getNote(noteId);
}

/** 某个对象（视频、错题…）下的全部笔记，APP 播放页和详情页都用它 */
export function notesForTarget(targetType: string, targetId: string, limit = 50): Note[] {
  const rows = db
    .prepare(
      `${SELECT} WHERE EXISTS (SELECT 1 FROM note_links l WHERE l.note_id = n.id AND l.target_type = ? AND l.target_id = ?)
       ORDER BY n.updated_at DESC LIMIT ?`,
    )
    .all(targetType, targetId, Math.min(200, Math.max(1, limit))) as (NoteRow & { kb_name: string })[];
  return rows.map(toNote);
}

export function listNoteCategories(): string[] {
  const saved = getSetting<{ items?: string[] }>(CATEGORY_KEY, { items: [] });
  return (Array.isArray(saved.items) ? saved.items : [])
    .map((item) => String(item).trim().slice(0, 20))
    .filter(Boolean)
    .slice(0, CATEGORY_MAX);
}

export function saveNoteCategories(list: string[]): string[] {
  const clean = Array.from(new Set(list.map((item) => String(item).trim().slice(0, 20)).filter(Boolean))).slice(
    0,
    CATEGORY_MAX,
  );
  saveSetting(CATEGORY_KEY, { items: clean });
  return clean;
}

export function noteCategoriesInUse(): string[] {
  return (
    db.prepare("SELECT DISTINCT category FROM notes WHERE category <> ''").all() as { category: string }[]
  ).map((row) => row.category);
}

export function allNoteCategories(): { name: string; count: number }[] {
  const counts = new Map<string, number>();
  (db.prepare('SELECT category, COUNT(*) AS n FROM notes WHERE category <> ? GROUP BY category').all('') as {
    category: string;
    n: number;
  }[]).forEach((row) => counts.set(row.category, row.n));
  const names = Array.from(new Set([...listNoteCategories(), ...noteCategoriesInUse()]));
  return names.map((name) => ({ name, count: counts.get(name) || 0 }));
}
