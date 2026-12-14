import { db, newId } from '../db';
import { HttpError } from '../http';
import { ensureStudentKb, studentKbs, type ChildRow } from './children';

/**
 * 学科清单：一个孩子的学科由家长自由命名，可新建、改名、删除。
 * 语文 / 数学 / 英语 只是新建档案时的默认值，不是内置锁定项（转学、未开课都要能删）。
 *
 * 改名 = 全库跟随（材料、错题、练习、听写、单元进度、讲题会话一起换名），不留别名与历史名；
 * 删除 = 级联删掉这个学科的材料与记录，但不动孩子档案，也不删讲题会话里已有的历史文字。
 */

export const SUBJECT_NAME_MAX = 10;
export const DEFAULT_SUBJECTS = ['语文', '数学', '英语'];

export interface SubjectRow {
  id: string;
  child_id: string;
  name: string;
  sort: number;
  created_at: string;
  updated_at: string;
}

export interface SubjectView {
  id: string;
  name: string;
  sort: number;
  kbId: string;
  materialCount: number;
  readyCount: number;
  citableCount: number;
  unitCount: number;
  currentUnit: string;
  unresolvedMistakes: number;
  practiceCount: number;
  createdAt: string;
}

function normalizeName(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim().replace(/\s+/g, '') : '';
  if (!raw) throw new HttpError(400, '学科名称不能为空');
  if (raw.length > SUBJECT_NAME_MAX) {
    throw new HttpError(400, `学科名称最多 ${SUBJECT_NAME_MAX} 个字，写短一点更好用`);
  }
  return raw;
}

export function subjectRowByName(childId: string, name: string): SubjectRow | undefined {
  return db
    .prepare('SELECT * FROM subjects WHERE child_id = ? AND name = ?')
    .get(childId, name) as SubjectRow | undefined;
}

export function listSubjectRows(childId: string): SubjectRow[] {
  return db
    .prepare('SELECT * FROM subjects WHERE child_id = ? ORDER BY sort ASC, created_at ASC')
    .all(childId) as SubjectRow[];
}

export function listSubjects(childId: string): SubjectView[] {
  const rows = listSubjectRows(childId);
  const kbMap = new Map(studentKbs(childId).map((kb) => [kb.subject, kb.id]));
  const counts = db.prepare(
    `SELECT k.subject AS subject,
             COUNT(d.id) AS total,
             SUM(CASE WHEN d.status = 'ready' THEN 1 ELSE 0 END) AS ready,
             SUM(CASE WHEN d.allow_citation = 1 AND d.media_kind = '' THEN 1 ELSE 0 END) AS citable
       FROM knowledge_bases k LEFT JOIN documents d ON d.kb_id = k.id AND d.source_type <> 'photo-question'
      WHERE k.kind = 'student' AND k.child_id = ?
      GROUP BY k.subject`,
  );
  const stats = new Map<string, Record<string, string | number | null>>(
    (counts.all(childId) as Record<string, string | number | null>[]).map((row) => [
      String(row.subject),
      row,
    ]),
  );
  /** 单元数与在学单元不能挂在 knowledge_bases 上算：只按年级骨架生成过单元的学科还没有资料库行 */
  const unitStatRows = db
    .prepare(
      `SELECT subject, COUNT(*) AS n
       FROM units WHERE child_id = ? GROUP BY subject`,
    )
    .all(childId) as { subject: string; n: number }[];
  const unitStats = new Map(unitStatRows.map((row) => [row.subject, row]));
  const unitOrder = db
    .prepare(
      `SELECT subject, name FROM units WHERE child_id = ?
       ORDER BY CASE state WHEN 'now' THEN 0 WHEN 'weak' THEN 1 ELSE 2 END, order_idx DESC`,
    )
    .all(childId) as { subject: string; name: string }[];
  const currentUnit = new Map<string, string>();
  unitOrder.forEach((row) => {
    if (!currentUnit.has(row.subject)) currentUnit.set(row.subject, row.name);
  });
  const mistakeCount = db.prepare(
    'SELECT subject, COUNT(*) AS n FROM kid_mistakes WHERE child_id = ? AND resolved = 0 GROUP BY subject',
  );
  const openMistakes = new Map(
    (mistakeCount.all(childId) as { subject: string; n: number }[]).map((row) => [row.subject, row.n]),
  );
  const practiceCount = db.prepare(
    'SELECT subject, COUNT(*) AS n FROM kid_practices WHERE child_id = ? GROUP BY subject',
  );
  const practices = new Map(
    (practiceCount.all(childId) as { subject: string; n: number }[]).map((row) => [row.subject, row.n]),
  );

  return rows.map((row) => {
    const stat = stats.get(row.name) || {};
    return {
      id: row.id,
      name: row.name,
      sort: row.sort,
      kbId: kbMap.get(row.name) || '',
      materialCount: Number(stat.total) || 0,
      readyCount: Number(stat.ready) || 0,
      citableCount: Number(stat.citable) || 0,
      unitCount: unitStats.get(row.name)?.n || 0,
      currentUnit: currentUnit.get(row.name) || '',
      unresolvedMistakes: openMistakes.get(row.name) || 0,
      practiceCount: practices.get(row.name) || 0,
      createdAt: row.created_at,
    };
  });
}

