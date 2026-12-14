import { api } from '../api';
import { readSse } from '../sse';

export interface ChildSummary {
  id: string;
  name: string;
  grade: string;
  avatar: string;
  color: string;
  sort: number;
  hasPin: boolean;
  materialCount: number;
  readyCount: number;
  subjectCount: number;
  unresolvedMistakes: number;
  stars: number;
  dictLists: number;
  /** 星星小铺里等家长兑现的奖励数 */
  pendingRewards: number;
  createdAt: string;
}

export interface EmbedStatus {
  canEmbed: boolean;
  signature: string;
  totalChunks: number;
  embeddedChunks: number;
  staleDocs: number;
}

export interface SubjectInfo {
  subject: string;
  kbId: string;
  sort: number;
  count: number;
  readyCount: number;
  citableCount: number;
  unitCount: number;
  unitsDone: number;
  currentUnit: string;
  unresolvedMistakes: number;
  practiceCount: number;
  embed: EmbedStatus;
}

/** 「学科清单」接口的一行：家长能改名、能删除，名字是自由文本 */
export interface SubjectItem {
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

export type UnitState = 'now' | 'ok' | 'weak' | 'doing' | 'todo';

export interface UnitView {
  id: string;
  name: string;
  orderIdx: number;
  state: UnitState;
  stateLabel: string;
  mastery: number;
  source: 'textbook' | 'skeleton';
  sourceLabel: string;
  confirmed: boolean;
  attempts: number;
  openMistakes: number;
  lastPracticeAt: string;
  /** 家长手动标过「已学完」 */
  done: boolean;
}

export interface UnitOverview {
  subject: string;
  items: UnitView[];
  source: 'textbook' | 'skeleton' | 'none';
  sourceLabel: string;
  confirmed: boolean;
  current: UnitView | null;
  weakest: UnitView | null;
  mastered: number;
  /** 家长标「已学完」的单元数，和练出来的 mastered 分开 */
  doneCount: number;
  total: number;
  avgMastery: number;
}

/** 目录识别的候选：AI 读到的单元，家长勾选后才写库 */
export interface UnitCandidate {
  name: string;
  order: number;
  keep: boolean;
  reason: string;
}

export interface ScanUnitsResult {
  subject: string;
  items: UnitCandidate[];
  sourceLabel: string;
  docTitles: string[];
  documentId?: string;
  note: string;
  existing: number;
}

export type PracticeScope = 'now' | 'weak' | 'mix' | 'mistake' | 'pages' | 'special';
export type BankMode = 'exam' | 'practice' | 'review';
export interface BankQuestionBrief {
  id: string;
  q: string;
  knowledge: string;
  unitName: string;
  options?: string[];
  left?: string[];
}
export interface QuestionBankSummary {
  canExpand?: boolean;
  expansionSize?: number;
  expansion?: { status: 'running' | 'done' | 'partial'; requested: number; added: number };
  subject: string;
  papers: { id: string; title: string; total: number }[];
  uploads?: { id: string; title: string; added: number; target: number; status: string; error: string }[];
  unitCount: number;
  active: number;
  minimum?: number;
  refillTarget?: number;
  fillingMinimum?: boolean;
  categories?: { new: number; repeated: number; untried: number; other: number };
  due: number;
  review: { id: string; unitName: string; knowledge: string; question: string; dueAt: number }[];
  topics: { id: string; name: string; unitId: string; unitName: string; active: number }[];
  week: string;
  updatedUnits: number;
  updating: boolean;
  failedUnits: number;
}

export type QuestionType = 'choice' | 'multi' | 'fill' | 'judge' | 'short' | 'match';

/* ---------------- 源资料逐页预览：家长按页标「学到哪儿」 ---------------- */

export type PageStatus = 'todo' | 'now' | 'done';

export const PAGE_STATUS_LABEL: Record<PageStatus, string> = {
  todo: '未学习',
  now: '学习中',
  done: '已学完',
};

export interface PageSummary {
  total: number;
  done: number;
  now: number;
  todo: number;
  /** 识别出的文字太少、出题会跳过的页 */
  low: number;
  /** 已标过的页数（学习中的 + 已学完的），出题范围看这个 */
  marked: number;
}

export interface DocPage {
  pageNo: number;
  status: PageStatus;
  quality: 'ok' | 'low';
  chars: number;
  textPreview: string;
  hasImage: boolean;
}

export interface DocPagesData {
  document: {
    id: string;
    title: string;
    sourceType: string;
    sourceName: string;
    status: Material['status'];
    error: string;
    pageCount: number;
  };
  pages: DocPage[];
  summary: PageSummary;
  imageReady: boolean;
  note: string;
}

export interface PracticeCenterSubject {
  name: string;
  kbId: string;
  unitCount: number;
  source: 'textbook' | 'skeleton' | 'none';
  sourceLabel: string;
  confirmed: boolean;
  current: UnitView | null;
  weakest: UnitView | null;
  mastered: number;
  doneCount: number;
  avgMastery: number;
  units: UnitView[];
  libraries?: { id: string; name: string; documents: { id: string; title: string; units?: { id: string; name: string }[]; pages: number[] }[] }[];
  /** 这科资料库的页进度汇总：marked 为 0 时「按页进度」出不了题 */
  pages: PageSummary;
  unresolvedMistakes: number;
  practiceCount: number;
  lastPracticeAt: string;
  recentPractices: PracticeData[];
}

export interface UnfinishedPractice {
  id: string;
  title: string;
  subject: string;
  total: number;
  requestedTotal: number;
  remaining: number;
}

export interface PracticeCenter {
  unfinishedPractices?: UnfinishedPractice[];
  generationPending?: boolean;
  generationSubject?: string;
  child: { id: string; name: string; grade: string };
  capabilities: Capabilities;
  subjects: PracticeCenterSubject[];
  options: {
    scopes: { value: PracticeScope; label: string }[];
    types: { value: QuestionType; label: string; default: boolean }[];
    counts: { value: number; minutes: string }[];
    /** 预设之外的题量范围：家长也可以手动填 */
    custom?: { min: number; max: number; default: number };
    /** 出题难度：等级越高越难 */
    difficulties?: { value: number; label: string; hint?: string }[];
    difficultyDefault?: number;
  };
  labels: { scope: Record<PracticeScope, string>; unitState: Record<UnitState, string> };
}

/** 模型用途表：一行一个用途，各自填地址 + Key + 模型 */
export type ModelRole = 'tutor' | 'practice' | 'ocr' | 'embed' | 'tts' | 'parent';
export type RoleState = 'ok' | 'err' | 'warn' | 'saved' | 'off';

export interface RoleView {
  role: ModelRole;
  name: string;
  kind: 'chat' | 'vision' | 'embed' | 'tts';
  desc: string;
  why: string;
  degrade: string;
  placeholder: string;
  baseUrl: string;
  model: string;
  voice: string;
  temperature: number;
  maxTokens: number;
  hasApiKey: boolean;
  apiKeyMasked: string;
  configured: boolean;
  state: RoleState;
  stateLabel: string;
  lastTest: { at: string; ms: number; ok: boolean; error: string } | null;
  pendingReindex: number;
  updatedAt: string;
}

export interface Capabilities {
  tutor: boolean;
  practice: boolean;
  visionOcr: boolean;
  embed: boolean;
  tts: boolean;
  parent: boolean;
  askReady: boolean;
  practiceReady: boolean;
  ocrReady: boolean;
  embedReady: boolean;
  ttsReady: boolean;
  fallbackReady: boolean;
  missing: string[];
}

export interface Material {
  id: string;
  kbId: string;
  subject: string;
  title: string;
  sourceType: string;
  sourceName: string;
  charCount: number;
  chunkCount: number;
  status: 'pending' | 'indexing' | 'ready' | 'failed';
  error: string;
  materialType: string;
  allowCitation: boolean;
  mediaKind: '' | 'audio' | 'video';
  note: string;
  unitId: string;
  unitName: string;
  createdAt: string;
}

export interface LibraryData {
  child: {
    id: string;
    name: string;
    grade: string;
    avatar: string;
    color: string;
    hasPin: boolean;
  };
  subjects: SubjectInfo[];
  embed: EmbedStatus;
  materials: Material[];
  capabilities?: Capabilities;
}

export interface TutorSource {
  index: number;
  docId: string;
  docTitle: string;
  kbName: string;
  snippet?: string;
  score?: number;
}

/** 讲题动画：后端只给识别到首批模板的题，前端按 tpl 播放 */
export type AnimTpl = 'make10' | 'break10' | 'mul' | 'pairsum';

export type AnimSpec =
  | { tpl: 'make10'; a: number; b: number }
  | { tpl: 'break10'; total: number; minus: number }
  | { tpl: 'mul'; a: number; b: number }
  | {
      tpl: 'pairsum';
      nodes: { label: string; value: number }[];
      pairs: { topLeft: number; topRight: number; bottom: number };
      total: number;
    };

export const ANIM_LABEL: Record<AnimTpl, string> = {
  make10: '凑十法',
  break10: '破十法',
  mul: '乘法阵列',
  pairsum: '两两和',
};

export interface PhotoClassification {
  detectedSubject: string;
  bankSubject: string;
  hasTranscript: boolean;
}

export interface TutorMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  ocrText?: string;
  sources: TutorSource[];
  imageId?: string;
  anim?: AnimSpec | null;
  createdAt: string;
}

