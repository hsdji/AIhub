#!/usr/bin/env node
/**
 * 只补缺失向量：给「已有分块但缺向量」的学生资料补 embedding。
 *
 * 和 reindex-student-libraries.js 的区别：
 * - reindex 会重解析范围内全部材料（连健康的也重来）；本脚本不重解析、不重新分块
 * - 已有向量的分块原样保留，分块齐全的健康文档完全不碰
 * - 默认 dry-run 只列清单；加 --apply 才写库；可用 --subject / --ids 缩小范围
 * - 上游 429 指数退避（5s → 90s，最多 6 次），批间留间隔，避免再次触发限流
 *
 * 必须在容器内执行（继承 APP_SECRET 与 DATA_DIR），并使用新版 dist。
 *
 * 用法：
 *   node /tmp/fill-vectors.js                      # 预演：哪些文档缺向量
 *   node /tmp/fill-vectors.js --subject 英语        # 只看英语
 *   node /tmp/fill-vectors.js --apply              # 补全部缺向量文档
 *   node /tmp/fill-vectors.js --apply --ids doc1,doc2
 */
const path = require('path');

const argv = process.argv.slice(2);
function argValue(name, fallback) {
  const index = argv.indexOf(`--${name}`);
  return index >= 0 && argv[index + 1] ? argv[index + 1] : fallback;
}
const APPLY = argv.includes('--apply');
const SUBJECT = argValue('subject', '').trim();
const IDS = argValue('ids', '')
  .split(',')
  .map((item) => item.trim())
  .filter(Boolean);
const BATCH = 32;
const RETRY_DELAYS = [5000, 10000, 20000, 40000, 60000, 90000];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function loadDist() {
  const candidates = ['/app/services/api/dist', path.join(__dirname, '../services/api/dist')];
  for (const dir of candidates) {
    try {
      return {
        db: require(path.join(dir, 'db')).db,
        llm: require(path.join(dir, 'services/llm')),
        modelroles: require(path.join(dir, 'services/modelroles')),
      };
    } catch {
      // try next
    }
  }
  throw new Error('找不到新版 dist，请先部署并启动新镜像');
}

const { db, llm, modelroles } = loadDist();

function fmt(row) {
  return `${row.subject || '未分学科'} · ${row.title}（status=${row.status}，分块 ${row.chunks}，已向量 ${row.filled}，缺 ${row.missing}）`;
}