/** 新建学科：清单里加一行，同时准备好这个学科的资料库（上传材料直接用 kbId） */
export function createSubject(childId: string, name: string, child?: ChildRow): SubjectView {
  const value = normalizeName(name);
  if (subjectRowByName(childId, value)) throw new HttpError(409, `「${value}」已经存在了`);
  const row = db.prepare('SELECT COALESCE(MAX(sort), -1) + 1 AS n FROM subjects WHERE child_id = ?').get(childId) as {
    n: number;
  };
  const id = newId();
  db.prepare('INSERT INTO subjects (id, child_id, name, sort) VALUES (?, ?, ?, ?)').run(id, childId, value, row.n);
  const profile = child || db.prepare('SELECT * FROM children WHERE id = ?').get(childId) || { id: childId, name: '' };
  ensureStudentKb(profile as { id: string; name: string }, value);
  return listSubjects(childId).find((item) => item.id === id)!;
}

/** 新建档案时给的默认三科；已存在学科的孩子不会被覆盖 */
export function seedDefaultSubjects(child: { id: string; name: string }): void {
  const existing = (db.prepare('SELECT COUNT(*) AS n FROM subjects WHERE child_id = ?').get(child.id) as { n: number })
    .n;
  if (existing > 0) return;
  const insert = db.prepare('INSERT INTO subjects (id, child_id, name, sort) VALUES (?, ?, ?, ?)');
  DEFAULT_SUBJECTS.forEach((name, index) => insert.run(newId(), child.id, name, index));
}

/**
 * 改名：全库跟随。历史记录里显示的是改名后的名字，不保留旧名别名。
 * 学生库名带了孩子名与学科名，一并重写，资料库列表里不会出现旧学科名。
 */
export function renameSubject(childId: string, from: string, to: string): SubjectView {
  const oldName = from.trim();
  const newName = normalizeName(to);
  if (!oldName || oldName === newName) throw new HttpError(400, '新名字和当前名字一样');
  const row = subjectRowByName(childId, oldName);
  if (!row) throw new HttpError(404, '这个学科不存在');
  if (subjectRowByName(childId, newName)) throw new HttpError(409, `「${newName}」已经存在了`);
  const child = db.prepare('SELECT id, name FROM children WHERE id = ?').get(childId) as { id: string; name: string };

  db.transaction(() => {
    db.prepare("UPDATE subjects SET name = ?, updated_at = datetime('now') WHERE id = ?").run(newName, row.id);
    db.prepare("UPDATE knowledge_bases SET subject = ?, name = ?, updated_at = datetime('now') WHERE kind = 'student' AND child_id = ? AND subject = ?")
      .run(newName, `${child.name} · ${newName}`, childId, oldName);
    db.prepare("UPDATE kid_mistakes SET subject = ?, updated_at = datetime('now') WHERE child_id = ? AND subject = ?")
      .run(newName, childId, oldName);
    db.prepare("UPDATE kid_practices SET subject = ? WHERE child_id = ? AND subject = ?").run(newName, childId, oldName);
    db.prepare('UPDATE dict_lists SET subject = ? WHERE child_id = ? AND subject = ?').run(newName, childId, oldName);
    db.prepare('UPDATE dict_sessions SET subject = ? WHERE child_id = ? AND subject = ?').run(newName, childId, oldName);
    db.prepare("UPDATE units SET subject = ?, updated_at = datetime('now') WHERE child_id = ? AND subject = ?")
      .run(newName, childId, oldName);
    // 讲题会话的学科标签跟着换，报告口径才和清单一致；会话里的历史文字一个字都不动
    db.prepare("UPDATE tutor_sessions SET subject = ?, updated_at = datetime('now') WHERE child_id = ? AND subject = ?")
      .run(newName, childId, oldName);
    db.prepare('UPDATE tutor_sessions SET photo_suggested_subject=? WHERE child_id=? AND photo_suggested_subject=?').run(newName, childId, oldName);
    db.prepare('UPDATE tutor_sessions SET photo_bank_subject=? WHERE child_id=? AND photo_bank_subject=?').run(newName, childId, oldName);
  })();

  const view = listSubjects(childId).find((item) => item.id === row.id);
  if (!view) throw new HttpError(500, '改名后没能读到这个学科');
  return view;
}

