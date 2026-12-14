import Database from 'better-sqlite3';
import fs from 'node:fs';
import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import path from 'node:path';
import { config } from './config';

export const rootDb = new Database(path.join(config.dataDir, 'app.db'));

function initializeDatabase(db: Database.Database): void {
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('synchronous = NORMAL');
db.pragma('busy_timeout = 5000');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS providers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  base_url TEXT NOT NULL,
  api_key_enc TEXT,
  embed_base_url TEXT,
  embed_api_key_enc TEXT,
  chat_model TEXT NOT NULL,
  embedding_model TEXT,
  temperature REAL NOT NULL DEFAULT 0.7,
  max_tokens INTEGER NOT NULL DEFAULT 2048,
  context_messages INTEGER NOT NULL DEFAULT 12,
  system_prompt TEXT,
  is_active INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  is_default INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

/** 孩子档案：一个家长可建多个，资料库按孩子 × 学科隔离 */
CREATE TABLE IF NOT EXISTS children (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  grade TEXT NOT NULL DEFAULT '',
  avatar TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT '',
  pin_hash TEXT NOT NULL DEFAULT '',
  sort INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

/** 作业讲题会话：一次讲题 = 一个会话，可多次追问 */
CREATE TABLE IF NOT EXISTS tutor_sessions (
  id TEXT PRIMARY KEY,
  child_id TEXT NOT NULL,
  subject TEXT NOT NULL DEFAULT '',
  photo_suggested_subject TEXT NOT NULL DEFAULT '',
  photo_bank_subject TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_tutor_sessions_child ON tutor_sessions(child_id, updated_at);

/** 讲题消息：sources 存本次引用到的资料，image_id 指向 OCR 图片 */
CREATE TABLE IF NOT EXISTS tutor_messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES tutor_sessions(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  ocr_text TEXT NOT NULL DEFAULT '',
  sources TEXT NOT NULL DEFAULT '[]',
  image_id TEXT NOT NULL DEFAULT '',
  anim TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_tutor_messages_session ON tutor_messages(session_id, created_at);

/** 动画讲解观看：一条 = 孩子看完一次讲解主体，报告按孩子汇总次数与模板分布 */
CREATE TABLE IF NOT EXISTS kid_anim_views (
  id TEXT PRIMARY KEY,
  child_id TEXT NOT NULL,
  session_id TEXT NOT NULL DEFAULT '',
  message_id TEXT NOT NULL DEFAULT '',
  tpl TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_kid_anim_views_child ON kid_anim_views(child_id, created_at);

/** 错题本：按孩子隔离；source = tutor / manual / practice / dictation */
CREATE TABLE IF NOT EXISTS kid_mistakes (
  id TEXT PRIMARY KEY,
  child_id TEXT NOT NULL,
  subject TEXT NOT NULL DEFAULT '',
  knowledge TEXT NOT NULL DEFAULT '',
  question TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'manual',
  unit_id TEXT NOT NULL DEFAULT '',
  bank_question_id TEXT NOT NULL DEFAULT '',
  correction_correct INTEGER NOT NULL DEFAULT 0,
  wrong_count INTEGER NOT NULL DEFAULT 1,
  resolved INTEGER NOT NULL DEFAULT 0,
  resolved_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_kid_mistakes_child ON kid_mistakes(child_id, resolved, updated_at);
/* idx_kid_mistakes_unit 由下面的 ensureColumns + 建表后语句创建：老库这一步还没补上 unit_id 列 */

/** 针对性练习：questions 为 JSON，逐题记录作答与对错；scope/unit_id 记录这次出题范围，掌握度据此回写 */
CREATE TABLE IF NOT EXISTS kid_practices (
  id TEXT PRIMARY KEY,
  child_id TEXT NOT NULL,
  subject TEXT NOT NULL DEFAULT '',
  knowledge TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  questions TEXT NOT NULL DEFAULT '[]',
  total INTEGER NOT NULL DEFAULT 0,
  requested_total INTEGER NOT NULL DEFAULT 0,
  answered INTEGER NOT NULL DEFAULT 0,
  correct INTEGER NOT NULL DEFAULT 0,
  unit_id TEXT NOT NULL DEFAULT '',
  scope TEXT NOT NULL DEFAULT '',
  bank_topic_id TEXT NOT NULL DEFAULT '',
  skipped INTEGER NOT NULL DEFAULT 0,
  difficulty INTEGER NOT NULL DEFAULT 2,
  popup INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_kid_practices_child ON kid_practices(child_id, created_at);

CREATE TABLE IF NOT EXISTS kid_question_bank (
  id TEXT PRIMARY KEY,
  child_id TEXT NOT NULL,
  unit_id TEXT NOT NULL,
  knowledge TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  document_id TEXT NOT NULL DEFAULT '',
  question TEXT NOT NULL,
  correct_streak INTEGER NOT NULL DEFAULT 0,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  miss_count INTEGER NOT NULL DEFAULT 0,
  recovered INTEGER NOT NULL DEFAULT 0,
  review_due_at INTEGER,
  review_step INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(child_id, unit_id, fingerprint)
);
CREATE INDEX IF NOT EXISTS idx_kid_question_bank_child ON kid_question_bank(child_id, unit_id, review_due_at);

CREATE TABLE IF NOT EXISTS kid_question_bank_weeks (
  child_id TEXT NOT NULL,
  unit_id TEXT NOT NULL,
  week TEXT NOT NULL,
  state TEXT NOT NULL,
  retry_at INTEGER NOT NULL,
  added INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(child_id, unit_id, week)
);

CREATE TABLE IF NOT EXISTS kid_question_bank_floor_jobs (
  child_id TEXT NOT NULL,
  subject TEXT NOT NULL,
  retry_at INTEGER NOT NULL DEFAULT 0,
  running INTEGER NOT NULL DEFAULT 0,
  run_count INTEGER NOT NULL DEFAULT 0,
  refill_pending INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(child_id, subject)
);

/** 听写词表：家长粘贴，一行一个词 */
CREATE TABLE IF NOT EXISTS dict_lists (
  id TEXT PRIMARY KEY,
  child_id TEXT NOT NULL,
  subject TEXT NOT NULL DEFAULT '语文',
  title TEXT NOT NULL,
  words TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_dict_lists_child ON dict_lists(child_id, created_at);

/** 听写记录：错词同时会进错题本 */
CREATE TABLE IF NOT EXISTS dict_sessions (
  id TEXT PRIMARY KEY,
  child_id TEXT NOT NULL,
  list_id TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  total INTEGER NOT NULL DEFAULT 0,
  right_count INTEGER NOT NULL DEFAULT 0,
  wrong_words TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_dict_sessions_child ON dict_sessions(child_id, created_at);

/**
 * 星星兑换：孩子用星星换奖励（睡前故事券 / 心愿卡 / 亲子游戏券）。
 * 提交后是 pending，等家长兑现（done）或退回（rejected，星星自动还给孩子）。
 * 星星本身不单独记账，余额 = 练习+听写累计 × 减去 pending/done 的花费。
 */
CREATE TABLE IF NOT EXISTS star_redemptions (
  id TEXT PRIMARY KEY,
  child_id TEXT NOT NULL,
  reward_key TEXT NOT NULL,
  title TEXT NOT NULL,
  cost INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_star_redemptions_child ON star_redemptions(child_id, status, created_at);

/**
 * 星星结转：清理历史练习记录前，把当时挣下的星星单独落账。
 * 星星不单独记账（总额来自练习+听写汇总），删练习前先写一行结转补上，余额才不会清零。
 */
CREATE TABLE IF NOT EXISTS kid_star_credits (
  id TEXT PRIMARY KEY,
  child_id TEXT NOT NULL,
  stars INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_kid_star_credits_child ON kid_star_credits(child_id);

/**
 * 学科：自由命名，跟着孩子走（语文/数学/英语只是默认值，可改名可删除）。
 * 学生资料库、错题、练习、单元都以 name 关联，改名时由服务层全库跟随。
 */
CREATE TABLE IF NOT EXISTS subjects (
  id TEXT PRIMARY KEY,
  child_id TEXT NOT NULL,
  name TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_subjects_name ON subjects(child_id, name);
CREATE INDEX IF NOT EXISTS idx_subjects_child ON subjects(child_id, sort);

/**
 * 教材单元进度：一个学科一套单元，state = now 在学 / ok 已掌握 / weak 练得不够 / todo 还没开始。
 * source = textbook 来自教材目录（家长确认过）/ skeleton 年级骨架兜底；mastery 由最近练习与未订正错题算出。
 */
CREATE TABLE IF NOT EXISTS units (
  id TEXT PRIMARY KEY,
  child_id TEXT NOT NULL,
  subject TEXT NOT NULL,
  name TEXT NOT NULL,
  order_idx INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'todo',
  mastery INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'skeleton',
  source_label TEXT NOT NULL DEFAULT '',
  confirmed INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_practice_at TEXT NOT NULL DEFAULT '',
  done INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_units_name ON units(child_id, subject, name);
CREATE INDEX IF NOT EXISTS idx_units_order ON units(child_id, subject, order_idx);

/**
 * 模型用途表：一行一个用途，直接填地址 + Key + 模型，取代旧的「模型池」。
 * 与 providers 一样只存主库（密钥密文用同一个 APP_SECRET），成员库不看这张表。
 */
CREATE TABLE IF NOT EXISTS model_roles (
  role TEXT PRIMARY KEY,
  base_url TEXT NOT NULL DEFAULT '',
  api_key_enc TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  voice TEXT NOT NULL DEFAULT '',
  temperature REAL NOT NULL DEFAULT 0.7,
  max_tokens INTEGER NOT NULL DEFAULT 2048,
  last_test_at TEXT NOT NULL DEFAULT '',
  last_test_ms INTEGER NOT NULL DEFAULT 0,
  last_test_ok INTEGER NOT NULL DEFAULT -1,
  last_test_error TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

/** kind='general' 供通用问答；kind='student' 是孩子学科资料库，仅学习模块使用 */
CREATE TABLE IF NOT EXISTS knowledge_bases (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'general',
  child_id TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY,
  kb_id TEXT NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  source_type TEXT NOT NULL DEFAULT 'file',
  source_name TEXT NOT NULL DEFAULT '',
  char_count INTEGER NOT NULL DEFAULT 0,
  chunk_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  error TEXT NOT NULL DEFAULT '',
  material_type TEXT NOT NULL DEFAULT '',
  allow_citation INTEGER NOT NULL DEFAULT 1,
  bank_generate INTEGER NOT NULL DEFAULT 0,
  bank_target INTEGER NOT NULL DEFAULT 50,
  media_kind TEXT NOT NULL DEFAULT '',
  media_path TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_documents_kb ON documents(kb_id);

CREATE TABLE IF NOT EXISTS kid_document_bank_jobs (
  doc_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
  added INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'queued',
  attempts INTEGER NOT NULL DEFAULT 0,
  retry_at INTEGER NOT NULL DEFAULT 0,
  error TEXT NOT NULL DEFAULT ''
);

/**
 * 材料逐页文本与「学到哪儿」：学生资料库的教材按页落库，家长逐页标
 * status = todo 没标 / now 学习中 / done 已学完；多页可以同时 now（不互斥）。
 * text 只存这一页的正文（与整篇 docPath 并存），出题范围按 marked 页取文本。
 */
CREATE TABLE IF NOT EXISTS document_units (
  doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  unit_id TEXT NOT NULL REFERENCES units(id) ON DELETE CASCADE,
  PRIMARY KEY (doc_id, unit_id)
);

CREATE TABLE IF NOT EXISTS doc_pages (
  doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  page_no INTEGER NOT NULL,
  text TEXT NOT NULL DEFAULT '',
  chars INTEGER NOT NULL DEFAULT 0,
  quality TEXT NOT NULL DEFAULT 'ok',
  status TEXT NOT NULL DEFAULT 'todo',
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (doc_id, page_no)
);

CREATE TABLE IF NOT EXISTS chunks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  kb_id TEXT NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL,
  content TEXT NOT NULL,
  embedding BLOB,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_chunks_kb ON chunks(kb_id);
CREATE INDEX IF NOT EXISTS idx_chunks_doc ON chunks(doc_id);

CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
  content,
  content='chunks',
  content_rowid='id',
  tokenize='trigram'
);
CREATE TRIGGER IF NOT EXISTS chunks_ai AFTER INSERT ON chunks BEGIN
  INSERT INTO chunks_fts(rowid, content) VALUES (new.id, new.content);
END;
CREATE TRIGGER IF NOT EXISTS chunks_ad AFTER DELETE ON chunks BEGIN
  INSERT INTO chunks_fts(chunks_fts, rowid, content) VALUES ('delete', old.id, old.content);
END;
CREATE TRIGGER IF NOT EXISTS chunks_au AFTER UPDATE ON chunks BEGIN
  INSERT INTO chunks_fts(chunks_fts, rowid, content) VALUES ('delete', old.id, old.content);
  INSERT INTO chunks_fts(rowid, content) VALUES (new.id, new.content);
END;

CREATE TABLE IF NOT EXISTS conversation_groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  kb_ids TEXT NOT NULL DEFAULT '[]',
  model TEXT NOT NULL DEFAULT '',
  group_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  sources TEXT NOT NULL DEFAULT '[]',
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id, created_at);

CREATE TABLE IF NOT EXISTS usage_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  model TEXT NOT NULL DEFAULT '',
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  conversation_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_usage_created ON usage_logs(created_at);

CREATE TABLE IF NOT EXISTS resumes (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  file_name TEXT,
  source_type TEXT NOT NULL DEFAULT 'file',
  raw_text TEXT NOT NULL,
  analysis TEXT,
  improved_text TEXT,
  adopted TEXT,
  market TEXT,
  match_result TEXT,
  status TEXT NOT NULL DEFAULT 'parsed',
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_resumes_updated ON resumes(updated_at);

CREATE TABLE IF NOT EXISTS resume_preferences (
 resume_id TEXT PRIMARY KEY REFERENCES resumes(id) ON DELETE CASCADE,
 payload TEXT NOT NULL DEFAULT '{}', revision INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS resume_suggestion_states (
  resume_id TEXT NOT NULL,
  suggestion_id TEXT NOT NULL,
  feedback TEXT NOT NULL DEFAULT '',
  current_json TEXT NOT NULL,
  history_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (resume_id, suggestion_id)
);
`);

db.exec(`
CREATE TABLE IF NOT EXISTS job_recommendations (
  id TEXT PRIMARY KEY,
  resume_id TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'boss',
  job_id TEXT NOT NULL DEFAULT '',
  keyword TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  company TEXT NOT NULL DEFAULT '',
  salary TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT '',
  experience TEXT NOT NULL DEFAULT '',
  degree TEXT NOT NULL DEFAULT '',
  company_scale TEXT NOT NULL DEFAULT '',
  company_stage TEXT NOT NULL DEFAULT '',
  company_industry TEXT NOT NULL DEFAULT '',
  hr_name TEXT NOT NULL DEFAULT '',
  hr_active TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  description TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  score INTEGER NOT NULL DEFAULT 0,
  reason TEXT NOT NULL DEFAULT '',
  strengths TEXT NOT NULL DEFAULT '[]',
  gaps TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_job_recs_resume ON job_recommendations(resume_id, score);

CREATE TABLE IF NOT EXISTS skills (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'terminal',
  enabled INTEGER NOT NULL DEFAULT 1,
  config TEXT NOT NULL DEFAULT '{}',
  secret_enc TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

/** 错题本：一道错题 = 一条记录，mastery/next_review_at 支撑复习闭环 */
CREATE TABLE IF NOT EXISTS mistakes (
  id TEXT PRIMARY KEY,
  kb_id TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL DEFAULT '',
  topic TEXT NOT NULL DEFAULT '',
  question TEXT NOT NULL,
  norm_key TEXT NOT NULL DEFAULT '',
  options TEXT NOT NULL DEFAULT '[]',
  student_answer TEXT NOT NULL DEFAULT '',
  answer TEXT NOT NULL DEFAULT '',
  analysis TEXT NOT NULL DEFAULT '',
  difficulty INTEGER NOT NULL DEFAULT 3,
  tags TEXT NOT NULL DEFAULT '[]',
  source TEXT NOT NULL DEFAULT 'manual',
  source_ref TEXT NOT NULL DEFAULT '',
  image TEXT NOT NULL DEFAULT '',
  wrong_count INTEGER NOT NULL DEFAULT 1,
  review_count INTEGER NOT NULL DEFAULT 0,
  mastery INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'open',
  next_review_at TEXT NOT NULL DEFAULT '',
  last_review_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_mistakes_kb ON mistakes(kb_id, status);
CREATE INDEX IF NOT EXISTS idx_mistakes_review ON mistakes(status, next_review_at);
CREATE INDEX IF NOT EXISTS idx_mistakes_topic ON mistakes(subject, topic);

/** 笔记：统一承载手动笔记、知识扩展、视频笔记，分类走 settings('note_categories') */
CREATE TABLE IF NOT EXISTS notes (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  source TEXT NOT NULL DEFAULT 'manual',
  kb_id TEXT NOT NULL DEFAULT '',
  starred INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_notes_updated ON notes(updated_at);
CREATE INDEX IF NOT EXISTS idx_notes_category ON notes(category);

/** 笔记关联：一条笔记可挂多个对象（知识库/文档/错题/练习/视频/扩展） */
CREATE TABLE IF NOT EXISTS note_links (
  note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (note_id, target_type, target_id)
);
CREATE INDEX IF NOT EXISTS idx_note_links_target ON note_links(target_type, target_id);

/** 针对性练习：一次生成一份题集，题目明细单独存表便于判分与统计 */
CREATE TABLE IF NOT EXISTS practice_sets (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  kb_ids TEXT NOT NULL DEFAULT '[]',
  stage TEXT NOT NULL DEFAULT '',
  focus TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'ai',
  question_count INTEGER NOT NULL DEFAULT 0,
  score INTEGER NOT NULL DEFAULT -1,
  correct_count INTEGER NOT NULL DEFAULT 0,
  answered_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'ready',
  error TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_practice_sets_created ON practice_sets(created_at);

CREATE TABLE IF NOT EXISTS practice_questions (
  id TEXT PRIMARY KEY,
  set_id TEXT NOT NULL REFERENCES practice_sets(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL,
  type TEXT NOT NULL DEFAULT 'choice',
  stem TEXT NOT NULL,
  options TEXT NOT NULL DEFAULT '[]',
  answer TEXT NOT NULL DEFAULT '',
  analysis TEXT NOT NULL DEFAULT '',
  knowledge TEXT NOT NULL DEFAULT '',
  difficulty INTEGER NOT NULL DEFAULT 3,
  mistake_id TEXT NOT NULL DEFAULT '',
  answered TEXT NOT NULL DEFAULT '',
  is_correct INTEGER NOT NULL DEFAULT -1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_practice_questions_set ON practice_questions(set_id, idx);

/** 知识扩展：按学段扩展的竞赛/拓展内容，来源带联网引用 */
CREATE TABLE IF NOT EXISTS extension_items (
  id TEXT PRIMARY KEY,
  kb_id TEXT NOT NULL DEFAULT '',
  module TEXT NOT NULL DEFAULT '奥数',
  stage TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  difficulty INTEGER NOT NULL DEFAULT 3,
  tags TEXT NOT NULL DEFAULT '[]',
  sources TEXT NOT NULL DEFAULT '[]',
  note_id TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'ready',
  error TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_extension_module ON extension_items(module, stage);

/** 动画视频：生成任务与成片元信息，分镜脚本 JSON 存在 script 字段 */
CREATE TABLE IF NOT EXISTS videos (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '',
  kb_ids TEXT NOT NULL DEFAULT '[]',
  topic TEXT NOT NULL DEFAULT '',
  style TEXT NOT NULL DEFAULT 'anime',
  status TEXT NOT NULL DEFAULT 'queued',
  stage TEXT NOT NULL DEFAULT '',
  progress INTEGER NOT NULL DEFAULT 0,
  error TEXT NOT NULL DEFAULT '',
  file_key TEXT NOT NULL DEFAULT '',
  cover_key TEXT NOT NULL DEFAULT '',
  duration_ms INTEGER NOT NULL DEFAULT 0,
  width INTEGER NOT NULL DEFAULT 0,
  height INTEGER NOT NULL DEFAULT 0,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  has_audio INTEGER NOT NULL DEFAULT 0,
  script TEXT NOT NULL DEFAULT '[]',
  transcript TEXT NOT NULL DEFAULT '',
  view_count INTEGER NOT NULL DEFAULT 0,
  like_count INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'kb',
  external_url TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_videos_status ON videos(status, created_at);
CREATE INDEX IF NOT EXISTS idx_videos_category ON videos(category, created_at);

CREATE TABLE IF NOT EXISTS video_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_video_events_video ON video_events(video_id, kind);
`);

// Migration: add group_id to conversations for databases created before groups existed.
const conversationColumns = db.prepare('PRAGMA table_info(conversations)').all() as {
  name: string;
}[];
if (!conversationColumns.some((column) => column.name === 'group_id')) {
  db.exec('ALTER TABLE conversations ADD COLUMN group_id TEXT');
}
// 每个会话独立的知识库检索模式：'' = 跟随全局设置
if (!conversationColumns.some((column) => column.name === 'retrieval_mode')) {
  db.exec("ALTER TABLE conversations ADD COLUMN retrieval_mode TEXT NOT NULL DEFAULT ''");
}
// 每个会话独立绑定的技能（JSON 数组）
if (!conversationColumns.some((column) => column.name === 'skill_ids')) {
  db.exec("ALTER TABLE conversations ADD COLUMN skill_ids TEXT NOT NULL DEFAULT '[]'");
}
// 会话置顶
if (!conversationColumns.some((column) => column.name === 'pinned')) {
  db.exec('ALTER TABLE conversations ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0');
}
// 消息附加信息（终端命令卡片等）
const messageColumns = db.prepare('PRAGMA table_info(messages)').all() as { name: string }[];
if (!messageColumns.some((column) => column.name === 'meta')) {
  db.exec("ALTER TABLE messages ADD COLUMN meta TEXT NOT NULL DEFAULT ''");
}
// 文档向量签名：记录生成向量时用的 Embedding 配置，模型变更后据此提示重建索引
const documentColumns = db.prepare('PRAGMA table_info(documents)').all() as { name: string }[];
if (!documentColumns.some((column) => column.name === 'embed_sig')) {
  db.exec("ALTER TABLE documents ADD COLUMN embed_sig TEXT NOT NULL DEFAULT ''");
}
// 管理员标记：技能模块仅管理员可见
const userColumns = db.prepare('PRAGMA table_info(users)').all() as { name: string }[];
if (!userColumns.some((column) => column.name === 'is_admin')) {
  db.exec('ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0');
}
// 技能分类（自定义标签，删除标签不影响技能本身）
const skillColumns = db.prepare('PRAGMA table_info(skills)').all() as { name: string }[];
if (!skillColumns.some((column) => column.name === 'category')) {
  db.exec("ALTER TABLE skills ADD COLUMN category TEXT NOT NULL DEFAULT ''");
}
// 学习模块补列：老库（本功能上线前建好的表）缺列时按需追加，索引在列齐全后再建
const ensureColumns = (table: string, columns: [string, string][]) => {
  const existing = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (!existing.length) return;
  columns.forEach(([name, ddl]) => {
    if (!existing.some((column) => column.name === name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${ddl}`);
  });
};
ensureColumns('mistakes', [['norm_key', "TEXT NOT NULL DEFAULT ''"]]);
ensureColumns('practice_sets', [['summary', "TEXT NOT NULL DEFAULT ''"]]);
// 学生资料库补列：老库里的知识库默认是 general，保持原样，不进入学习模块
ensureColumns('knowledge_bases', [
  ['kind', "TEXT NOT NULL DEFAULT 'general'"],
  ['child_id', "TEXT NOT NULL DEFAULT ''"],
  ['subject', "TEXT NOT NULL DEFAULT ''"],
]);
ensureColumns('documents', [
  ['material_type', "TEXT NOT NULL DEFAULT ''"],
  ['allow_citation', 'INTEGER NOT NULL DEFAULT 1'],
  ['media_kind', "TEXT NOT NULL DEFAULT ''"],
  ['media_path', "TEXT NOT NULL DEFAULT ''"],
  ['note', "TEXT NOT NULL DEFAULT ''"],
  // 材料可选挂到某个教材单元；不挂的材料照常参与讲解，只是不进单元统计
  ['unit_id', "TEXT NOT NULL DEFAULT ''"],
]);
ensureColumns('documents', [['bank_generate', 'INTEGER NOT NULL DEFAULT 0'], ['bank_target', 'INTEGER NOT NULL DEFAULT 50']]);
const bankAttemptColumnExists = (db.pragma('table_info(kid_question_bank)') as { name: string }[])
  .some((column) => column.name === 'attempt_count');
db.transaction(() => {
  ensureColumns('kid_question_bank', [
    ['document_id', "TEXT NOT NULL DEFAULT ''"],
    ['attempt_count', 'INTEGER NOT NULL DEFAULT 0'],
    ['miss_count', 'INTEGER NOT NULL DEFAULT 0'],
    ['recovered', 'INTEGER NOT NULL DEFAULT 0'],
  ]);
  if (!bankAttemptColumnExists) db.exec(`
    WITH history AS (
      SELECT p.child_id, json_extract(CASE WHEN q.type='object' THEN q.value ELSE '{}' END, '$.bankQuestionId') AS bank_question_id,
        COUNT(*) AS attempts, SUM(json_extract(CASE WHEN q.type='object' THEN q.value ELSE '{}' END, '$.status')='wrong') AS misses
      FROM kid_practices p, json_each(CASE WHEN json_valid(p.questions) THEN p.questions ELSE '[]' END) q
      WHERE json_extract(CASE WHEN q.type='object' THEN q.value ELSE '{}' END, '$.status') IN ('right','wrong') AND json_extract(CASE WHEN q.type='object' THEN q.value ELSE '{}' END, '$.bankQuestionId') IS NOT NULL
      GROUP BY p.child_id, bank_question_id
    )
    UPDATE kid_question_bank AS b SET attempt_count=MAX(b.correct_streak, h.attempts), miss_count=h.misses
      FROM history h WHERE h.bank_question_id=b.id AND h.child_id=b.child_id
  `);
})();
db.exec(`
  CREATE INDEX IF NOT EXISTS idx_question_bank_document ON kid_question_bank(document_id) WHERE document_id <> '';
  CREATE TRIGGER IF NOT EXISTS delete_document_bank_questions AFTER DELETE ON documents BEGIN
    DELETE FROM kid_question_bank WHERE document_id = OLD.id;
  END;
`);
ensureColumns('kid_practices', [
  ['requested_total', 'INTEGER NOT NULL DEFAULT 0'],
  ['bank_topic_id', "TEXT NOT NULL DEFAULT ''"],
  ['unit_id', "TEXT NOT NULL DEFAULT ''"],
  ['scope', "TEXT NOT NULL DEFAULT ''"],
  ['skipped', 'INTEGER NOT NULL DEFAULT 0'],
  // 出题难度：1 基础 / 2 进阶 / 3 挑战；老练习按默认「进阶」展示
  ['difficulty', 'INTEGER NOT NULL DEFAULT 2'],
  // 弹窗作答：1 = 这份练习默认把题卡放进弹窗；老练习按页面作答
  ['popup', 'INTEGER NOT NULL DEFAULT 0'],
]);
ensureColumns('kid_mistakes', [
  ['unit_id', "TEXT NOT NULL DEFAULT ''"],
  ['bank_question_id', "TEXT NOT NULL DEFAULT ''"],
  ['correction_correct', 'INTEGER NOT NULL DEFAULT 0'],
]);
ensureColumns('kid_question_bank_floor_jobs', [['refill_pending', 'INTEGER NOT NULL DEFAULT 0']]);
db.exec("CREATE INDEX IF NOT EXISTS idx_kid_mistakes_bank ON kid_mistakes(child_id, bank_question_id) WHERE bank_question_id <> ''");
ensureColumns('units', [
  ['source_label', "TEXT NOT NULL DEFAULT ''"],
  // 家长手动标「已学完」：和掌握度（练出来的）分开记，出题复习范围看这一列
  ['done', 'INTEGER NOT NULL DEFAULT 0'],
]);
// 对话 v2：孩子专属对话（child_id 非空）与上下文压缩摘要；
// summary_upto 记录「摘要已经覆盖到哪条消息（rowid）」，更早的原文不再进模型上下文
ensureColumns('conversations', [
  ['child_id', "TEXT NOT NULL DEFAULT ''"],
  ['summary', "TEXT NOT NULL DEFAULT ''"],
  ['summary_upto', 'INTEGER NOT NULL DEFAULT 0'],
  ['summary_updated_at', "TEXT NOT NULL DEFAULT ''"],
]);
db.exec(
  "CREATE INDEX IF NOT EXISTS idx_conversations_child ON conversations(child_id, updated_at)",
);
// 讲题消息上的动画描述（JSON）；老库里没有这一列时补上，历史消息照常没有动画按钮
ensureColumns('tutor_sessions', [
  ['photo_suggested_subject', "TEXT NOT NULL DEFAULT ''"],
  ['photo_bank_subject', "TEXT NOT NULL DEFAULT ''"],
]);
ensureColumns('tutor_messages', [['anim', "TEXT NOT NULL DEFAULT ''"]]);
db.exec('CREATE INDEX IF NOT EXISTS idx_kid_mistakes_unit ON kid_mistakes(child_id, unit_id, resolved)');
db.exec('CREATE INDEX IF NOT EXISTS idx_units_order ON units(child_id, subject, order_idx)');
// 学科从「隐含在资料库里」升格为独立清单：每个库第一次建表时按已有学生库播种一次，之后由服务层维护
seedSubjectsIfEmpty(db);
// 一个孩子一个学科只有一本资料库；通用知识库不受约束
db.exec(
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_kb_student_subject ON knowledge_bases(child_id, subject) WHERE kind = 'student'",
);
db.exec('CREATE INDEX IF NOT EXISTS idx_kb_kind ON knowledge_bases(kind, child_id)');
db.exec('CREATE INDEX IF NOT EXISTS idx_mistakes_norm ON mistakes(kb_id, norm_key)');
const adminCount = db.prepare('SELECT COUNT(*) AS n FROM users WHERE is_admin = 1').get() as {
  n: number;
};
if (adminCount.n === 0) {
  db.prepare(
    'UPDATE users SET is_admin = 1 WHERE id = (SELECT id FROM users ORDER BY created_at ASC LIMIT 1)',
  ).run();
}

// 模型服务从「互斥激活」迁移为「可多选启用 + 唯一默认」：enabled 承接 is_active，is_default 标记默认服务
const providerColumns = db.prepare('PRAGMA table_info(providers)').all() as { name: string }[];
if (!providerColumns.some((column) => column.name === 'enabled')) {
  db.exec('ALTER TABLE providers ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1');
  db.exec('UPDATE providers SET enabled = is_active');
}
if (!providerColumns.some((column) => column.name === 'is_default')) {
  db.exec('ALTER TABLE providers ADD COLUMN is_default INTEGER NOT NULL DEFAULT 0');
  db.exec('UPDATE providers SET is_default = CASE WHEN is_active = 1 THEN 1 ELSE 0 END');
}
// 模型服务卡片化：分类标签 + 最近一次连通性测试结果，和技能中心的信息密度对齐
for (const column of [
  { name: 'category', sql: "ALTER TABLE providers ADD COLUMN category TEXT NOT NULL DEFAULT ''" },
  { name: 'description', sql: "ALTER TABLE providers ADD COLUMN description TEXT NOT NULL DEFAULT ''" },
  { name: 'last_test_at', sql: "ALTER TABLE providers ADD COLUMN last_test_at TEXT NOT NULL DEFAULT ''" },
  { name: 'last_test_ms', sql: 'ALTER TABLE providers ADD COLUMN last_test_ms INTEGER NOT NULL DEFAULT 0' },
  { name: 'last_test_ok', sql: 'ALTER TABLE providers ADD COLUMN last_test_ok INTEGER NOT NULL DEFAULT -1' },
  { name: 'last_test_error', sql: "ALTER TABLE providers ADD COLUMN last_test_error TEXT NOT NULL DEFAULT ''" },
]) {
  if (!providerColumns.some((item) => item.name === column.name)) db.exec(column.sql);
}
// 数据异常兜底：保证「默认服务必须处于启用状态」「至少存在一个默认服务」
db.exec(
  'UPDATE providers SET is_default = 0 WHERE is_default = 1 AND enabled = 0',
);
const defaultCount = db.prepare('SELECT COUNT(*) AS n FROM providers WHERE is_default = 1').get() as {
  n: number;
};
if (defaultCount.n === 0) {
  db.exec(
    'UPDATE providers SET is_default = 1 WHERE rowid = (SELECT rowid FROM providers WHERE enabled = 1 ORDER BY created_at ASC, rowid ASC LIMIT 1)',
  );
}

  db.prepare("DELETE FROM sessions WHERE expires_at < datetime('now')").run();
}

/**
 * 学科清单播种（每个数据库各自播一次，主库与成员库都一样）。
 * 已有孩子：把他真实存在过的学生资料库学科认下来；一个学科都没有的孩子：给默认的语数英。
 * 之后不再自动补，避免用户删光学科后重启又被塞回来。
 */
function seedSubjectsIfEmpty(target: Database.Database): void {
  const existing = target.prepare('SELECT COUNT(*) AS n FROM subjects').get() as { n: number };
  if (existing.n > 0) return;
  const children = target
    .prepare('SELECT id FROM children ORDER BY sort ASC, created_at ASC')
    .all() as { id: string }[];
  if (!children.length) return;
  const insert = target.prepare('INSERT INTO subjects (id, child_id, name, sort) VALUES (?, ?, ?, ?)');
  const fromKbs = target.prepare(
    "SELECT DISTINCT subject FROM knowledge_bases WHERE kind = 'student' AND child_id = ? AND subject <> '' ORDER BY subject",
  );
  const defaults = ['语文', '数学', '英语'];
  target.transaction(() => {
    children.forEach((child) => {
      const subjects = (fromKbs.all(child.id) as { subject: string }[]).map((row) => row.subject);
      const list = subjects.length ? subjects : defaults;
      list.forEach((name, index) => insert.run(newId(), child.id, name, index));
    });
  })();
}
initializeDatabase(rootDb);

export interface Workspace { database: Database.Database; directory: string; userId: string }
const workspaceContext = new AsyncLocalStorage<Workspace>();
const workspaceCache = new Map<string, Workspace>();
export function currentWorkspace(): Workspace | undefined { return workspaceContext.getStore(); }
export function workspaceDirectory(): string { return currentWorkspace()?.directory || config.dataDir; }
export function runInWorkspace<T>(workspace: Workspace | undefined, fn: () => T): T {
  return workspace ? workspaceContext.run(workspace, fn) : workspaceContext.exit(fn);
}
export function workspaceForUser(user: { id: string; isAdmin: boolean }): Workspace | undefined {
  // Existing administrators retain their original workspace, database and files unchanged.
  if (user.isAdmin) return undefined;
  const saved = workspaceCache.get(user.id);
  if (saved) { syncProviderMetadata(saved.database); return saved; }
  const directory = path.join(config.dataDir, 'workspaces', crypto.createHash('sha256').update(user.id).digest('hex'));
  fs.mkdirSync(directory, { recursive: true });
  const database = new Database(path.join(directory, 'app.db'));
  initializeDatabase(database);
  syncProviderMetadata(database);
  const workspace = { database, directory, userId: user.id };
  workspaceCache.set(user.id, workspace);
  return workspace;
}
function syncProviderMetadata(database: Database.Database): void {
  // Statistics need model/provider labels. Never copy platform credentials into a member DB.
  const rows = rootDb.prepare('SELECT id, name, base_url, chat_model, enabled, is_default, category, description FROM providers').all() as { id: string; name: string; base_url: string; chat_model: string; enabled: number; is_default: number; category: string; description: string }[];
  database.transaction(() => {
    database.prepare('DELETE FROM providers').run();
    const put = database.prepare('INSERT INTO providers (id,name,base_url,chat_model,enabled,is_default,category,description) VALUES (?,?,?,?,?,?,?,?)');
    rows.forEach(row => put.run(row.id, row.name, row.base_url, row.chat_model, row.enabled, row.is_default, row.category, row.description));
  })();
}
function activeDatabase(): Database.Database { return currentWorkspace()?.database || rootDb; }
export const db = new Proxy(rootDb, {
  get(_target, key) {
    // A module-level transaction factory must resolve its database at invocation time.
    if (key === 'transaction') return (fn: (...args: any[]) => any) => (...args: any[]) => activeDatabase().transaction(fn)(...args);
    const database = activeDatabase();
    const value = Reflect.get(database, key, database);
    return typeof value === 'function' ? value.bind(database) : value;
  },
});
const platformSettings = new Set(['llm', 'rag', 'general', 'pricing', 'prompts', 'chatPolicy', 'accounts', 'video']);
function settingsDatabase(key: string): Database.Database { return platformSettings.has(key) ? rootDb : activeDatabase(); }

export function newId(): string {
  return crypto.randomUUID();
}

export function getSetting<T>(key: string, fallback: T): T {
  const row = settingsDatabase(key).prepare('SELECT value FROM settings WHERE key = ?').get(key) as
    | { value: string }
    | undefined;
  if (!row) return fallback;
  try {
    return { ...fallback, ...(JSON.parse(row.value) as object) } as T;
  } catch {
    return fallback;
  }
}

export function saveSetting(key: string, value: unknown): void {
  settingsDatabase(key).prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(key, JSON.stringify(value));
}

