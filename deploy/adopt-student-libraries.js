#!/usr/bin/env node
/**
 * 把服务器上现有的两本知识库接入「孩子资料库」：
 *   1) 吉嘉芽芽英语知识库        → 学生库 · 英语（材料整体保留）
 *   2) 孩子课程巩华学校知识库    → 拆成 语文 / 数学 两本学生库
 *      《王朝霞S级默写》等留在语文；标题含「数学/计算」的材料迁到数学库
 *
 * 特点：
 *   - 默认 dry-run，只打印计划，不写库；加 --apply 才执行
 *   - 幂等：重复执行不会重复建库/搬材料
 *   - 不改原文文件，只调整 documents.kb_id / chunks.kb_id 与库归属
 *
 * 用法（容器内）：
 *   node /tmp/adopt-student-libraries.js --db /data/app.db            # 预演
 *   node /tmp/adopt-student-libraries.js --db /data/app.db --apply    # 执行
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function loadDatabase() {
  const candidates = [
    'better-sqlite3',
    '/app/services/api/node_modules/better-sqlite3',
    path.join(__dirname, '../services/api/node_modules/better-sqlite3'),
  ];
  for (const candidate of candidates) {
    try {
      return require(candidate);
    } catch {
      // try next
    }
  }
  throw new Error('找不到 better-sqlite3，请在容器内执行（/app/services/api/node_modules）');
}

const argv = process.argv.slice(2);
function argValue(name, fallback) {
  const index = argv.indexOf(`--${name}`);
  return index >= 0 && argv[index + 1] ? argv[index + 1] : fallback;
}
const APPLY = argv.includes('--apply');
const DB_PATH = argValue('db', '/data/app.db');
const CHILD_NAME = argValue('child', '吉嘉芽芽');
const CHILD_GRADE = argValue('grade', '一年级');
const ENGLISH_KB = argValue('english-kb', '29deacbe-a127-4e17-bda3-f6f034db3784');
const SCHOOL_KB = argValue('school-kb', 'c40626b4-7b11-4360-bceb-84b40321e787');

const Database = loadDatabase();
if (!fs.existsSync(DB_PATH)) {
  console.error(`数据库不存在：${DB_PATH}`);
  process.exit(1);
}
const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('busy_timeout = 5000');

const plans = [];
function plan(message) {
  plans.push(message);
  console.log(`${APPLY ? '[执行]' : '[预演]'} ${message}`);
}

function columnsOf(table) {
  return db.prepare(`PRAGMA table_info(${table})`).all().map((column) => column.name);
}

const kbColumns = columnsOf('knowledge_bases');
if (!kbColumns.includes('kind') || !kbColumns.length) {
  console.error('当前数据库还没有 kind 列，请先启动新版服务完成建表后再执行本脚本');
  process.exit(1);
}
if (!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='children'").get()) {
  console.error('当前数据库还没有 children 表，请先启动新版服务完成建表后再执行本脚本');
  process.exit(1);
}

function findKb(id, nameLike) {
  const byId = db.prepare('SELECT * FROM knowledge_bases WHERE id = ?').get(id);
  if (byId) return byId;
  return db
    .prepare('SELECT * FROM knowledge_bases WHERE name LIKE ? ORDER BY created_at ASC LIMIT 1')
    .get(`%${nameLike}%`);
}

const englishKb = findKb(ENGLISH_KB, '英语知识库');
const schoolKb = findKb(SCHOOL_KB, '巩华学校');
if (!englishKb || !schoolKb) {
  console.error('没有找到需要接入的知识库，请用 --english-kb / --school-kb 指定 id');
  process.exit(1);
}
if (englishKb.id === schoolKb.id) {
  console.error('英语库和学校库指向了同一条记录，已中止');
  process.exit(1);
}

let child = db.prepare('SELECT * FROM children WHERE name = ? ORDER BY created_at ASC LIMIT 1').get(CHILD_NAME);
if (!child) {
  child = {
    id: crypto.randomUUID(),
    name: CHILD_NAME,
    grade: CHILD_GRADE,
    avatar: CHILD_NAME.slice(0, 1),
    color: '#FFC94A',
  };
  plan(`新建孩子档案：${child.name} · ${child.grade}`);
} else {
  plan(`复用已有孩子档案：${child.name} · ${child.grade || '未填年级'}`);
}

function existingStudentKb(subject) {
  return db
    .prepare("SELECT * FROM knowledge_bases WHERE kind='student' AND child_id = ? AND subject = ?")
    .get(child.id, subject);
}

let chineseKb = existingStudentKb('语文');
let mathKb = existingStudentKb('数学');
if (chineseKb && chineseKb.id !== schoolKb.id) {
  console.error(`这个孩子已经有一本语文库（${chineseKb.id}），为避免合并冲突请先人工确认`);
  process.exit(1);
}
if (!chineseKb) chineseKb = null;

const schoolDocs = db
  .prepare('SELECT id, title, char_count, chunk_count FROM documents WHERE kb_id = ? ORDER BY created_at ASC')
  .all(schoolKb.id);
const isMath = (title) => /数学|计算/.test(title);
const mathDocs = schoolDocs.filter((doc) => isMath(doc.title));
const otherDocs = schoolDocs.filter((doc) => !isMath(doc.title));
const unknownDocs = otherDocs.filter((doc) => /英语|english/i.test(doc.title));

plan(`英语库「${englishKb.name}」→ 学科 英语，材料 ${db.prepare('SELECT COUNT(*) AS n FROM documents WHERE kb_id = ?').get(englishKb.id).n} 份`);
plan(`学校库「${schoolKb.name}」→ 语文，保留 ${otherDocs.length} 份材料`);
plan(`新建/复用 数学库 → 迁入 ${mathDocs.length} 份材料：${mathDocs.map((doc) => doc.title).join('；') || '（无）'}`);
if (unknownDocs.length) {
  plan(`提醒：这些材料标题像英语，但仍会留在语文库：${unknownDocs.map((doc) => doc.title).join('；')}`);
}

if (!APPLY) {
  console.log('\n以上为预演结果，未写入数据库。确认无误后加 --apply 执行。');
  db.close();
  process.exit(0);
}

const now = "datetime('now')";
db.transaction(() => {
  if (!db.prepare('SELECT id FROM children WHERE id = ?').get(child.id)) {
    const next = db.prepare('SELECT COALESCE(MAX(sort), 0) + 1 AS n FROM children').get().n;
    db.prepare(
      'INSERT INTO children (id, name, grade, avatar, color, sort) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(child.id, child.name, child.grade, child.avatar, child.color, next);
  }

  db.prepare(
    `UPDATE knowledge_bases SET kind='student', child_id=?, subject='英语', updated_at=${now} WHERE id = ?`,
  ).run(child.id, englishKb.id);

  db.prepare(
    `UPDATE knowledge_bases SET kind='student', child_id=?, subject='语文',
       name = CASE WHEN name LIKE '% · 语文' THEN name ELSE name || ' · 语文' END,
       updated_at=${now} WHERE id = ?`,
  ).run(child.id, schoolKb.id);

  let targetMathId = mathKb && mathKb.id;
  if (!targetMathId) {
    targetMathId = crypto.randomUUID();
    db.prepare(
      `INSERT INTO knowledge_bases (id, name, description, kind, child_id, subject)
       VALUES (?, ?, '', 'student', ?, '数学')`,
    ).run(targetMathId, '孩子课程巩华学校知识库 · 数学', child.id);
  }

  const moveDoc = db.prepare('UPDATE documents SET kb_id = ? WHERE id = ?');
  const moveChunks = db.prepare('UPDATE chunks SET kb_id = ? WHERE doc_id = ?');
  const setMaterial = db.prepare("UPDATE documents SET material_type = '教辅' WHERE id = ? AND material_type = ''");
  for (const doc of mathDocs) {
    moveDoc.run(targetMathId, doc.id);
    moveChunks.run(targetMathId, doc.id);
    setMaterial.run(doc.id);
  }
  db.prepare(`UPDATE knowledge_bases SET updated_at = ${now} WHERE id = ?`).run(targetMathId);
})();

const summary = db
  .prepare(
    `SELECT k.subject, k.name, COUNT(d.id) AS docs
       FROM knowledge_bases k LEFT JOIN documents d ON d.kb_id = k.id
      WHERE k.kind='student' AND k.child_id = ?
      GROUP BY k.id ORDER BY k.subject ASC`,
  )
  .all(child.id);
console.log('\n执行完成，孩子资料库现状：');
summary.forEach((row) => console.log(`- ${row.subject}：${row.name}（${row.docs} 份材料）`));
db.close();
