#!/usr/bin/env node
/**
 * 清理旧对话记录：会话 + 消息 + 关联的导出 PDF / 聊天图片。
 *
 * 默认干跑，只列清单不删除；加 --apply 才落库，落库前会自动备份 app.db。
 * 为避免误清全部，范围条件至少要给一个：
 *   --older-than-days=<N>  只清「最后活动」（updated_at，兜底 created_at）早于 N 天的会话
 *   --child-id=<ID>        只清某个孩子的专属对话
 *   --plain-only           只清普通对话（不属于任何孩子）
 * 其它：
 *   --include-pinned       连置顶会话一起清（默认跳过置顶）
 *   --apply                真正执行删除
 *
 * 会扫描 DATA_DIR/app.db（管理员/旧数据）以及 DATA_DIR/workspaces/<hash>/app.db
 * （普通成员各自的库），对话消息随 conversations 级联删除，usage_logs 的统计保留不动。
 *
 * 服务器容器内执行（建议低峰期，删大库前先手工备份一份）：
 *   docker cp deploy/purge-conversations.js aihub:/tmp/
 *   docker exec -i aihub node /tmp/purge-conversations.js --older-than-days=30            # 干跑，只列清单
 *   docker exec -i aihub node /tmp/purge-conversations.js --older-than-days=30 --apply    # 确认后落库
 * 本地彩排：把 DATA_DIR 指向装有 app.db 的目录即可。
 */
const fs = require('fs');
const path = require('path');

const dataDir = process.env.DATA_DIR || '/data';

function argValue(prefix) {
  const hit = process.argv.find((arg) => arg.startsWith(prefix));
  return hit === undefined ? null : hit.slice(prefix.length);
}

const daysArg = argValue('--older-than-days=');
const childId = argValue('--child-id=') || '';
const plainOnly = process.argv.includes('--plain-only');
const includePinned = process.argv.includes('--include-pinned');
const apply = process.argv.includes('--apply');

const usage = [
  '用法：node purge-conversations.js <范围条件> [--include-pinned] [--apply]',
  '  范围条件（至少一个）：',
  '    --older-than-days=30   最后活动早于 30 天的会话',
  '    --child-id=<孩子ID>    只清这个孩子的专属对话',
  '    --plain-only           只清普通对话',
  '  其它：--include-pinned 连置顶一起清；--apply 才真正删除（默认干跑）',
].join('\n');

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log(usage);
  process.exit(0);
}
if (!daysArg && !childId && !plainOnly) {
  console.error(usage);
  process.exit(2);
}
if (plainOnly && childId) {
  console.error('--plain-only 与 --child-id 不能同时使用');
  process.exit(2);
}

let cutoff = '';
if (daysArg) {
  const days = Number(daysArg);
  if (!Number.isFinite(days) || days <= 0) {
    console.error('--older-than-days 需要一个正数（天）');
    process.exit(2);
  }
  // 与库里的 datetime('now') 同为 UTC "YYYY-MM-DD HH:MM:SS"，可按字符串比较
  cutoff = new Date(Date.now() - days * 86400000).toISOString().slice(0, 19).replace('T', ' ');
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

const dbFiles = [];
if (fs.existsSync(path.join(dataDir, 'app.db'))) {
  dbFiles.push(path.join(dataDir, 'app.db'));
}
const workspacesRoot = path.join(dataDir, 'workspaces');
if (fs.existsSync(workspacesRoot)) {
  for (const entry of fs.readdirSync(workspacesRoot)) {
    const file = path.join(workspacesRoot, entry, 'app.db');
    if (fs.existsSync(file)) dbFiles.push(file);
  }
}
if (!dbFiles.length) {
  console.error('找不到任何 app.db：' + dataDir);
  process.exit(2);
}

let Database;
try {
  Database = loadModule('better-sqlite3');
} catch (err) {
  console.error(String(err.message || err));
  process.exit(2);
}

const idPattern = /^[a-zA-Z0-9-]{1,100}$/;

let totalConvs = 0;
let totalMsgs = 0;
let totalFiles = 0;
let totalMissing = 0;
let totalPinnedSkipped = 0;
let hadError = false;

function shortId(id) {
  return String(id).slice(0, 8);
}

function stamp() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return (
    now.getFullYear() +
    pad(now.getMonth() + 1) +
    pad(now.getDate()) +
    '-' +
    pad(now.getHours()) +
    pad(now.getMinutes()) +
    pad(now.getSeconds())
  );
}

