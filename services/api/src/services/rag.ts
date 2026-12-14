import fs from 'node:fs';
import path from 'node:path';
import { workspaceDirectory, currentWorkspace, runInWorkspace, type Workspace } from '../db';
import { db } from '../db';
import { embedTexts, getRagSettings } from './llm';
import { currentEmbedSignature, embeddingReady } from './modelroles';
import { chunkText } from './chunk';
import { extractText } from './extract';
import { IMAGE_EXTENSIONS } from './images';
import { ensureSinglePage, removePageImages, replaceDocPages, type PageTextInput } from './docpages';

function docsDir(): string {
  const directory = path.join(workspaceDirectory(), 'docs');
  fs.mkdirSync(directory, { recursive: true });
  return directory;
}

export function docPath(docId: string): string {
  return path.join(docsDir(), `${docId}.txt`);
}

/** 上传原始文件（解析完成前保留，便于异步解析与失败重试） */
export function rawDocPath(docId: string): string {
  return path.join(docsDir(), `${docId}.raw`);
}

/** 音频/视频原文件：不入检索，只用于孩子资料库里播放 */
export function mediaDocPath(docId: string): string {
  return path.join(docsDir(), `${docId}.media`);
}

export function saveDocContent(docId: string, text: string): void {
  fs.writeFileSync(docPath(docId), text, 'utf8');
}

export function removeDocContent(docId: string): void {
  for (const file of [docPath(docId), rawDocPath(docId), mediaDocPath(docId)]) {
    try {
      fs.unlinkSync(file);
    } catch {
      // ignore
    }
  }
  removePageImages(docId);
}

const queue: { docId: string; workspace: Workspace | undefined }[] = [];
let running = false;

export function enqueueDocument(docId: string): void {
  const workspace = currentWorkspace();
  if (!queue.some(job => job.docId === docId && job.workspace?.directory === workspace?.directory)) queue.push({ docId, workspace });
  void drain();
}

async function drain(): Promise<void> {
  if (running) return;
  running = true;
  try {
    while (queue.length) {
      const { docId, workspace } = queue.shift()!;
      await runInWorkspace(workspace, () => processDocument(docId).catch((err) => {
        console.error('[index] failed', docId, err);
        db.prepare("UPDATE documents SET status='failed', error=? WHERE id=?").run(
          err instanceof Error ? err.message.slice(0, 400) : '索引失败',
          docId,
        );
      }));
    }
  } finally {
    running = false;
  }
}