export interface TutorSessionSummary {
  id: string;
  subject: string;
  title: string;
  messageCount: number;
  updatedAt: string;
}

export interface MistakeItem {
  id: string;
  subject: string;
  knowledge: string;
  question: string;
  reason: string;
  source: 'tutor' | 'manual' | 'practice' | 'dictation';
  unitId: string;
  unitName: string;
  wrongCount: number;
  resolved: boolean;
  correctionCorrect?: number;
  correctionTarget?: number;
  createdAt: string;
  updatedAt: string;
}

export interface MistakeGroup {
  knowledge: string;
  count: number;
  unresolved: number;
  weak: boolean;
  items: MistakeItem[];
}

/** 按单元聚合的未订正错题：练习中心「只订正错题」与家长看「哪一课没稳」都用它 */
export interface MistakeUnitGroup {
  unitId: string;
  unitName: string;
  count: number;
  unresolved: number;
  items: MistakeItem[];
}

export interface MistakeBook {
  items: MistakeItem[];
  groups: MistakeGroup[];
  units: MistakeUnitGroup[];
  stats: { total: number; unresolved: number; mastered: number };
}

export interface PracticeQuestion {
  q: string;
  type: QuestionType;
  options: string[];
  answer: string;
  explain: string;
  knowledge: string;
  unitId: string;
  unitName: string;
  userAnswer: string;
  status: '' | 'right' | 'wrong' | 'skipped';
  /** 连线题：左列 + 打乱后的右列，配对在 answer 里（左—右，逗号分隔） */
  left?: string[];
  right?: string[];
  /** 填空题：每个空一组可接受写法；两个空以上用逗号分空提交 */
  blanks?: string[][];
}

