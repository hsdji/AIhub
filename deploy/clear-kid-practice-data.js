#!/usr/bin/env node
/**
 * 清理孩子的历史练习与错题，并把练习挣下的星星先结转（余额保持不变）。
 *
 * 口径（按家长要求）：
 * - 保留星星：删除练习前，按 SUM(kid_practices.correct) 逐孩子写入 kid_star_credits，
 *   余额 = 结转星星 + 听写星星 − 兑换花费，清理前后一致；
 * - 删除全部 kid_practices（含未完成）与 kid_mistakes（含已订正）；
 * - 单元掌握度随之清零（mastery/attempts/last_practice_at），保留「已学完」(done) 与 state；
 * - 不动：听写记录、星星兑换、孩子档案、学科、资料库与逐页打标。
 *
 * 服务器容器内执行：
 *   docker cp deploy/clear-kid-practice-data.js aihub:/tmp/
 *   docker exec -i aihub node /tmp/clear-kid-practice-data.js            # 干跑，只列清单
 *   docker exec -i aihub node /tmp/clear-kid-practice-data.js --apply    # 确认后落库
 * 可选：--child=<孩子档案id>。重复执行是安全的（第二次练习已为 0，不会再结转）。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const apply = process.argv.includes('--apply');
const childIdArg = (process.argv.find((arg) => arg.startsWith('--child=')) || '').split('=')[1] || '';

const dataDir = process.env.DATA_DIR || '/data';
const dbFiles = [];
const rootFile = path.join(dataDir, 'app.db');
if (fs.existsSync(rootFile)) dbFiles.push(rootFile);
const workspacesDir = path.join(dataDir, 'workspaces');
if (fs.existsSync(workspacesDir)) {
  for (const entry of fs.readdirSync(workspacesDir)) {
    const file = path.join(workspacesDir, entry, 'app.db');
    if (fs.existsSync(file)) dbFiles.push(file);
  }
}
if (!dbFiles.length) {
  console.error('找不到数据库：' + rootFile);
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

const Database = loadModule('better-sqlite3');

const ENSURE_CREDITS = `
CREATE TABLE IF NOT EXISTS kid_star_credits (
  id TEXT PRIMARY KEY,
  child_id TEXT NOT NULL,
  stars INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_kid_star_credits_child ON kid_star_credits(child_id);
`;

function hasTable(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
}

const totals = {
  databases: 0,
  children: 0,
  flippedChildren: 0,
  practices: 0,
  mistakes: 0,
  starsCarried: 0,
  unitsReset: 0,
};

const reportLines = [];

for (const file of dbFiles) {
  let db = null;
  try {
    db = new Database(file);
    db.pragma('busy_timeout = 5000');
    if (!hasTable(db, 'children') || !hasTable(db, 'kid_practices')) continue;
    if (apply) db.exec(ENSURE_CREDITS); // 干跑保持零写入；正式执行才建兜底表（服务启动时也会建）
    const children = childIdArg
      ? db.prepare('SELECT id, name FROM children WHERE id = ?').all(childIdArg)
      : db.prepare('SELECT id, name FROM children ORDER BY sort, name').all();
    if (childIdArg && !children.length) {
      reportLines.push(`[跳过] ${file} 没有孩子 ${childIdArg}`);
      continue;
    }
    totals.databases += 1;

    for (const child of children) {
      const practice =
        db
          .prepare(
            `SELECT COUNT(*) AS n, COALESCE(SUM(correct), 0) AS stars,
                    COALESCE(SUM(CASE WHEN finished_at = '' THEN 1 ELSE 0 END), 0) AS unfinished
               FROM kid_practices WHERE child_id = ?`,
          )
          .get(child.id) || {};
      const mistakes =
        db
          .prepare(
            `SELECT COUNT(*) AS n,
                    COALESCE(SUM(CASE WHEN resolved = 1 THEN 1 ELSE 0 END), 0) AS resolved
               FROM kid_mistakes WHERE child_id = ?`,
          )
          .get(child.id) || {};
      const units =
        db
          .prepare(
            `SELECT COUNT(*) AS n FROM units
              WHERE child_id = ? AND (mastery <> 0 OR attempts <> 0 OR last_practice_at <> '')`,
          )
          .get(child.id) || {};
      const dict =
        db
          .prepare('SELECT COALESCE(SUM(right_count), 0) AS stars FROM dict_sessions WHERE child_id = ?')
          .get(child.id) || {};
      const spent =
        db
          .prepare(
            `SELECT COALESCE(SUM(cost), 0) AS n FROM star_redemptions
              WHERE child_id = ? AND status IN ('pending', 'done')`,
          )
          .get(child.id) || {};

      const practiceCount = practice.n || 0;
      const mistakeCount = mistakes.n || 0;
      const unitCount = units.n || 0;
      const carry = practice.stars || 0;
      const label = `${child.name}（${child.id}）`;
      const before = carry + (dict.stars || 0) - (spent.n || 0);

      if (!practiceCount && !mistakeCount && !unitCount) {
        if (childIdArg) {
          reportLines.push(`[跳过] ${path.basename(path.dirname(file))}/${label} 没有练习/错题，无需清理`);
        }
        continue;
      }

      totals.children += 1;
      reportLines.push(
        `${apply ? '[清理]' : '[干跑]'} ${path.basename(path.dirname(file))}/${label} ` +
          `练习 ${practiceCount} 组（未完成 ${practice.unfinished || 0}）/ 答对 ${carry} 星，` +
          `错题 ${mistakeCount} 道（已订正 ${mistakes.resolved || 0}），` +
          `单元掌握度 ${unitCount} 个清零；` +
          `余额 ${before} → ${carry + (dict.stars || 0) - (spent.n || 0)} 星（${carry} 星结转）`,
      );

      if (apply) {
        db.transaction(() => {
          if (carry > 0) {
            db.prepare(
              'INSERT INTO kid_star_credits (id, child_id, stars, note) VALUES (?, ?, ?, ?)',
            ).run(
              crypto.randomUUID(),
              child.id,
              carry,
              `历史练习清理前结转（${practiceCount} 组练习）`,
            );
          }
          db.prepare('DELETE FROM kid_mistakes WHERE child_id = ?').run(child.id);
          db.prepare('DELETE FROM kid_practices WHERE child_id = ?').run(child.id);
          db.prepare(
            `UPDATE units SET mastery = 0, attempts = 0, last_practice_at = '', updated_at = datetime('now')
              WHERE child_id = ? AND (mastery <> 0 OR attempts <> 0 OR last_practice_at <> '')`,
          ).run(child.id);
        })();
        totals.flippedChildren += 1;
        totals.practices += practiceCount;
        totals.mistakes += mistakeCount;
        totals.starsCarried += carry;
        totals.unitsReset += unitCount;

        const after = {
          practices:
            db.prepare('SELECT COUNT(*) AS n FROM kid_practices WHERE child_id = ?').get(child.id).n || 0,
          mistakes:
            db.prepare('SELECT COUNT(*) AS n FROM kid_mistakes WHERE child_id = ?').get(child.id).n || 0,
          carried:
            db.prepare('SELECT COALESCE(SUM(stars), 0) AS n FROM kid_star_credits WHERE child_id = ?').get(child.id).n || 0,
          dictation:
            db.prepare('SELECT COALESCE(SUM(right_count), 0) AS n FROM dict_sessions WHERE child_id = ?').get(child.id).n || 0,
          spent:
            db.prepare(
              "SELECT COALESCE(SUM(cost), 0) AS n FROM star_redemptions WHERE child_id = ? AND status IN ('pending', 'done')",
            ).get(child.id).n || 0,
        };
        after.total = after.carried + after.dictation;
        after.available = Math.max(0, after.total - after.spent);
        reportLines.push(
          `  → 复核 ${child.name}：练习 ${after.practices} / 错题 ${after.mistakes} / ` +
            `结转 ${after.carried} 星 / 听写 ${after.dictation} 星 / 已花 ${after.spent} / ` +
            `总额 ${after.total} / 可用 ${after.available}`,
        );
      }
    }
  } catch (err) {
    reportLines.push(`[出错] ${file}: ${err && err.message ? err.message : err}`);
    process.exitCode = 1;
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        /* ignore */
      }
    }
  }
}

reportLines.forEach((line) => console.log(line));
console.log(
  JSON.stringify(
    {
      mode: apply ? 'apply' : 'dry-run',
      ...totals,
    },
    null,
    1,
  ),
);
if (!apply && totals.children) console.log('\n干跑未改库；确认无误后加 --apply 落库。');
if (apply && !totals.children) console.log('没有需要清理的练习或错题。');