/** 从消息 meta 里收集会话关联的导出文件与聊天图片 id */
function collectAssets(db, conversationId) {
  const rows = db
    .prepare('SELECT meta FROM messages WHERE conversation_id = ? AND meta IS NOT NULL')
    .all(conversationId);
  const fileIds = [];
  const imageIds = [];
  for (const { meta } of rows) {
    if (!meta || typeof meta !== 'string') continue;
    if (!meta.includes('"type"')) continue;
    try {
      const parsed = JSON.parse(meta);
      if (parsed?.type === 'file' && parsed.fileId) fileIds.push(String(parsed.fileId));
      if (parsed?.type === 'images' && Array.isArray(parsed.images)) {
        for (const image of parsed.images) {
          if (image && image.id) imageIds.push(String(image.id));
        }
      }
    } catch {
      /* 忽略格式不对的 meta */
    }
  }
  return { fileIds, imageIds };
}

/** 检查并（落库成功后）删除会话关联文件，返回 { existing, missing, removed } */
function processAssets(assets, dir, remove) {
  const exportsDir = path.join(dir, 'exports');
  const imagesDir = path.join(dir, 'chat-images');
  let existing = 0;
  let missing = 0;
  let removed = 0;

  let imageNames = null;
  const namesOfImages = () => {
    if (imageNames) return imageNames;
    try {
      imageNames = fs.readdirSync(imagesDir);
    } catch {
      imageNames = [];
    }
    return imageNames;
  };

  const targets = [];
  for (const fileId of assets.fileIds) {
    if (!idPattern.test(fileId)) continue;
    const file = path.join(exportsDir, fileId + '.pdf');
    if (fs.existsSync(file)) {
      existing += 1;
      targets.push(file);
    } else {
      missing += 1;
    }
  }
  for (const imageId of assets.imageIds) {
    if (!idPattern.test(imageId)) continue;
    const found = namesOfImages().filter((name) => name === imageId + '.json' || name.startsWith(imageId + '.'));
    if (found.length) {
      existing += found.length;
      for (const name of found) targets.push(path.join(imagesDir, name));
    } else {
      missing += 1;
    }
  }

  if (remove) {
    for (const file of targets) {
      try {
        fs.unlinkSync(file);
        removed += 1;
      } catch {
        /* 删不掉就留着，不影响会话删除 */
      }
    }
  }
  return { existing, missing, removed };
}