export interface PracticeData {
  id: string;
  subject: string;
  knowledge: string;
  title: string;
  total: number;
  requestedTotal?: number;
  bankTopicId?: string;
  answered: number;
  correct: number;
  skipped: number;
  scope: PracticeScope | `bank-${BankMode}`;
  scopeLabel: string;
  /** 出题难度 1~3 与对应的中文标签 */
  difficulty?: number;
  difficultyLabel?: string;
  /** 出题时选了弹窗作答：做题页默认把题卡放进弹窗 */
  popup?: boolean;
  unitId: string;
  units: { id: string; name: string; state: UnitState; mastery: number }[];
  typeSummary: Partial<Record<QuestionType, number>>;
  pending: number;
  finished: boolean;
  createdAt: string;
  finishedAt: string;
  questions: PracticeQuestion[];
  /** 按页进度出题时的说明：跳过了哪些识别不清的页、是否只用了前几页 */
  pagesNote?: string;
}

export interface AnswerResult {
  correct: boolean;
  answer: string;
  explain: string;
  pending?: boolean;
  type?: QuestionType;
  progress: { answered: number; total: number; correct: number; skipped: number; finished: boolean };
}

export interface DictList {
  id: string;
  subject: string;
  title: string;
  words: string[];
  createdAt: string;
}

