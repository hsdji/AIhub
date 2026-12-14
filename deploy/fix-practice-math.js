#!/usr/bin/env node
/**
 * 修正历史练习里被旧版「数学验算」改错的算式答案
 * （如「14-6+5=?」被按尾部的 6+5 算成 11，正确应是 13）。
 *
 * 只处理还没作答的题；已作答 / 已判 / 已跳过的题一律不改，避免动到成绩与错题本。
 * 修完还会过一遍交验，通不过的就跳过并列出，不会硬改。
 *
 * 服务器容器内执行：
 *   docker cp deploy/fix-practice-math.js aihub:/tmp/
 *   docker exec -i aihub node /tmp/fix-practice-math.js            # 干跑，只列清单
 *   docker exec -i aihub node /tmp/fix-practice-math.js --apply    # 确认后落库
 * 可选：--child=<孩子档案id> 只修一个孩子的练习。
 * 本地彩排：把 DATA_DIR 指向装有 app.db 的目录即可。
 */
const fs = require('fs');
const path = require('path');

const apply = process.argv.includes('--apply');
const childId = (process.argv.find((arg) => arg.startsWith('--child=')) || '').split('=')[1] || '';

const dataDir = process.env.DATA_DIR || '/data';
process.env.DATA_DIR = dataDir;
process.env.APP_SECRET = process.env.APP_SECRET || 'fix-practice-math-local-secret-0123456789';
const dbFile = path.join(dataDir, 'app.db');
if (!fs.existsSync(dbFile)) {
  console.error('找不到数据库：' + dbFile);
  process.exit(2);
}

function loadModule(name) {
  const attempts = [
    name,
    path.join('/app/services/api/node_modules', name),
    path.join(__dirname, '..', 'services', 'api', 'node_modules', name),
  ];
  for (const attempt of attempts) {
    try {
      return require(attempt);
    } catch {
      /* 试下一个 */
    }
  }
  throw new Error('找不到依赖：' + name);
}

function loadKidstudy() {
  const attempts = [
    '/app/services/api/dist/services/kidstudy.js',
    path.join(__dirname, '..', 'services', 'api', 'dist', 'services', 'kidstudy.js'),
  ];
  let last = null;
  for (const attempt of attempts) {
    try {
      return require(attempt);
    } catch (err) {
      last = err;
    }
  }
  throw last || new Error('找不到 kidstudy（先部署新版 API）');
}

const Database = loadModule('better-sqlite3');
const { repairMathQuestion, validatePracticeQuestion } = loadKidstudy();

const db = new Database(dbFile);
const rows = childId
  ? db.prepare('SELECT id, child_id, subject, title, questions FROM kid_practices WHERE child_id = ?').all(childId)
  : db.prepare('SELECT id, child_id, subject, title, questions FROM kid_practices').all();

let scanned = 0;
let fixed = 0;
let stuck = 0;
let touched = 0;
const changes = [];
const problems = [];
const pending = [];
const update = db.prepare('UPDATE kid_practices SET questions = ? WHERE id = ?');

for (const row of rows) {
  let questions;
  try {
    questions = JSON.parse(row.questions || '[]');
  } catch {
    problems.push(`${row.id} questions JSON 解析失败，跳过整份练习`);
    continue;
  }
  let rowChanged = false;
  for (const question of questions) {
    scanned += 1;
    if (!question || question.status || question.userAnswer) continue; // 只修没作答的
    const next = repairMathQuestion(question);
    if (!next) {
      stuck += 1;
      problems.push(`${row.id}「${String(question.q).slice(0, 40)}」无法安全验算或修复`);
      continue;
    }
    if (next === question || JSON.stringify(next) === JSON.stringify(question)) continue;
    const issue = validatePracticeQuestion(next);
    if (issue) {
      stuck += 1;
      problems.push(`${row.id}「${String(question.q).slice(0, 40)}」修正后没过交验（${issue}），跳过`);
      continue;
    }
    changes.push(
      `${row.id}（${row.subject} · ${row.title}）「${String(question.q).slice(0, 40)}」答案 ${String(question.answer).slice(0, 20)} -> ${String(next.answer).slice(0, 20)}`,
    );
    Object.assign(question, next);
    fixed += 1;
    rowChanged = true;
  }
  if (rowChanged) {
    touched += 1;
    pending.push({ id: row.id, json: JSON.stringify(questions) });
  }
}

if (apply && pending.length) {
  db.transaction((items) => {
    for (const item of items) update.run(item.json, item.id);
  })(pending);
}

console.log(
  JSON.stringify(
    {
      mode: apply ? 'apply' : 'dry-run',
      practices: rows.length,
      scanned,
      touchedPractices: touched,
      fixed,
      stuck,
      applied: apply ? pending.length : 0,
    },
    null,
    1,
  ),
);
changes.slice(0, 50).forEach((line) => console.log('  ' + line));
if (changes.length > 50) console.log(`  …还有 ${changes.length - 50} 条`);
problems.slice(0, 20).forEach((line) => console.log('  [skip] ' + line));
if (!apply && pending.length) console.log('\n干跑未改库；确认无误后加 --apply 落库。');
