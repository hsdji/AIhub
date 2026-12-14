import { db, newId } from '../db';
import { currentEmbedSignature, embeddingReady } from './modelroles';

export interface ChildRow {
  id: string;
  name: string;
  grade: string;
  avatar: string;
  color: string;
  pin_hash: string;
  sort: number;
  created_at: string;
  updated_at: string;
}

export interface StudentKbRow {
  id: string;
  name: string;
  subject: string;
  child_id: string;
  created_at: string;
  updated_at: string;
}

export function childById(id: string): ChildRow | undefined {
  return db.prepare('SELECT * FROM children WHERE id = ?').get(id) as ChildRow | undefined;
}

export function listChildren(): ChildRow[] {
  return db
    .prepare('SELECT * FROM children ORDER BY sort ASC, created_at ASC')
    .all() as ChildRow[];
}

export function createChild(input: { name: string; grade?: string; avatar?: string; color?: string }): string {
  const id = newId();
  const next = db.prepare('SELECT COALESCE(MAX(sort), 0) + 1 AS n FROM children').get() as { n: number };
  db.prepare(
    'INSERT INTO children (id, name, grade, avatar, color, sort) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, input.name, input.grade || '', input.avatar || '', input.color || '', next.n);
  return id;
}

export function updateChild(
  id: string,
  patch: { name?: string; grade?: string; avatar?: string; color?: string; sort?: number },
): void {
  db.prepare(
    `UPDATE children SET name = COALESCE(?, name), grade = COALESCE(?, grade),
       avatar = COALESCE(?, avatar), color = COALESCE(?, color), sort = COALESCE(?, sort),
       updated_at = datetime('now') WHERE id = ?`,
  ).run(
    patch.name ?? null,
    patch.grade ?? null,
    patch.avatar ?? null,
    patch.color ?? null,
    patch.sort ?? null,
    id,
  );
  // 学生库名带上了孩子名字，改名后同步，避免资料库里出现旧名字
  if (patch.name) {
    const kbs = studentKbs(id);
    const rename = db.prepare("UPDATE knowledge_bases SET name = ?, updated_at = datetime('now') WHERE id = ?");
    kbs.forEach((kb) => rename.run(`${patch.name} · ${kb.subject}`, kb.id));
  }
}

export function studentKbs(childId: string, subject?: string): StudentKbRow[] {
  const rows = subject
    ? db
        .prepare(
          "SELECT id, name, subject, child_id, created_at, updated_at FROM knowledge_bases WHERE kind='student' AND child_id = ? AND subject = ? ORDER BY created_at ASC",
        )
        .all(childId, subject)
    : db
        .prepare(
          "SELECT id, name, subject, child_id, created_at, updated_at FROM knowledge_bases WHERE kind='student' AND child_id = ? ORDER BY created_at ASC",
        )
        .all(childId);
  return rows as StudentKbRow[];
}

/** 学习模块的检索范围：只给孩子自己、指定学科的资料库，绝不混入通用知识库 */
export function childKbIds(childId: string, subject?: string): string[] {
  return studentKbs(childId, subject).map((kb) => kb.id);
}

/**
 * 允许讲解引用的材料：家长关掉开关的、答案类默认关的、音视频都不进检索。
 * 空的 id 列表表示「这个范围没有可引用材料」，调用方应直接返回空结果。
 */
export function citationDocIds(childId: string, subject?: string): string[] {
  const params: string[] = [childId];
  let subjectSql = '';
  if (subject) {
    subjectSql = ' AND k.subject = ?';
    params.push(subject);
  }
  const rows = db
    .prepare(
      `SELECT d.id FROM documents d JOIN knowledge_bases k ON k.id = d.kb_id
        WHERE k.kind = 'student' AND k.child_id = ?${subjectSql}
          AND d.allow_citation = 1 AND d.media_kind = '' AND d.status = 'ready' AND d.source_type <> 'photo-question'`,
    )
    .all(...params) as { id: string }[];
  return rows.map((row) => row.id);
}

export interface EmbedStatus {
  canEmbed: boolean;
  signature: string;
  totalChunks: number;
  embeddedChunks: number;
  staleDocs: number;
}

/** 向量库状态：能不能生成向量、已有多少段向量、还有多少文档要重建 */
export function embedStatusForKbs(kbIds: string[]): EmbedStatus {
  const signature = currentEmbedSignature();
  const canEmbed = Boolean(signature) && embeddingReady();
  if (!kbIds.length) {
    return { canEmbed, signature, totalChunks: 0, embeddedChunks: 0, staleDocs: 0 };
  }
  const ph = kbIds.map(() => '?').join(',');
  const chunks = db
    .prepare(
      `SELECT COUNT(*) AS total, SUM(embedding IS NOT NULL) AS embedded
         FROM chunks WHERE kb_id IN (${ph})`,
    )
    .get(...kbIds) as { total: number; embedded: number | null };
  const docs = db
    .prepare(
      `SELECT COUNT(*) AS stale FROM documents
        WHERE kb_id IN (${ph}) AND chunk_count > 0 AND (embed_sig = '' OR embed_sig <> ?)`,
    )
    .get(...kbIds, signature) as { stale: number };
  return {
    canEmbed,
    signature,
    totalChunks: chunks.total || 0,
    embeddedChunks: chunks.embedded || 0,
    staleDocs: docs.stale || 0,
  };
}

/** 每个孩子 × 学科一本学生资料库，不存在则创建；返回库 id */
export function ensureStudentKb(child: { id: string; name: string }, subject: string): string {
  const existing = studentKbs(child.id, subject)[0];
  if (existing) return existing.id;
  const id = newId();
  db.prepare(
    "INSERT INTO knowledge_bases (id, name, description, kind, child_id, subject) VALUES (?, ?, '', 'student', ?, ?)",
  ).run(id, `${child.name} · ${subject}`, child.id, subject);
  return id;
}

/** 删除孩子：连带删掉他的学生知识库、文档和磁盘上的原文/媒体文件 */
export function deleteChildData(childId: string, removeFiles: (docId: string) => void): void {
  const kbs = studentKbs(childId);
  if (kbs.length) {
    const ph = kbs.map(() => '?').join(',');
    const docs = db
      .prepare(`SELECT id FROM documents WHERE kb_id IN (${ph})`)
      .all(...kbs.map((kb) => kb.id)) as { id: string }[];
    docs.forEach((doc) => removeFiles(doc.id));
  }
  db.prepare('DELETE FROM knowledge_bases WHERE kind = ? AND child_id = ?').run('student', childId);
  // 讲题、错题、练习、听写都是孩子私有数据，删档案时一并清掉
  db.prepare('DELETE FROM tutor_messages WHERE session_id IN (SELECT id FROM tutor_sessions WHERE child_id = ?)').run(
    childId,
  );
  db.prepare('DELETE FROM tutor_sessions WHERE child_id = ?').run(childId);
  db.prepare('DELETE FROM kid_mistakes WHERE child_id = ?').run(childId);
  db.prepare('DELETE FROM kid_practices WHERE child_id = ?').run(childId);
  db.prepare('DELETE FROM kid_question_bank WHERE child_id = ?').run(childId);
  db.prepare('DELETE FROM kid_question_bank_weeks WHERE child_id = ?').run(childId);
  db.prepare('DELETE FROM kid_question_bank_floor_jobs WHERE child_id = ?').run(childId);
  db.prepare('DELETE FROM dict_lists WHERE child_id = ?').run(childId);
  db.prepare('DELETE FROM dict_sessions WHERE child_id = ?').run(childId);
  // 学科清单与单元进度属于这个孩子，删档案时一起走，否则重建同名孩子会带着旧进度
  db.prepare('DELETE FROM units WHERE child_id = ?').run(childId);
  db.prepare('DELETE FROM subjects WHERE child_id = ?').run(childId);
  db.prepare('DELETE FROM children WHERE id = ?').run(childId);
}

export interface ChildSummary {
  id: string;
  name: string;
  grade: string;
  avatar: string;
  color: string;
  sort: number;
  hasPin: boolean;
  materialCount: number;
  readyCount: number;
  unresolvedMistakes: number;
  stars: number;
  dictLists: number;
  /** 学科清单条数（新建但还没传资料的学科也算） */
  subjectCount: number;
  /** 全学科单元进度：已掌握 / 总单元，首页一句话说明「学到哪儿了」 */
  unitsDone: number;
  unitsTotal: number;
  /** 星星小铺里等家长兑现的奖励数，家长首页用来提醒 */
  pendingRewards: number;
  createdAt: string;
}

export function childSummaries(): ChildSummary[] {
  return listChildren().map((child) => {
    const stats = db
      .prepare(
        `SELECT COUNT(*) AS total,
           SUM(CASE WHEN d.status = 'ready' THEN 1 ELSE 0 END) AS ready,
           COUNT(DISTINCT k.subject) AS subjects,
           (SELECT COUNT(*) FROM subjects s WHERE s.child_id = ?) AS subject_rows,
           (SELECT COUNT(*) FROM units u WHERE u.child_id = ?) AS units_total,
           (SELECT COUNT(*) FROM units u WHERE u.child_id = ? AND u.state = 'ok') AS units_done
         FROM knowledge_bases k
         LEFT JOIN documents d ON d.kb_id = k.id
         WHERE k.kind = 'student' AND k.child_id = ?`,
      )
      .get(child.id, child.id, child.id, child.id) as {
      total: number;
      ready: number | null;
      subjects: number;
      subject_rows: number;
      units_total: number;
      units_done: number;
    };
    const progress = db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM kid_mistakes WHERE child_id = ? AND resolved = 0) AS open_mistakes,
           (SELECT COALESCE(SUM(correct), 0) FROM kid_practices WHERE child_id = ?) +
           (SELECT COALESCE(SUM(right_count), 0) FROM dict_sessions WHERE child_id = ?) +
           (SELECT COALESCE(SUM(stars), 0) FROM kid_star_credits WHERE child_id = ?) AS stars,
           (SELECT COUNT(*) FROM dict_lists WHERE child_id = ?) AS dict_lists,
           (SELECT COUNT(*) FROM star_redemptions WHERE child_id = ? AND status = 'pending') AS pending_rewards`,
      )
      .get(child.id, child.id, child.id, child.id, child.id, child.id) as {
      open_mistakes: number;
      stars: number;
      dict_lists: number;
      pending_rewards: number;
    };
    return {
      id: child.id,
      name: child.name,
      grade: child.grade,
      avatar: child.avatar,
      color: child.color,
      sort: child.sort,
      hasPin: Boolean(child.pin_hash),
      materialCount: stats.total || 0,
      readyCount: stats.ready || 0,
      subjectCount: stats.subject_rows || stats.subjects || 0,
      unresolvedMistakes: progress.open_mistakes || 0,
      stars: progress.stars || 0,
      dictLists: progress.dict_lists || 0,
      unitsDone: stats.units_done || 0,
      unitsTotal: stats.units_total || 0,
      pendingRewards: progress.pending_rewards || 0,
      createdAt: child.created_at,
    };
  });
}
