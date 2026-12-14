#!/usr/bin/env node
/**
 * 订正历史练习里「孩子答对却被判错」的题（旧版数学验算把答案改错导致的误判）。
 *
 * 口径（按家长要求）：
 * - 已作答题目的 answer 字段保持不动，不重写历史答案；
 * - 只处理 status=wrong 的题：用修复后的验算得到真实答案，再按孩子当时的实际作答
 *   （userAnswer）重新对照，确实答对的改判为 right；
 * - 同步该份练习的 answered/correct 汇总（星星按 correct 累计，也会随之补回）；
 * - 由这次误判生成的错题本记录（source=practice）减一，只有 1 次就整条删掉；
 * - 最后重算受影响单元的掌握度（只重算，不增加 attempts）。
 * 简答题（家长判）与连线题不在自动订正范围。
 *
 * 服务器容器内执行：
 *   docker cp deploy/regrade-practice-math.js aihub:/tmp/
 *   docker exec -i aihub node /tmp/regrade-practice-math.js            # 干跑，只列清单
 *   docker exec -i aihub node /tmp/regrade-practice-math.js --apply    # 确认后落库
 * 可选：--child=<孩子档案id>。
 * 本地彩排：把 DATA_DIR 指向装有 app.db 的目录即可。
 */
const fs = require('fs');
const path = require('path');

const apply = process.argv.includes('--apply');
const childIdArg = (process.argv.find((arg) => arg.startsWith('--child=')) || '').split('=')[1] || '';

const dataDir = process.env.DATA_DIR || '/data';
process.env.DATA_DIR = dataDir;
process.env.APP_SECRET = process.env.APP_SECRET || 'regrade-practice-local-secret-0123456789';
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

function loadDist(relative) {
  const attempts = [
    path.join('/app/services/api/dist', relative),
    path.join(__dirname, '..', 'services', 'api', 'dist', relative),
  ];
  let last = null;
  for (const attempt of attempts) {
    try {
      return require(attempt);
    } catch (err) {
      last = err;
    }
  }
  throw last || new Error('找不到模块：' + relative);
}

const Database = loadModule('better-sqlite3');
const { repairMathQuestion } = loadDist('services/kidstudy.js');
const { gradeAnswer } = loadDist('services/practice.js');
let recomputeUnit = null;
try {
  recomputeUnit = loadDist('services/units.js').recomputeUnit;
} catch {
  /* 掌握度重算可选，失败不影响判分订正 */
}

const db = new Database(dbFile);
const rows = childIdArg
  ? db.prepare('SELECT id, child_id, subject, title, questions FROM kid_practices WHERE child_id = ?').all(childIdArg)
  : db.prepare('SELECT id, child_id, subject, title, questions FROM kid_practices').all();

const flipLines = [];
const keepLines = [];
const problemLines = [];
const pending = [];
const cleanup = [];
const unitKeys = new Set();
let answeredScanned = 0;
let skippedTypes = 0;
let flips = 0;
let keptWrong = 0;

for (const row of rows) {
  let questions;
  try {
    questions = JSON.parse(row.questions || '[]');
  } catch {
    problemLines.push(`${row.id} questions JSON 解析失败，跳过整份练习`);
    continue;
  }
  let changed = false;
  for (const question of questions) {
    if (!question || question.status !== 'wrong' || !question.userAnswer) continue;
    if (question.type === 'short' || question.type === 'match') {
      skippedTypes += 1;
      continue;
    }
    answeredScanned += 1;
    let next = null;
    try {
      next = repairMathQuestion(question);
    } catch {
      next = null;
    }
    if (!next) {
      problemLines.push(`${row.id}「${String(question.q).slice(0, 40)}」无法验算，保持原判`);
      continue;
    }
    if (String(next.answer) === String(question.answer)) continue; // 答案本身没错，误判不在此列
    let graded = 0;
    try {
      graded = gradeAnswer(
        {
          type: next.type,
          options: next.options,
          answer: next.answer,
          blanks: next.blanks,
          left: next.left,
          right: next.right,
        },
        question.userAnswer,
      );
    } catch {
      graded = 0;
    }
    const label = `${row.id}（${row.subject} · ${row.title}）「${String(question.q).slice(0, 40)}」`;
    if (graded !== 1) {
      keptWrong += 1;
      keepLines.push(`${label}孩子答「${question.userAnswer}」，真实答案「${next.answer}」，维持判错`);
      continue;
    }
    question.status = 'right';
    changed = true;
    flips += 1;
    flipLines.push(
      `${label}孩子答「${question.userAnswer}」= 真实答案「${next.answer}」，判错 → 判对（answer 字段不动）`,
    );
    cleanup.push({ childId: row.child_id, subject: row.subject, question: question.q });
    if (question.unitId) unitKeys.add(`${row.child_id}\u0000${question.unitId}`);
  }
  if (changed) {
    const answered = questions.filter((item) => item.status === 'right' || item.status === 'wrong').length;
    const correct = questions.filter((item) => item.status === 'right').length;
    pending.push({ id: row.id, json: JSON.stringify(questions), answered, correct });
  }
}