export async function processDocument(docId: string): Promise<void> {
  const doc = db
    .prepare(
      `SELECT d.id, d.kb_id, d.title, d.source_name, d.source_type, d.media_kind,
              (SELECT kind FROM knowledge_bases WHERE id = d.kb_id) AS kb_kind
         FROM documents d WHERE d.id = ?`,
    )
    .get(docId) as
    | {
        id: string;
        kb_id: string;
        title: string;
        source_name: string;
        source_type: string;
        media_kind: string;
        kb_kind: string;
      }
    | undefined;
  if (!doc) return;
  // 音视频只存放与播放，不做文本解析和向量化
  if (doc.media_kind) {
    db.prepare("UPDATE documents SET status='ready', char_count=0, chunk_count=0, error='' WHERE id=?").run(docId);
    return;
  }

  db.prepare("UPDATE documents SET status='indexing', error='' WHERE id=?").run(docId);

  const student = doc.kb_kind === 'student';
  const rawFile = rawDocPath(docId);
  const sourceName = doc.source_name || doc.title;
  const sourceExt = path.extname(sourceName).toLowerCase();
  let text = '';
  // 逐页正文只在真正解析原文件时重算；老材料已没有原文件时保持已有分页不动
  let pageTexts: PageTextInput[] | null = null;
  if (fs.existsSync(rawFile) && doc.source_type !== 'image-reviewed') {
    // 上传的文件在后台解析：扫描版 PDF 会在这里走 OCR，不阻塞上传请求
    const extracted = await extractText(sourceName, fs.readFileSync(rawFile), { ocr: true });
    text = extracted.text;
    pageTexts = extracted.pages ?? [{ pageNo: 1, text }];
    db.prepare('UPDATE documents SET title = ?, char_count = ? WHERE id = ?').run(
      extracted.title || doc.title,
      text.length,
      docId,
    );
    // 学生库的 PDF 保留原文件：源资料预览按需转页图，重新解析也能复用；
    // 图片照旧保留（原图就是唯一一页）；音视频另一条链路。
    const keepRaw =
      IMAGE_EXTENSIONS.has(sourceExt) || (student && sourceExt === '.pdf');
    if (text.trim() && !keepRaw) fs.unlinkSync(rawFile);
  } else {
    const file = docPath(docId);
    text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  }

  if (!text.trim()) {
    db.prepare(
      "UPDATE documents SET status='failed', error=?, chunk_count=0 WHERE id=?",
    ).run(
      sourceExt === '.pdf'
        ? '扫描件 OCR 未识别出文字，请检查文件清晰度，或改用可复制文字的 PDF'
        : '未解析到文本内容',
      docId,
    );
    return;
  }

  saveDocContent(docId, text);

  // 学生资料库的材料按页落库，供源资料预览逐页打标；通用库不铺分页，避免多余磁盘与耗时
  if (student) {
    if (pageTexts) replaceDocPages(docId, pageTexts);
    else ensureSinglePage(docId, text);
  }

  const rag = getRagSettings();
  const parts = chunkText(text, rag.chunkSize, rag.chunkOverlap);

  const insert = db.prepare('INSERT INTO chunks (doc_id, kb_id, idx, content) VALUES (?, ?, ?, ?)');
  db.transaction(() => {
    db.prepare('DELETE FROM chunks WHERE doc_id = ?').run(docId);
    parts.forEach((content, idx) => insert.run(docId, doc.kb_id, idx, content));
  })();

  let warning = '';
  // 向量化只认「设置 - 模型配置」里那一行：这里若继续看旧默认服务的 embeddingModel，
  // 用途表配好了也永远不会建向量，检索一直悄悄退回关键词，界面上却显示「已配置」。
  if (embeddingReady()) {
    try {
      const vectors = await embedTexts(parts);
      const update = db.prepare('UPDATE chunks SET embedding = ? WHERE doc_id = ? AND idx = ?');
      db.transaction(() => {
        parts.forEach((_, idx) => {
          const vec = vectors[idx];
          if (vec) update.run(Buffer.from(new Float32Array(vec).buffer), docId, idx);
        });
      })();
      // 记录生成这批向量时的 Embedding 配置，模型变更后据此提示重建
      db.prepare('UPDATE documents SET embed_sig = ? WHERE id = ?').run(
        currentEmbedSignature(),
        docId,
      );
    } catch (err) {
      warning = `向量化失败，已回退关键词检索：${
        err instanceof Error ? err.message.slice(0, 200) : '未知错误'
      }`;
    }
  } else {
    warning = '未配置「资料向量化」，当前使用关键词检索';
  }

  db.prepare(
    "UPDATE documents SET status='ready', chunk_count=?, char_count=?, error=? WHERE id=?",
  ).run(parts.length, text.length, warning, docId);

  if (student) {
    // 索引完成后交给独立后台队列，出题不会阻塞资料上传或其他索引任务。
    void import('./questionBank')
      .then(({ enqueueDocumentBank }) => enqueueDocumentBank(docId))
      .catch((error) => console.error('[question-bank] unable to queue document', error));
  }
}

export function resumePendingDocuments(): void {
  db.prepare("UPDATE documents SET status='pending' WHERE status='indexing'").run();
  // 失败文档保留原始文件，由用户手动「重新索引」触发重试；启动时不自动重跑，避免重复 OCR
  const rows = db.prepare("SELECT id FROM documents WHERE status='pending'").all() as {
    id: string;
  }[];
  rows.forEach((r) => enqueueDocument(r.id));
}

export interface RetrievedChunk {
  chunkId: number;
  docId: string;
  docTitle: string;
  kbId: string;
  kbName: string;
  idx: number;
  content: string;
  score: number;
}

function f32(buf: Buffer): Float32Array {
  const copy = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  return new Float32Array(copy);
}

function placeholders(n: number): string {
  return Array.from({ length: n }, () => '?').join(',');
}

/** 文档级过滤：孩子资料库里「不允许引用」的材料在检索阶段就排除掉 */
function docFilter(docIds: string[] | undefined, alias = 'c'): { sql: string; params: string[] } {
  if (!docIds) return { sql: '', params: [] };
  if (!docIds.length) return { sql: ' AND 0', params: [] };
  return { sql: ` AND ${alias}.doc_id IN (${placeholders(docIds.length)})`, params: [...docIds] };
}

