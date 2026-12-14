#!/usr/bin/env node
/**
 * 给「孩子资料库」补齐向量：只处理学生知识库，重新分块并生成 embedding。
 *
 * 默认 dry-run 只报告缺口；加 --apply 才真正重建。
 * 必须在容器内执行（继承 APP_SECRET 与 DATA_DIR），并使用新版 dist。
 *
 * 用法：
 *   node /tmp/reindex-student-libraries.js                      # 预演全部孩子
 *   node /tmp/reindex-student-libraries.js --subject 数学        # 只预演数学
 *   node /tmp/reindex-student-libraries.js --child 吉嘉芽芽      # 指定孩子
 *   node /tmp/reindex-student-libraries.js --apply              # 执行
 */
const path = require('path');

const argv = process.argv.slice(2);
function argValue(name, fallback) {
  const index = argv.indexOf(`--${name}`);
  return index >= 0 && argv[index + 1] ? argv[index + 1] : fallback;
}
const APPLY = argv.includes('--apply');
const SUBJECT = argValue('subject', '');
const CHILD_ARG = argValue('child', '');

function loadDist() {
  const candidates = ['/app/services/api/dist', path.join(__dirname, '../services/api/dist')];
  for (const dir of candidates) {
    try {
      return {
        db: require(path.join(dir, 'db')).db,
        rag: require(path.join(dir, 'services/rag')),
        providers: require(path.join(dir, 'services/providers')),
        children: require(path.join(dir, 'services/children')),
      };
    } catch {
      // try next
    }
  }
  throw new Error('找不到新版 dist，请先部署并启动新镜像');
}

const { db, rag, providers, children } = loadDist();

const allChildren = db.prepare('SELECT id, name, grade FROM children ORDER BY sort ASC, created_at ASC').all();
if (!allChildren.length) {
  console.error('还没有孩子档案，先执行 adopt-student-libraries.js');
  process.exit(1);
}
let child;
if (CHILD_ARG) {
  child = allChildren.find((item) => item.id === CHILD_ARG || item.name === CHILD_ARG);
  if (!child) {
    console.error(`没有找到孩子：${CHILD_ARG}`);
    process.exit(1);
  }
} else if (allChildren.length === 1) {
  child = allChildren[0];
} else {
  console.error(`有多个孩子，请用 --child 指定：${allChildren.map((item) => item.name).join('、')}`);
  process.exit(1);
}

const kbs = children.studentKbs(child.id, SUBJECT || undefined);
if (!kbs.length) {
  console.error(`「${child.name}」${SUBJECT ? `的「${SUBJECT}」` : ''}还没有学生资料库`);
  process.exit(1);
}
const kbIds = kbs.map((kb) => kb.id);
const ph = kbIds.map(() => '?').join(',');
const docs = db
  .prepare(`SELECT id, title, status FROM documents WHERE kb_id IN (${ph}) AND media_kind = '' ORDER BY created_at ASC`)
  .all(...kbIds);

const before = children.embedStatusForKbs(kbIds);
const signature = providers.currentEmbedSignature();
const ready = providers.embeddingReady();
console.log(`孩子：${child.name}（${child.grade || '未填年级'}）`);
console.log(`范围：${kbs.map((kb) => `${kb.subject}《${kb.name}》`).join('、')}`);
console.log(`材料：${docs.length} 份；片段：${before.totalChunks} 段，已有向量：${before.embeddedChunks} 段，待重建文档：${before.staleDocs} 份`);
console.log(`Embedding 配置：${signature || '未配置'}（${ready ? '可用' : '密钥不可用'}）`);

if (!APPLY) {
  console.log('\n以上为预演结果，未写库。确认配置可用后加 --apply 执行。');
  process.exit(0);
}
if (!signature || !ready) {
  console.error('\n当前默认模型服务没有可用的 Embedding 模型/密钥，先在设置里配置后再执行');
  process.exit(1);
}
if (!docs.length) {
  console.log('没有需要处理的材料');
  process.exit(0);
}

(async () => {
  let failed = 0;
  for (let index = 0; index < docs.length; index += 1) {
    const doc = docs[index];
    db.prepare("UPDATE documents SET status='pending', error='' WHERE id=?").run(doc.id);
    await rag.processDocument(doc.id);
    const row = db.prepare('SELECT status, error, chunk_count FROM documents WHERE id=?').get(doc.id);
    const label = `[${index + 1}/${docs.length}] ${doc.title.slice(0, 30)}`;
    console.log(`${label} → ${row.status} · ${row.chunk_count} 段${row.error ? ` · ${row.error.slice(0, 80)}` : ''}`);
    if (row.error && (row.error.includes('向量化失败') || row.error.includes('未配置 Embedding'))) {
      console.error('\n向量服务不可用，已停止，避免继续消耗时间。先修好 Embedding 配置再重跑。');
      process.exit(2);
    }
    if (row.status !== 'ready') failed += 1;
  }

  const after = children.embedStatusForKbs(kbIds);
  console.log(
    `\n完成：片段 ${after.embeddedChunks}/${after.totalChunks} 已生成向量；待重建文档 ${after.staleDocs} 份；失败 ${failed} 份`,
  );
  if (after.embeddedChunks < after.totalChunks || after.staleDocs > 0) process.exit(1);
})().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