export interface DeleteSubjectResult {
  removed: { materials: number; chunks: number; units: number; mistakes: number; practices: number; dictLists: number };
  kept: { tutorSessions: number };
}

/**
 * 删除学科：级联删材料 + 向量 + 单元 + 该科错题与练习、听写记录。
 * 确认方式是「输入学科名」，防止手滑；讲题会话与其中的历史文字保留。
 */
export function deleteSubject(
  childId: string,
  name: string,
  confirmName: string,
  removeFiles: (docId: string) => void,
): DeleteSubjectResult {
  const target = name.trim();
  const row = subjectRowByName(childId, target);
  if (!row) throw new HttpError(404, '这个学科不存在');
  if (confirmName.trim().replace(/\s+/g, '') !== target) {
    throw new HttpError(400, `请输入学科名「${target}」确认删除`);
  }
  const kb = studentKbs(childId, target)[0];
  const docs = kb
    ? (db.prepare('SELECT id FROM documents WHERE kb_id = ?').all(kb.id) as { id: string }[])
    : [];
  const counts = {
    materials: docs.length,
    chunks: kb
      ? (db.prepare('SELECT COUNT(*) AS n FROM chunks WHERE kb_id = ?').get(kb.id) as { n: number }).n
      : 0,
    units: (db.prepare('SELECT COUNT(*) AS n FROM units WHERE child_id = ? AND subject = ?').get(childId, target) as { n: number }).n,
    mistakes: (db.prepare('SELECT COUNT(*) AS n FROM kid_mistakes WHERE child_id = ? AND subject = ?').get(childId, target) as { n: number }).n,
    practices: (db.prepare('SELECT COUNT(*) AS n FROM kid_practices WHERE child_id = ? AND subject = ?').get(childId, target) as { n: number }).n,
    dictLists: (db.prepare('SELECT COUNT(*) AS n FROM dict_lists WHERE child_id = ? AND subject = ?').get(childId, target) as { n: number }).n,
  };
  const keptSessions = (
    db.prepare('SELECT COUNT(*) AS n FROM tutor_sessions WHERE child_id = ? AND subject = ?').get(childId, target) as {
      n: number;
    }
  ).n;

  db.transaction(() => {
    // 磁盘文件不在事务里，先删行再清文件；单个文件删失败不影响其他记录
    docs.forEach((doc) => removeFiles(doc.id));
    // 删学生库：documents / chunks 由外键级联清掉，材料原文与媒体随后从磁盘移除
    if (kb) db.prepare('DELETE FROM knowledge_bases WHERE id = ?').run(kb.id);
    db.prepare("UPDATE tutor_sessions SET photo_bank_subject='' WHERE child_id=? AND photo_bank_subject=?").run(childId, target);
    db.prepare('DELETE FROM units WHERE child_id = ? AND subject = ?').run(childId, target);
    db.prepare('DELETE FROM kid_mistakes WHERE child_id = ? AND subject = ?').run(childId, target);
    db.prepare('DELETE FROM kid_practices WHERE child_id = ? AND subject = ?').run(childId, target);
    db.prepare('DELETE FROM dict_lists WHERE child_id = ? AND subject = ?').run(childId, target);
    db.prepare('DELETE FROM dict_sessions WHERE child_id = ? AND subject = ?').run(childId, target);
    db.prepare('DELETE FROM subjects WHERE id = ?').run(row.id);
  })();
  return { removed: counts, kept: { tutorSessions: keptSessions } };
}

/** 学科排序：家长拖动顺序后写入 */
export function reorderSubjects(childId: string, names: string[]): SubjectView[] {
  const update = db.prepare("UPDATE subjects SET sort = ?, updated_at = datetime('now') WHERE child_id = ? AND name = ?");
  db.transaction(() => {
    names.forEach((name, index) => update.run(index, childId, name.trim()));
  })();
  return listSubjects(childId);
}

/**
 * 校验学科是否真实存在：上传材料与出题都必须落到具体学科，
 * 「全部」不是一个可选项，孩子侧也不允许出现空学科名。
 */
export function requireSubject(childId: string, name: string): SubjectRow {
  const row = subjectRowByName(childId, name.trim());
  if (!row) throw new HttpError(400, `还没有「${name}」这个学科，先在资料库或设置里建一个`);
  return row;
}

/** 资料库列表用：孩子当前有哪些学科（含数量），界面决定上传入口是否可用 */
export function subjectNames(childId: string): string[] {
  return listSubjectRows(childId).map((row) => row.name);
}