// 错题本：按 bumpMistake 当时的匹配口径（child + question + subject 取最新一条）
const findMistake = db.prepare(
  'SELECT id, source, wrong_count FROM kid_mistakes WHERE child_id = ? AND question = ? AND subject = ? ORDER BY created_at DESC LIMIT 1',
);
const mistakeLines = [];
const mistakeOps = [];
let mistakesDecrement = 0;
let mistakesSkip = 0;
for (const item of cleanup) {
  const found = findMistake.get(item.childId, item.question, item.subject);
  const label = `「${String(item.question).slice(0, 40)}」`;
  if (!found) {
    mistakeLines.push(`${label}没有对应错题记录（可能已手动清理）`);
    continue;
  }
  if (found.source !== 'practice') {
    mistakesSkip += 1;
    mistakeLines.push(`${label}错题记录来源是 ${found.source}，不自动动`);
    continue;
  }
  if (found.wrong_count > 1) {
    mistakesDecrement += 1;
    mistakeOps.push({ id: found.id, decrement: true });
    mistakeLines.push(`${label}错题本记过 ${found.wrong_count} 次 → 减 1 次`);
  } else {
    mistakeOps.push({ id: found.id, decrement: false });
    mistakeLines.push(`${label}删除错题本记录（只有这次误判）`);
  }
}

let applied = 0;
let unitsRecomputed = 0;
if (apply && (pending.length || mistakeOps.length)) {
  db.transaction(() => {
    const updatePractice = db.prepare(
      'UPDATE kid_practices SET questions = ?, answered = ?, correct = ? WHERE id = ?',
    );
    for (const item of pending) updatePractice.run(item.json, item.answered, item.correct, item.id);
    const dec = db.prepare("UPDATE kid_mistakes SET wrong_count = wrong_count - 1, updated_at = datetime('now') WHERE id = ?");
    const del = db.prepare('DELETE FROM kid_mistakes WHERE id = ?');
    for (const op of mistakeOps) {
      if (op.decrement) dec.run(op.id);
      else del.run(op.id);
    }
  })();
  applied = pending.length;
  if (recomputeUnit) {
    for (const key of unitKeys) {
      const [child, unit] = key.split('\u0000');
      try {
        recomputeUnit(child, unit);
        unitsRecomputed += 1;
      } catch {
        /* 单元已删等情况忽略 */
      }
    }
  }
}

console.log(
  JSON.stringify(
    {
      mode: apply ? 'apply' : 'dry-run',
      practices: rows.length,
      answeredWrongScanned: answeredScanned,
      flips,
      keptWrong,
      skippedTypes,
      touchedPractices: pending.length,
      mistakesRemove: mistakeOps.length - mistakesDecrement,
      mistakesDecrement,
      mistakesSkipped: mistakesSkip,
      unitsToRecompute: unitKeys.size,
      unitsRecomputed,
      applied: apply ? applied : 0,
    },
    null,
    1,
  ),
);
flipLines.slice(0, 50).forEach((line) => console.log('  ' + line));
if (flipLines.length > 50) console.log(`  …还有 ${flipLines.length - 50} 条改判`);
keepLines.slice(0, 10).forEach((line) => console.log('  [维持] ' + line));
problemLines.slice(0, 10).forEach((line) => console.log('  [skip] ' + line));
mistakeLines.slice(0, 20).forEach((line) => console.log('  [错题本] ' + line));
if (!apply && (pending.length || mistakeOps.length)) console.log('\n干跑未改库；确认无误后加 --apply 落库。');