export interface DictSession {
  id: string;
  listId: string;
  subject: string;
  title: string;
  total: number;
  rightCount: number;
  wrongWords: string[];
  createdAt: string;
}

export interface DictationData {
  lists: DictList[];
  sessions: DictSession[];
}

export interface StarRewardItem {
  key: string;
  icon: string;
  title: string;
  cost: number;
  desc: string;
  affordable: boolean;
}

export type StarRedemptionStatus = 'pending' | 'done' | 'rejected';

export interface StarRedemption {
  id: string;
  rewardKey: string;
  title: string;
  cost: number;
  status: StarRedemptionStatus;
  note: string;
  createdAt: string;
  updatedAt: string;
}

export interface StarData {
  total: number;
  /** 还能花的星星 = 累计获得 − 已提交/已兑现的兑换 */
  available: number;
  spent: number;
  week: number;
  resolvedMistakes: number;
  rewards: StarRewardItem[];
  redemptions: StarRedemption[];
  pendingCount: number;
  maxPending: number;
  activities: { type: string; title: string; count: number; at: string }[];
}

export interface LearningReport {
  availableSubjects: string[];
  selectedSubject: string;
  child: { id: string; name: string; grade: string };
  range: { days: number; since: string };
  kpis: {
    tutorSessions: number;
    tutorQuestions: number;
    mistakesAdded: number;
    mistakesResolved: number;
    mistakesOpen: number;
    practices: number;
    practiceAnswered: number;
    practiceAccuracy: number;
    dictations: number;
    dictationWords: number;
    dictationAccuracy: number;
  };
  anim: {
    count: number;
    lastAt: string;
    templates: { tpl: string; label: string; count: number }[];
  };
  subjects: { subject: string; weight: number; share: number }[];
  knowledge: { name: string; mastery: number; attempts: number }[];
  advice: string[];
  hasData: boolean;
}

export const SUBJECT_OPTIONS = ['语文', '数学', '英语'];
export const MATERIAL_TYPES = ['教材', '教辅', '练习', '答案', '绘本', '音频', '视频', '其他'];

/** 添加与编辑档案共用：学科不在这里改，按「孩子 × 学科」在资料库里增减 */
export interface ChildProfileInput {
  name: string;
  grade?: string;
  avatar?: string;
  color?: string;
}