const CJK_RE = /[\u4e00-\u9fa5]/;

// 口语化提问里的高频词，去掉后再做匹配，避免整句短语把召回率压死
const STOP_WORDS = [
  '是什么', '什么', '怎么样', '怎么', '怎样', '如何', '为什么', '有哪些', '哪些', '多少',
  '请问', '帮我', '帮忙', '一下', '可以', '是否', '有没有', '以及', '还有', '需要',
  '关于', '这个', '那个', '我们', '你们', '他们', '吗', '呢', '吧', '啊', '的', '了',
];

const STOP_GRAMS = new Set([
  '什么', '怎么', '如何', '哪些', '多少', '可以', '是否', '这个', '那个', '我们',
  '你们', '他们', '请问', '帮我', '一下',
]);

const CHUNK_SELECT = `SELECT c.id, c.doc_id, c.kb_id, c.idx, c.content,
        d.title AS doc_title, k.name AS kb_name
   FROM chunks c
   JOIN documents d ON d.id = c.doc_id
   JOIN knowledge_bases k ON k.id = c.kb_id`;

/**
 * 中文没有空格，这里用 2~4 字滑窗生成特征词：短词负责召回，长词负责打分。
 * 英文/数字按整体作为一个特征词。
 */
export function queryFeatures(query: string): string[] {
  let text = query.toLowerCase();
  for (const w of STOP_WORDS) text = text.split(w).join(' ');
  const features = new Set<string>();
  for (const seg of text.split(/[^\p{L}\p{N}]+/u)) {
    if (!seg) continue;
    if (!CJK_RE.test(seg)) {
      if (seg.length >= 2) features.add(seg);
      continue;
    }
    for (let n = 2; n <= 4 && n <= seg.length; n += 1) {
      for (let i = 0; i + n <= seg.length; i += 1) {
        const gram = seg.slice(i, i + n);
        if (!STOP_GRAMS.has(gram)) features.add(gram);
      }
    }
  }
  return Array.from(features).slice(0, 48);
}

function featureWeight(f: string): number {
  return f.length >= 4 ? 3 : f.length === 3 ? 2 : 1;
}

/** 「读全部 / 总结 / 出题」这类问题需要跨文档覆盖，靠关键词只能命中一两段 */
const BROAD_QUERY_RE =
  /所有|全部|整体|完整|逐一|逐篇|每篇|每个|各篇|分别|通读|读取|梳理|总结|概括|归纳|提炼|出\s*\d*\s*[-~—到至]?\s*\d*\s*(道)?\s*(题|卷)|练习|测验|学习情况|掌握情况|知识清单|知识点|目录|大纲/;

export function isBroadQuery(query: string): boolean {
  return BROAD_QUERY_RE.test(query);
}

/**
 * 广域问题用关键词很难覆盖全部资料，这里按文档体量比例均匀抽样，
 * 保证模型拿到多篇资料，而不是只看到命中率最高的那一段。
 */