async function main() {
  const plan = db
    .prepare(
      `SELECT d.id, d.title, d.status, d.embed_sig,
              kb.name AS kb_name, kb.subject AS subject,
              COUNT(c.id) AS chunks,
              SUM(CASE WHEN c.embedding IS NULL THEN 1 ELSE 0 END) AS missing,
              SUM(CASE WHEN c.embedding IS NOT NULL THEN 1 ELSE 0 END) AS filled
       FROM documents d
       JOIN knowledge_bases kb ON kb.id = d.kb_id
       LEFT JOIN chunks c ON c.doc_id = d.id
       WHERE kb.kind = 'student' AND d.media_kind = ''
       GROUP BY d.id
       HAVING chunks > 0 AND missing > 0
       ORDER BY kb.subject, d.created_at`,
    )
    .all();

  const filtered = plan.filter(
    (row) =>
      (!SUBJECT || row.subject === SUBJECT) && (!IDS.length || IDS.includes(row.id)),
  );

  const signature = modelroles.currentEmbedSignature();
  const ready = modelroles.embeddingReady();
  console.log(`模式：${APPLY ? 'APPLY（会写库）' : 'dry-run（只读）'}`);
  console.log(`当前向量签名：${signature || '（空）'}；接口可用：${ready ? '是' : '否'}`);
  if (SUBJECT) console.log(`学科过滤：${SUBJECT}`);
  if (IDS.length) console.log(`指定文档：${IDS.join(', ')}`);

  if (!filtered.length) {
    console.log('\n没有需要补向量的文档。');
    return;
  }

  // 已有部分向量的文档：签名不一致说明换过向量模型，补进去会新旧混用，必须整体重建
  const todo = [];
  for (const row of filtered) {
    if (row.filled > 0 && row.embed_sig !== signature) {
      console.log(`\n跳过（签名不一致，需要整体重建）：${fmt(row)}`);
    } else {
      todo.push(row);
    }
  }

  console.log(`\n待补向量文档 ${todo.length} 份：`);
  let totalMissing = 0;
  todo.forEach((row, index) => {
    totalMissing += row.missing;
    console.log(`  ${index + 1}. ${fmt(row)}`);
  });
  console.log(`合计缺 ${totalMissing} 段向量。`);

  if (!APPLY || !todo.length) return;
  if (!signature || !ready) {
    console.error('\n向量接口未配置或不可用，中止。');
    process.exitCode = 1;
    return;
  }

  const embedWithBackoff = async (texts, label) => {
    let attempt = 0;
    for (;;) {
      try {
        return await llm.embedTexts(texts);
      } catch (err) {
        const status = err && (err.status || err.statusCode);
        if (status === 429 && attempt < RETRY_DELAYS.length) {
          const wait = RETRY_DELAYS[attempt];
          attempt += 1;
          console.log(`  [429] ${label}：等待 ${wait / 1000}s 后重试（第 ${attempt} 次）`);
          await sleep(wait);
          continue;
        }
        throw err;
      }
    }
  };

  const failures = [];
  let consecutiveFailures = 0;
  let doneDocs = 0;
  let embeddedChunks = 0;

  for (const doc of todo) {
    if (consecutiveFailures >= 3) {
      console.error('\n连续 3 份失败，中止本次运行，剩余文档下次再补。');
      break;
    }
    const started = Date.now();
    try {
      const rows = db
        .prepare('SELECT idx, content FROM chunks WHERE doc_id = ? AND embedding IS NULL ORDER BY idx')
        .all(doc.id);
      const update = db.prepare('UPDATE chunks SET embedding = ? WHERE doc_id = ? AND idx = ?');
      let embedded = 0;
      for (let i = 0; i < rows.length; i += BATCH) {
        const slice = rows.slice(i, i + BATCH);
        const label = `${doc.title} [${i + 1}-${i + slice.length}/${rows.length}]`;
        const vectors = await embedWithBackoff(
          slice.map((row) => row.content),
          label,
        );
        db.transaction(() => {
          slice.forEach((row, k) => {
            const vec = vectors[k];
            if (vec) update.run(Buffer.from(new Float32Array(vec).buffer), doc.id, row.idx);
          });
        })();
        embedded += slice.length;
        if (i + BATCH < rows.length) await sleep(1500);
      }

      const remain = db
        .prepare('SELECT COUNT(*) AS n FROM chunks WHERE doc_id = ? AND embedding IS NULL')
        .get(doc.id).n;
      const total = db.prepare('SELECT COUNT(*) AS n FROM chunks WHERE doc_id = ?').get(doc.id).n;
      if (remain === 0) {
        db.prepare(
          "UPDATE documents SET status='ready', error='', embed_sig=?, chunk_count=? WHERE id=?",
        ).run(signature, total, doc.id);
      }
      embeddedChunks += embedded;
      doneDocs += 1;
      consecutiveFailures = 0;
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      console.log(
        `已完成 ${doneDocs}/${todo.length}：${fmt(doc)} — 本次补 ${embedded} 段，剩余缺 ${remain}${remain ? '（未清零，保留原状态）' : ''}，用时 ${seconds}s`,
      );
    } catch (err) {
      consecutiveFailures += 1;
      const reason = err instanceof Error ? err.message.slice(0, 200) : String(err);
      failures.push({ doc, reason });
      console.error(`失败：${fmt(doc)} — ${reason}`);
    }
    await sleep(800);
  }

  console.log('\n===== 汇总 =====');
  console.log(`完成 ${doneDocs}/${todo.length} 份，补 ${embeddedChunks} 段向量；失败 ${failures.length} 份。`);
  failures.forEach((failure) => console.log(`  失败：${fmt(failure.doc)} — ${failure.reason}`));
  if (failures.length || doneDocs < todo.length) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