export const kidsApi = {
  children: () => api.get<{ items: ChildSummary[] }>('/children'),
  createChild: (body: ChildProfileInput) => api.post<{ id: string }>('/children', body),
  updateChild: (id: string, body: Partial<ChildProfileInput>) =>
    api.patch<{ ok: true }>(`/children/${id}`, body),
  deleteChild: (id: string) => api.del<{ ok: true }>(`/children/${id}`),
  setPin: (id: string, pin: string) => api.put<{ ok: true; enabled: boolean }>(`/children/${id}/pin`, { pin }),
  verifyPin: (id: string, pin: string) =>
    api.post<{ ok: boolean; required?: boolean }>(`/children/${id}/verify-pin`, { pin }),
  library: (id: string) => api.get<LibraryData>(`/children/${id}/library`),
  ensureKb: (id: string, subject: string) =>
    api.post<{ id: string; created: boolean }>(`/children/${id}/library/kb`, { subject }),
  reindex: (id: string, subject?: string) =>
    api.post<{ ok: true; count: number; subjects: string[]; embed: EmbedStatus }>(
      `/children/${id}/library/reindex`,
      { subject },
    ),
  sessions: (id: string, photos = false) => api.get<{ items: TutorSessionSummary[] }>(`/children/${id}/sessions${photos ? '?photos=1' : ''}`),
  session: (id: string, sessionId: string) =>
    api.get<{
      session: { id: string; subject: string; title: string; createdAt: string; photoClassification?: PhotoClassification };
      messages: TutorMessage[];
    }>(`/children/${id}/sessions/${sessionId}`),
  addPhotoToBank: (id: string, sessionId: string, body: { subject: string; create?: boolean; text?: string }) =>
    api.post<PhotoClassification>(`/children/${id}/sessions/${sessionId}/photo-bank`, body),
  deleteSession: (id: string, sessionId: string) =>
    api.del<{ ok: true }>(`/children/${id}/sessions/${sessionId}`),
  addPaste: (
    kbId: string,
    body: { title: string; content: string; materialType?: string; allowCitation?: boolean; note?: string; unitId?: string },
  ) => api.post<{ id: string; title: string; status: string }>(`/knowledge-bases/${kbId}/documents`, body),
  uploadMaterial: (kbId: string, form: FormData) =>
    api.post<{ id: string; title: string; status: string }>(`/knowledge-bases/${kbId}/documents`, form),
  updateMaterial: (
    docId: string,
    body: { title?: string; materialType?: string; allowCitation?: boolean; note?: string; unitId?: string },
  ) => api.patch<{ ok: true }>(`/documents/${docId}/meta`, body),
  deleteMaterial: (docId: string) => api.del<{ ok: true }>(`/documents/${docId}`),
  ocr: (form: FormData, photoChildId?: string) =>
    api.post<{
      status: 'ready' | 'empty' | 'failed';
      text: string;
      warning?: string;
      image: { id: string; url: string; text: string; warning?: string };
    }>(photoChildId ? `/children/${photoChildId}/photo-ocr?mode=store` : '/ocr', form),
  materialFileUrl: (docId: string) => `/api/documents/${docId}/file`,
  /* 源资料逐页预览：把「学到哪儿」标在页上，出题范围就按这些页来 */
  docPages: (docId: string) => api.get<DocPagesData>(`/documents/${docId}/pages`),
  setPageStatus: (docId: string, pageNo: number, status: PageStatus) =>
    api.patch<{ page: DocPage | null; summary: PageSummary }>(`/documents/${docId}/pages/${pageNo}`, { status }),
  bulkMarkPages: (docId: string, upTo: number, status: PageStatus) =>
    api.patch<{ changed: number; upTo: number; summary: PageSummary }>(`/documents/${docId}/pages`, { upTo, status }),
  pageImageUrl: (docId: string, pageNo: number) => `/api/documents/${docId}/pages/${pageNo}/image`,
  mistakes: (id: string) => api.get<MistakeBook>(`/children/${id}/mistakes`),
  addMistake: (
    id: string,
    body: {
      subject?: string;
      knowledge?: string;
      question: string;
      reason?: string;
      source?: string;
      unitId?: string;
    },
  ) => api.post<{ id: string; unitId: string }>(`/children/${id}/mistakes`, body),
  resolveMistake: (id: string, mistakeId: string, resolved: boolean) =>
    api.patch<{ id: string; resolved: boolean }>(`/children/${id}/mistakes/${mistakeId}`, { resolved }),
  deleteMistake: (id: string, mistakeId: string) =>
    api.del<{ ok: true }>(`/children/${id}/mistakes/${mistakeId}`),

  /* ---------------- 学科清单：自由命名，改名全库跟随，删除有级联说明 ---------------- */
  subjects: (id: string) =>
    api.get<{ child: { id: string; name: string; grade: string }; items: SubjectItem[]; defaults: string[]; nameMax: number }>(
      `/children/${id}/subjects`,
    ),
  addSubject: (id: string, name: string) =>
    api.post<{ item: SubjectItem; items: SubjectItem[] }>(`/children/${id}/subjects`, { name }),
  renameSubject: (id: string, name: string, to: string) =>
    api.patch<{ item: SubjectItem; items: SubjectItem[] }>(`/children/${id}/subjects/${encodeURIComponent(name)}`, { to }),
  deleteSubject: (id: string, name: string, confirm: string) =>
    api.del<{
      ok: boolean;
      removed: { materials: number; chunks: number; units: number; mistakes: number; practices: number; dictLists: number };
      kept: { tutorSessions: number; stars: number };
      items: SubjectItem[];
    }>(`/children/${id}/subjects/${encodeURIComponent(name)}`, { confirm }),
  reorderSubjects: (id: string, names: string[]) =>
    api.post<{ items: SubjectItem[] }>(`/children/${id}/subjects/reorder`, { names }),

  /* ---------------- 单元进度：识别目录 → 家长确认 → 改名/在学/排序/删除 ---------------- */
  units: (id: string, subject: string) =>
    api.get<UnitOverview & { labels: { scope: Record<PracticeScope, string>; unitState: Record<UnitState, string> } }>(
      `/children/${id}/subjects/${encodeURIComponent(subject)}/units`,
    ),
  addUnit: (id: string, subject: string, name: string) =>
    api.post<{ item: UnitView; overview: UnitOverview }>(`/children/${id}/subjects/${encodeURIComponent(subject)}/units`, { name }),
  useSkeletonUnits: (id: string, subject: string) =>
    api.post<{ count: number; overview: UnitOverview }>(
      `/children/${id}/subjects/${encodeURIComponent(subject)}/units/skeleton`,
      {},
    ),
  scanUnits: (id: string, subject: string, docIds?: string[]) =>
    api.post<ScanUnitsResult>(`/children/${id}/subjects/${encodeURIComponent(subject)}/units/scan`, { docIds }),
  applyUnits: (
    id: string,
    subject: string,
    body: { items: { name: string; order?: number }[]; current?: string; sourceLabel?: string; documentId?: string },
  ) =>
    api.post<{ added: number; kept: number; removed: number; currentUnit: string; overview: UnitOverview }>(
      `/children/${id}/subjects/${encodeURIComponent(subject)}/units/apply`,
      body,
    ),
  reorderUnits: (id: string, subject: string, names: string[]) =>
    api.post<{ items: UnitView[] }>(`/children/${id}/subjects/${encodeURIComponent(subject)}/units/reorder`, { names }),
  patchUnit: (id: string, unitId: string, body: { name?: string; current?: boolean; done?: boolean }) =>
    api.patch<{ item: UnitView | null; overview: UnitOverview; advancedTo?: string }>(
      `/children/${id}/units/${unitId}`,
      body,
    ),
  deleteUnit: (id: string, unitId: string) =>
    api.del<{ ok: boolean; overview: UnitOverview }>(`/children/${id}/units/${unitId}`),

  /* ---------------- 练习中心：按单元进度出多题型 ---------------- */
  questionBank: (id: string, subject: string) =>
    api.get<QuestionBankSummary>(`/children/${id}/question-bank/${encodeURIComponent(subject)}`),
  expandQuestionBank: (id: string, subject: string) =>
    api.post<QuestionBankSummary>(`/children/${id}/question-bank/${encodeURIComponent(subject)}/expand`, {}),
  bankQuestions: (id: string, subject: string, before?: number) =>
    api.get<{ items: BankQuestionBrief[]; nextBefore: number | null }>(
      `/children/${id}/question-bank/${encodeURIComponent(subject)}/questions${before ? `?before=${before}` : ''}`,
    ),
  drawSelectedBankQuestions: (id: string, subject: string, questionIds: string[], popup: boolean) =>
    api.post<PracticeData>(`/children/${id}/question-bank/${encodeURIComponent(subject)}/draw-selected`, { questionIds, popup }),
  drawFromQuestionBank: (id: string, subject: string, body: { mode: BankMode; count: number; topicId?: string; popup?: boolean }) =>
    api.post<PracticeData>(`/children/${id}/question-bank/${encodeURIComponent(subject)}/draw`, body),
  practiceCenter: (id: string) => api.get<PracticeCenter>(`/children/${id}/practice-center`),
  capabilities: () =>
    api.get<{ capabilities: Capabilities; labels: { scope: Record<PracticeScope, string>; unitState: Record<UnitState, string> } }>(
      '/children/capabilities',
    ),
  practices: (id: string, subject?: string) =>
    api.get<{ items: PracticeData[] }>(`/children/${id}/practices${subject ? `?subject=${encodeURIComponent(subject)}` : ''}`),
  practice: (id: string, practiceId: string) =>
    api.get<PracticeData>(`/children/${id}/practices/${practiceId}`),
  generatePractice: (
    id: string,
    body: {
      subject?: string;
      knowledge?: string;
      mistakeIds?: string[];
      count?: number;
      /** 1 基础 / 2 进阶 / 3 挑战 */
      difficulty?: number;
      /** 弹窗作答：数学、英语默认开，其他学科默认关 */
      popup?: boolean;
      scope?: PracticeScope | `bank-${BankMode}`;
      bankTopicId?: string;
      types?: QuestionType[];
      unitIds?: string[];
      sources?: { documentId: string; page?: number; unitId?: string }[];
    },
  ) => api.post<PracticeData>(`/children/${id}/practices/generate`, body),
  answerPractice: (id: string, practiceId: string, index: number, answer: string) =>
    api.post<AnswerResult>(`/children/${id}/practices/${practiceId}/answer`, { index, answer }),
  skipPractice: (id: string, practiceId: string, index: number) =>
    api.post<AnswerResult>(`/children/${id}/practices/${practiceId}/skip`, { index }),
  gradeShortAnswer: (id: string, practiceId: string, index: number, correct: boolean) =>
    api.post<AnswerResult>(`/children/${id}/practices/${practiceId}/grade`, { index, correct }),
  finishPractice: (id: string, practiceId: string) =>
    api.post<PracticeData>(`/children/${id}/practices/${practiceId}/finish`, {}),
  deletePractice: (id: string, practiceId: string) => api.del<{ ok: true }>(`/children/${id}/practices/${practiceId}`),

  /* ---------------- 拍照认题与朗读：按用途表走，缺配有降级 ---------------- */
  photoOcr: (id: string, form: FormData) =>
    api.post<{
      status: 'ready' | 'empty';
      text: string;
      engine: 'vision' | 'tesseract';
      warning?: string;
      image: { id: string; url: string; text: string; engine: string };
    }>(`/children/${id}/photo-ocr`, form),
  /** 服务端合成 mp3：没配「课文朗读」这一行时后端返 400，调用方退回浏览器语音 */
  speak: async (id: string, text: string, speed = 1): Promise<string> => {
    const res = await fetch(`/api/children/${id}/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, speed }),
    });
    if (!res.ok) {
      let message = `朗读失败（HTTP ${res.status}）`;
      try {
        const json = (await res.json()) as { error?: string };
        if (json?.error) message = json.error;
      } catch {
        // ignore
      }
      throw new Error(message);
    }
    return URL.createObjectURL(await res.blob());
  },

  /* ---------------- 模型用途表（家长设置） ---------------- */
  roles: () => api.get<{ items: RoleView[]; capabilities: Capabilities }>('/settings/roles'),
  updateRole: (role: ModelRole, body: { baseUrl?: string; apiKey?: string; model?: string; voice?: string; temperature?: number; maxTokens?: number }) =>
    api.put<{ item: RoleView; capabilities: Capabilities }>(`/settings/roles/${role}`, body),
  testRole: (role: ModelRole) =>
    api.post<{ ok: boolean; message: string; ms: number; item: RoleView }>(`/settings/roles/${role}/test`, {}),
  roleModels: (role: ModelRole) => api.get<{ models: string[] }>(`/settings/roles/${role}/models`),
  copyRole: (from: ModelRole, to: ModelRole) =>
    api.post<{ item: RoleView; capabilities: Capabilities }>('/settings/roles/copy', { from, to }),
  dictation: (id: string) => api.get<DictationData>(`/children/${id}/dictation`),
  createDictList: (id: string, body: { subject?: string; title: string; words: string }) =>
    api.post<{ id: string }>(`/children/${id}/dictation/lists`, body),
  deleteDictList: (id: string, listId: string) =>
    api.del<{ ok: true }>(`/children/${id}/dictation/lists/${listId}`),
  saveDictation: (
    id: string,
    body: { listId?: string; title: string; subject?: string; total: number; rightCount: number; wrongWords: string[] },
  ) => api.post<{ id: string }>(`/children/${id}/dictation/sessions`, body),
  stars: (id: string) => api.get<StarData>(`/children/${id}/stars`),
  redeemReward: (id: string, rewardKey: string, note = '') =>
    api.post<StarData>(`/children/${id}/stars/redeem`, { rewardKey, note }),
  settleRedemption: (id: string, redemptionId: string, action: 'done' | 'reject') =>
    api.post<StarData>(`/children/${id}/stars/redemptions/${redemptionId}/settle`, { action }),
  report: (id: string, days = 7, subject = '') => api.get<LearningReport>(`/children/${id}/report?${new URLSearchParams({ days: String(days), subject })}`),
  animView: (id: string, body: { sessionId?: string; messageId?: string; tpl: AnimTpl }) =>
    api.post<{ ok: true }>(`/children/${id}/anim-views`, body),
};

export type AskEvent =
  | {
      type: 'meta';
      photoBankQueued?: boolean;
      sessionId: string;
      userMessageId: string;
      assistantId: string;
      subject: string;
      title: string;
      anim?: AnimSpec | null;
    }
  | ({ type: 'photo_classification' } & PhotoClassification)
  | { type: 'sources'; sources: TutorSource[] }
  | { type: 'notice'; message: string }
  | { type: 'delta'; content: string }
  | {
      type: 'done';
      sessionId: string;
      assistantId: string;
      aborted: boolean;
      usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
    }
  | { type: 'error'; message: string };

export async function* askTutor(
  childId: string,
  body: { sessionId?: string; subject?: string; question: string; ocrText?: string; imageId?: string; photoBank?: boolean },
  signal?: AbortSignal,
): AsyncGenerator<AskEvent> {
  const res = await fetch(`/api/children/${childId}/ask`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) {
    let message = `请求失败（HTTP ${res.status}）`;
    try {
      const json = (await res.json()) as { error?: string };
      if (json?.error) message = json.error;
    } catch {
      // ignore
    }
    if (res.status === 401) window.dispatchEvent(new Event('aihub:unauthorized'));
    throw new Error(message);
  }
  if (!res.body) throw new Error('服务没有返回内容');
  for await (const data of readSse(res.body)) {
    try {
      yield JSON.parse(data) as AskEvent;
    } catch {
      // ignore malformed frame
    }
  }
}

export const CHILD_COLORS = ['#FFC94A', '#4FC3A1', '#6FA8FF', '#FF8FA8', '#9D8CFF'];

/** 档案可选年级；后端 grade 是自由文本，历史值靠 ChildForm 额外选项兜住 */
export const GRADE_OPTIONS = ['学前', '一年级', '二年级', '三年级', '四年级', '五年级', '六年级'];

/** 深色底用深字，其余用白字，保证头像里的字看得清 */
export function avatarInk(color: string): string {
  return color === '#FFC94A' ? '#5A4100' : '#fff';
}

export function childInitial(name: string, avatar?: string): string {
  if (avatar) return avatar.slice(0, 2);
  return name.trim().slice(0, 1) || '宝';
}

export function greeting(): string {
  const hour = new Date().getHours();
  if (hour < 11) return '早上好';
  if (hour < 14) return '中午好';
  if (hour < 18) return '下午好';
  return '晚上好';
}