/** 无相关性可依时的广域抽样：按文档轮转取段，保证覆盖所有文档 */
export function coverageSample(
  kbIds: string[],
  limit: number,
  used: Set<number>,
  docIds?: string[],
): RetrievedChunk[] {
  if (limit <= 0) return [];
  if (docIds && !docIds.length) return [];
  const ph = placeholders(kbIds.length);
  const docWhere = docFilter(docIds);
  const docs = db
    .prepare(
      `SELECT c.doc_id, c.kb_id, d.title AS doc_title, k.name AS kb_name, COUNT(*) AS chunk_count
         FROM chunks c
         JOIN documents d ON d.id = c.doc_id
         JOIN knowledge_bases k ON k.id = c.kb_id
        WHERE c.kb_id IN (${ph})${docWhere.sql}
        GROUP BY c.doc_id
        ORDER BY d.created_at ASC`,
    )
    .all(...kbIds, ...docWhere.params) as {
    doc_id: string;
    kb_id: string;
    doc_title: string;
    kb_name: string;
    chunk_count: number;
  }[];
  if (!docs.length) return [];

  const totalChunks = docs.reduce((sum, doc) => sum + doc.chunk_count, 0) || 1;
  const pickStmt = db.prepare(
    `SELECT c.id, c.doc_id, c.kb_id, c.idx, c.content, d.title AS doc_title, k.name AS kb_name
       FROM chunks c
       JOIN documents d ON d.id = c.doc_id
       JOIN knowledge_bases k ON k.id = c.kb_id
      WHERE c.doc_id = ? AND c.idx = ?`,
  );

  const perDoc: RetrievedChunk[][] = [];
  for (const doc of docs) {
    const quota = Math.max(1, Math.round((limit * doc.chunk_count) / totalChunks));
    const picks: RetrievedChunk[] = [];
    for (let j = 0; j < quota; j += 1) {
      const idx =
        quota === 1 ? 0 : Math.round((j * (doc.chunk_count - 1)) / (quota - 1));
      const row = pickStmt.get(doc.doc_id, idx) as RawRow | undefined;
      if (row && !used.has(row.id) && !picks.some((p) => p.chunkId === row.id)) {
        picks.push(toChunk(row, 0.02));
      }
    }
    if (picks.length) perDoc.push(picks);
  }

  // 轮转合并，避免大文档把名额全部占满
  const out: RetrievedChunk[] = [];
  for (let round = 0; out.length < limit; round += 1) {
    let progressed = false;
    for (const picks of perDoc) {
      const chunk = picks[round];
      if (!chunk) continue;
      progressed = true;
      if (out.length >= limit) break;
      if (!used.has(chunk.chunkId)) {
        used.add(chunk.chunkId);
        out.push(chunk);
      }
    }
    if (!progressed) break;
  }
  return out;
}

function keywordSearch(kbIds: string[], query: string, limit: number, docIds?: string[]): RetrievedChunk[] {
  if (docIds && !docIds.length) return [];
  const ph = placeholders(kbIds.length);
  const docWhere = docFilter(docIds);
  const features = queryFeatures(query);
  if (!features.length) return [];

  const grams = features.filter((f) => f.length >= 3).slice(0, 14);
  const shorts = features.filter((f) => f.length < 3).slice(0, 8);
  const pool = Math.max(limit * 4, 40);
  const rows = new Map<number, RawRow>();

  if (grams.length) {
    // trigram 分词下，>=3 字的短语等价于子串匹配
    const match = grams.map((g) => `"${g.replace(/"/g, '""')}"`).join(' OR ');
    try {
      const found = db
        .prepare(
          `SELECT c.id, c.doc_id, c.kb_id, c.idx, c.content, d.title AS doc_title, k.name AS kb_name
             FROM chunks_fts
             JOIN chunks c ON c.id = chunks_fts.rowid
             JOIN documents d ON d.id = c.doc_id
             JOIN knowledge_bases k ON k.id = c.kb_id
            WHERE chunks_fts MATCH ? AND c.kb_id IN (${ph})${docWhere.sql}
            ORDER BY bm25(chunks_fts)
            LIMIT ?`,
        )
        .all(match, ...kbIds, ...docWhere.params, pool) as RawRow[];
      found.forEach((r) => rows.set(r.id, r));
    } catch {
      // 查询串特殊字符导致语法错误时忽略，退到短词 LIKE
    }
  }

  if (shorts.length) {
    const cond = shorts.map(() => 'c.content LIKE ?').join(' OR ');
    const params = shorts.map((s) => `%${s}%`);
    const found = db
      .prepare(
        `SELECT c.id, c.doc_id, c.kb_id, c.idx, c.content, d.title AS doc_title, k.name AS kb_name
           FROM chunks c
           JOIN documents d ON d.id = c.doc_id
           JOIN knowledge_bases k ON k.id = c.kb_id
          WHERE (${cond}) AND c.kb_id IN (${ph})${docWhere.sql}
          LIMIT ?`,
      )
      .all(...params, ...kbIds, ...docWhere.params, pool) as RawRow[];
    found.forEach((r) => rows.set(r.id, r));
  }

  if (!rows.size) {
    const whole = query.trim().slice(0, 40);
    if (whole) {
      const found = db
        .prepare(`${CHUNK_SELECT} WHERE c.content LIKE ? AND c.kb_id IN (${ph})${docWhere.sql} LIMIT ?`)
        .all(`%${whole}%`, ...kbIds, ...docWhere.params, limit) as RawRow[];
      found.forEach((r) => rows.set(r.id, r));
    }
  }

  const totalWeight = features.reduce((sum, f) => sum + featureWeight(f), 0) || 1;
  const scored: RetrievedChunk[] = [];
  for (const row of rows.values()) {
    const content = row.content.toLowerCase();
    let hit = 0;
    for (const f of features) {
      if (content.includes(f)) hit += featureWeight(f);
    }
    if (!hit) continue;
    const score = Math.min(1, hit / totalWeight);
    if (score < 0.05) continue;
    scored.push(toChunk(row, score));
  }

  return scored.sort((a, b) => b.score - a.score).slice(0, limit);
}