for (const dbFile of dbFiles) {
  const dir = path.dirname(dbFile);
  const label = path.relative(dataDir, dbFile) || 'app.db';
  console.log('\n== ' + label + (apply ? '' : '（干跑）'));

  let db;
  try {
    db = new Database(dbFile, { readonly: !apply });
  } catch (err) {
    console.error('打不开数据库：' + String(err.message || err));
    hadError = true;
    continue;
  }

  try {
    const columns = db.pragma('table_info(conversations)').map((column) => column.name);
    const hasPinned = columns.includes('pinned');
    const hasChild = columns.includes('child_id');

    const childNames = new Map();
    try {
      for (const row of db.prepare('SELECT id, name FROM children').all()) childNames.set(row.id, row.name);
    } catch {
      /* 没有 children 表就只显示普通对话 */
    }

    const selectColumns = ['id', 'title', 'COALESCE(updated_at, created_at) AS touched'];
    if (hasPinned) selectColumns.push('pinned');
    if (hasChild) selectColumns.push('child_id');
    const rows = db.prepare('SELECT ' + selectColumns.join(', ') + ' FROM conversations ORDER BY touched').all();

    const targets = [];
    for (const row of rows) {
      if (hasPinned && row.pinned && !includePinned) {
        totalPinnedSkipped += 1;
        continue;
      }
      if (childId && (!hasChild || row.child_id !== childId)) continue;
      if (plainOnly && hasChild && row.child_id) continue;
      if (cutoff && !(row.touched && row.touched <= cutoff)) continue;
      targets.push(row);
    }

    if (!targets.length) {
      console.log('没有符合条件的会话');
      continue;
    }

    const msgsStmt = db.prepare('SELECT COUNT(*) AS count FROM messages WHERE conversation_id = ?');
    let dbAssets = { existing: 0, missing: 0 };
    const plan = [];
    for (const row of targets) {
      const messageCount = msgsStmt.get(row.id).count;
      const assets = collectAssets(db, row.id);
      const stat = processAssets(assets, dir, false);
      dbAssets.existing += stat.existing;
      dbAssets.missing += stat.missing;
      const owner = row.child_id ? '孩子「' + (childNames.get(row.child_id) || shortId(row.child_id)) + '」' : '普通对话';
      plan.push({ row, messageCount, assets });
      console.log(
        [
          shortId(row.id),
          '·',
          row.title,
          '·',
          owner,
          '·',
          '最后活动 ' + (row.touched || '未知'),
          '·',
          '消息 ' + messageCount,
          '·',
          '文件 ' + stat.existing,
        ].join(' '),
      );
    }

    const dbMsgs = plan.reduce((sum, item) => sum + item.messageCount, 0);
    totalConvs += plan.length;
    totalMsgs += dbMsgs;
    totalFiles += dbAssets.existing;
    totalMissing += dbAssets.missing;

    if (!apply) {
      console.log('干跑结果：将删除 ' + plan.length + ' 个会话 / ' + dbMsgs + ' 条消息 / ' + dbAssets.existing + ' 个文件');
      continue;
    }

    // 落库前备份：先尽量把 WAL 折进主库，折不进就把 -wal/-shm 一起复制
    let checkpointOk = false;
    try {
      const result = db.pragma('wal_checkpoint(TRUNCATE)');
      const first = Array.isArray(result) ? result[0] : result;
      checkpointOk = !first || !first.busy;
    } catch {
      /* 数据库可能不是 WAL 模式，直接复制主文件即可 */
      checkpointOk = true;
    }
    const backup = dbFile + '.bak-' + stamp();
    fs.copyFileSync(dbFile, backup);
    if (!checkpointOk && fs.existsSync(dbFile + '-wal')) {
      fs.copyFileSync(dbFile + '-wal', backup + '-wal');
      if (fs.existsSync(dbFile + '-shm')) fs.copyFileSync(dbFile + '-shm', backup + '-shm');
    }
    console.log('已备份数据库：' + path.basename(backup) + (checkpointOk ? '' : '（连同 WAL 副本）'));

    db.pragma('foreign_keys = ON');
    const removeConv = db.prepare('DELETE FROM conversations WHERE id = ?');
    const deleteAll = db.transaction(() => {
      for (const item of plan) removeConv.run(item.row.id);
    });
    deleteAll();

    // 会话删掉后再清文件，文件缺失/删不掉都不影响数据一致性
    let removedFiles = 0;
    for (const item of plan) {
      removedFiles += processAssets(item.assets, dir, true).removed;
    }

    const left = db
      .prepare('SELECT COUNT(*) AS count FROM conversations WHERE id IN (' + plan.map(() => '?').join(',') + ')')
      .get(...plan.map((item) => item.row.id)).count;
    if (left !== 0) {
      console.error('警告：仍有 ' + left + ' 个会话没删掉，请检查');
      hadError = true;
    } else {
      console.log('已删除 ' + plan.length + ' 个会话 / ' + dbMsgs + ' 条消息 / ' + removedFiles + ' 个文件');
    }
  } catch (err) {
    console.error('处理出错：' + String(err.message || err));
    hadError = true;
  } finally {
    db.close();
  }
}

const summary =
  '合计：' +
  (apply ? '已删除' : '将删除') +
  ' ' +
  totalConvs +
  ' 个会话 / ' +
  totalMsgs +
  ' 条消息 / ' +
  totalFiles +
  ' 个文件';
console.log('\n' + summary + (totalMissing ? '（另有 ' + totalMissing + ' 个文件已不存在，跳过）' : ''));
if (totalPinnedSkipped) console.log('置顶会话跳过 ' + totalPinnedSkipped + ' 个（要一起清加 --include-pinned）');
if (!apply && totalConvs) {
  console.log('确认无误后加 --apply 执行删除；落库前会自动备份 app.db。');
}
process.exit(hadError ? 1 : 0);