interface RawRow {
  id: number;
  doc_id: string;
  kb_id: string;
  idx: number;
  content: string;
  doc_title: string;
  kb_name: string;
}

function toChunk(row: RawRow, score: number): RetrievedChunk {
  return {
    chunkId: row.id,
    docId: row.doc_id,
    docTitle: row.doc_title,
    kbId: row.kb_id,
    kbName: row.kb_name,
    idx: row.idx,
    content: row.content,
    score,
  };
}

function vectorSearch(
  kbIds: string[],
  queryVec: number[],
  limit: number,
  docIds?: string[],
): RetrievedChunk[] {
  if (docIds && !docIds.length) return [];
  const ph = placeholders(kbIds.length);
  const docWhere = docFilter(docIds);
  const stmt = db.prepare(
    `SELECT c.id, c.doc_id, c.kb_id, c.idx, c.content, c.embedding,
            d.title AS doc_title, k.name AS kb_name
     FROM chunks c
     JOIN documents d ON d.id = c.doc_id
     JOIN knowledge_bases k ON k.id = c.kb_id
     WHERE c.kb_id IN (${ph}) AND c.embedding IS NOT NULL${docWhere.sql}`,
  );

  // Stream rows and keep only a bounded top-N to stay memory-friendly on 2G servers.
  const top: { row: RawRow; sim: number }[] = [];
  for (const row of stmt.iterate(...kbIds, ...docWhere.params) as Iterable<RawRow & { embedding: Buffer }>) {
    const vec = f32(row.embedding);
    if (vec.length !== queryVec.length) continue;
    let dot = 0;
    for (let i = 0; i < vec.length; i += 1) dot += vec[i] * queryVec[i];
    if (top.length === limit && dot <= top[top.length - 1].sim) continue;
    top.push({ row, sim: dot });
    top.sort((a, b) => b.sim - a.sim);
    if (top.length > limit) top.pop();
  }
  return top.map(({ row, sim }) => toChunk(row, sim));
}

export type RetrievalMode = 'hybrid' | 'vector' | 'keyword';

export async function retrieveChunks(
  kbIds: string[],
  query: string,
  opts?: { topK?: number; mode?: RetrievalMode; docIds?: string[] },
): Promise<RetrievedChunk[]> {
  if (!kbIds.length || !query.trim()) return [];
  if (opts?.docIds && !opts.docIds.length) return [];
  const docIds = opts?.docIds;
  const rag = getRagSettings();
  const mode = opts?.mode ?? rag.mode;
  const broad = isBroadQuery(query);
  // 广域问题放宽召回数量，避免「读全部内容」只拿到一两段
  const baseTopK = opts?.topK || rag.topK;
  const topK = Math.min(24, Math.max(1, broad ? Math.max(baseTopK, 20) : baseTopK));
  const pool = Math.max(topK * 4, broad ? 80 : 0);

  let vector: RetrievedChunk[] = [];
  if (mode !== 'keyword') {
    try {
      const [qvec] = await embedTexts([query]);
      if (qvec) vector = vectorSearch(kbIds, qvec, pool, docIds);
    } catch (err) {
      console.warn('[rag] vector search unavailable:', err instanceof Error ? err.message : err);
    }
  }

  const keyword = mode !== 'vector' ? keywordSearch(kbIds, query, pool, docIds) : [];

  if (!vector.length && !keyword.length) {
    // 关键词完全没命中时，广域问题仍给出覆盖性资料，避免回答「没有内容」
    return broad ? coverageSample(kbIds, topK, new Set<number>(), docIds) : [];
  }

  // Reciprocal rank fusion
  const fused = new Map<number, { chunk: RetrievedChunk; rrf: number; sim: number | null }>();
  vector.forEach((c, i) => {
    fused.set(c.chunkId, { chunk: c, rrf: 1 / (60 + i + 1), sim: c.score });
  });
  keyword.forEach((c, i) => {
    const existing = fused.get(c.chunkId);
    if (existing) existing.rrf += 1 / (60 + i + 1);
    else fused.set(c.chunkId, { chunk: c, rrf: 1 / (60 + i + 1), sim: null });
  });

  const results = Array.from(fused.values())
    .sort((a, b) => b.rrf - a.rrf)
    .map(({ chunk, sim }) => ({
      ...chunk,
      score: sim !== null ? Math.max(0, Math.min(1, sim)) : chunk.score,
    }))
    .filter((c) => (vector.length ? c.score >= rag.minScore || mode === 'hybrid' : true));

  const picked = results.slice(0, topK);
  if (broad && picked.length < topK) {
    const used = new Set(picked.map((c) => c.chunkId));
    picked.push(...coverageSample(kbIds, topK - picked.length, used, docIds));
  }
  return picked;
}

/**
 * 深度模式：多个查询角度分别召回后合并去重，必要时补跨文档采样，
 * 并按字符预算裁剪，避免上下文过长拖慢推理模型。
 */
export async function retrieveForQueries(
  kbIds: string[],
  queries: string[],
  opts?: { topK?: number; mode?: RetrievalMode; budgetChars?: number; docIds?: string[] },
): Promise<RetrievedChunk[]> {
  if (!kbIds.length) return [];
  if (opts?.docIds && !opts.docIds.length) return [];
  const merged = new Map<number, RetrievedChunk>();
  for (const query of queries.filter((q) => q.trim()).slice(0, 5)) {
    const list = await retrieveChunks(kbIds, query, {
      topK: opts?.topK,
      mode: opts?.mode,
      docIds: opts?.docIds,
    });
    for (const chunk of list) {
      const prev = merged.get(chunk.chunkId);
      if (!prev || chunk.score > prev.score) merged.set(chunk.chunkId, chunk);
    }
  }
  if (queries.some((q) => isBroadQuery(q))) {
    const used = new Set(merged.keys());
    for (const chunk of coverageSample(kbIds, 14, used, opts?.docIds)) merged.set(chunk.chunkId, chunk);
  }
  const sorted = Array.from(merged.values()).sort((a, b) => b.score - a.score);
  const budget = opts?.budgetChars ?? 20_000;
  const out: RetrievedChunk[] = [];
  let chars = 0;
  for (const chunk of sorted) {
    if (out.length >= 30) break;
    if (chars + chunk.content.length > budget && out.length >= 8) break;
    out.push(chunk);
    chars += chunk.content.length;
  }
  return out;
}

/** 按规划出的重点文档标题，直接取该文档的前几段 */
export function chunksOfDocs(
  kbIds: string[],
  titles: string[],
  perDoc = 2,
): RetrievedChunk[] {
  if (!kbIds.length || !titles.length) return [];
  const ph = placeholders(kbIds.length);
  const pick = db.prepare(
    `SELECT c.id, c.doc_id, c.kb_id, c.idx, c.content, d.title AS doc_title, k.name AS kb_name
       FROM chunks c
       JOIN documents d ON d.id = c.doc_id
       JOIN knowledge_bases k ON k.id = c.kb_id
      WHERE d.title LIKE ? AND c.kb_id IN (${ph})
      ORDER BY c.idx ASC LIMIT ?`,
  );
  const out: RetrievedChunk[] = [];
  for (const title of titles.slice(0, 8)) {
    const rows = pick.all(`%${title}%`, ...kbIds, perDoc) as RawRow[];
    rows.forEach((row) => out.push(toChunk(row, 0.03)));
  }
  return out;
}

export function buildContext(chunks: RetrievedChunk[]): { contextText: string; sources: unknown[] } {
  const contextText = chunks
    .map(
      (c, i) =>
        `[${i + 1}] 来源：${c.kbName} / ${c.docTitle}（第 ${c.idx + 1} 段）\n${c.content}`,
    )
    .join('\n\n---\n\n');

  const sources = chunks.map((c, i) => ({
    index: i + 1,
    kbId: c.kbId,
    kbName: c.kbName,
    docId: c.docId,
    docTitle: c.docTitle,
    chunkIdx: c.idx,
    score: Number(c.score.toFixed(3)),
    snippet: c.content.slice(0, 300),
    content: c.content,
  }));

  return { contextText, sources };
}
