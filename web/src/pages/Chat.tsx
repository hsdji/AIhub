import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  api,
  streamChat,
  uploadChatImage,
  type ChatImageRef,
  type ChatMessage,
  type Conversation,
  type ConversationGroup,
  type KnowledgeBase,
  type PromptItem,
  type ProviderOption,
  type RetrievalMode,
  type SourceRef,
  type ExecMeta,
  type FileMeta,
  type SkillSummary,
  type ToolCallMeta,
} from '../api';
import { Icon } from '../components/Icon';
import Markdown from '../components/Markdown';
import QuickStart from '../components/QuickStart';
import { kidsApi, type ChildSummary } from '../kids/api';
import { splitPracticeMarker } from '../kids/chatPractice';
import {
  useChatPractice,
  ChatPracticeCardView,
  ChatPracticeDock,
  ChatPracticePanel,
} from '../kids/ChatPracticePanel';
import { useDraft } from '../useDraft';
import { readPreference } from '../components/Preferences';
import { cx, downloadBlob, formatTime } from '../utils';

const SUGGESTIONS = [
  '帮我总结知识库里的核心内容',
  '根据资料写一份项目周报',
  '把这段内容提炼成要点清单',
];

const UNGROUPED_KEY = '__ungrouped__';
const SKILL_GROUP_KEY = '__skills__';

const EXEC_STATUS: Record<ExecMeta['status'], string> = {
  pending: '待执行',
  running: '执行中',
  done: '已完成',
  failed: '执行失败',
  cancelled: '已取消',
};

/** 回复生成状态：刷新后仍能从落库的 meta.status 看出到底发生了什么 */
const RUN_STATUS_LABEL: Record<string, string> = {
  running: '生成中',
  stopped: '已停止',
  failed: '生成失败',
  interrupted: '已中断',
};

/** 服务端仍在生成这条回复：刷新/切走后需要继续轮询它的进度 */
function isGenerating(m: ChatMessage) {
  return m.role === 'assistant' && m.meta?.status === 'running' && m.meta?.type !== 'exec';
}

/** 仍在生成的回复按「等待中」渲染（打字动画 + 光标），和刷新前看到的状态一致 */
function withGeneratingState(list: ChatMessage[]): ChatMessage[] {
  return list.some(isGenerating)
    ? list.map((m) => (isGenerating(m) ? { ...m, pending: true } : m))
    : list;
}
const COLLAPSED_STORAGE_KEY = 'chat-groups-collapsed';

type MenuState = { id: string; x: number; y: number } | null;

type GroupEditorState =
  | { mode: 'create'; moveConvId?: string }
  | { mode: 'rename'; group: ConversationGroup };

export default function Chat() {
  const { conversationId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();

  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [kbList, setKbList] = useState<KnowledgeBase[]>([]);
  const [loadedConversation,setLoadedConversation]=useState<string|null>(null);
  const autoSent=useRef(new Set<string>());
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useDraft(conversationId || 'new');
  const [selectedKbs, setSelectedKbs] = useState<string[]>([]);
  const [useKnowledge, setUseKnowledge] = useState(true);
  const [streaming, setStreaming] = useState(false);
  const [polling, setPolling] = useState(false);
  const [error, setError] = useState('');
  const [notices, setNotices] = useState<string[]>([]);
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [showJump, setShowJump] = useState(false);
  const atBottomRef = useRef(true);
  const [compareOpen, setCompareOpen] = useState(false);
  const [compareModels, setCompareModels] = useState<string[]>([]);
  const [webSearch, setWebSearch] = useState(false);
  /** 深度思考开关：推理模型先思考再答（慢）；默认关闭直接出答案 */
  const [thinkMode, setThinkMode] = useState(false);
  const [recording, setRecording] = useState(false);
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const recRef = useRef<{ stop: () => void } | null>(null);
  const [kbMenu, setKbMenu] = useState(false);
  const [convMenu, setConvMenu] = useState(false);
  const [keyword, setKeyword] = useState('');
  const [title, setTitle] = useState('新对话');
  const [providerOptions, setProviderOptions] = useState<ProviderOption[]>([]);
  const [defaultModel, setDefaultModel] = useState('');
  const [activeModel, setActiveModel] = useState('');
  const [pendingModel, setPendingModel] = useState('');
  const [modelDraft, setModelDraft] = useState('');
  const [retrievalMode, setRetrievalMode] = useState<RetrievalMode>('auto');
  const [skillIds, setSkillIds] = useState<string[]>([]);
  const [allSkills, setAllSkills] = useState<SkillSummary[]>([]);
  const [execBusy, setExecBusy] = useState<string | null>(null);
  const attachmentFiles = useRef(new Map<string,File>());
  const [imageDrafts, setImageDrafts] = useState<ChatImageRef[]>([]);
  const imageUploading = imageDrafts.some(item=>item.status==='uploading');
  const [thinking, setThinking] = useState(false);
  const [prompts, setPrompts] = useState<PromptItem[]>([]);
  const [tplMenu, setTplMenu] = useState(false);
  const [groups, setGroups] = useState<ConversationGroup[]>([]);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => {
    try {
      const saved = JSON.parse(
        localStorage.getItem(COLLAPSED_STORAGE_KEY) || '[]',
      ) as unknown;
      if (Array.isArray(saved)) {
        return Object.fromEntries(saved.map((key) => [String(key), true]));
      }
    } catch {
      // ignore malformed local state
    }
    return {};
  });
  const [groupMenu, setGroupMenu] = useState<MenuState>(null);
  const [moveMenu, setMoveMenu] = useState<MenuState>(null);
  const [groupEditor, setGroupEditor] = useState<GroupEditorState | null>(null);
  /** 对话 v2：普通对话 / 孩子专属对话分开列；孩子专属会读取孩子资料并自动压缩上下文 */
  const [scope, setScope] = useState<'normal' | 'child'>('normal');
  const [children, setChildren] = useState<ChildSummary[]>([]);
  const [activeChildId, setActiveChildId] = useState('');
  const [convChild, setConvChild] = useState<Conversation['child']>(null);
  const [summary, setSummary] = useState('');
  const [summaryUpto, setSummaryUpto] = useState(0);
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [compressing, setCompressing] = useState(false);
  const activeChild = children.find((c) => c.id === activeChildId);
  /** 聊天内联练习：只挂在孩子专属对话上，状态随本页切换会话时重置 */
  const practiceChildId = convChild?.id || (scope === 'child' ? activeChildId : '');
  const chatPractice = useChatPractice(practiceChildId);

  const viewEpoch = useRef(0);
  const abortRef = useRef<Set<AbortController>>(new Set());
  /** 本地在跑的事件流条数：>0 时暂停轮询，由事件流负责更新消息 */
  const localRunsRef = useRef(0);

  const abortAll = () => {
    abortRef.current.forEach((c) => c.abort());
    abortRef.current = new Set();
  };
  const activeConvRef = useRef<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const currentModel = (conversationId ? activeModel : pendingModel) || defaultModel;
  const pushNotice = (message: string) =>
    setNotices((prev) => [...prev.slice(-4), message]);
  const modelChoices = Array.from(
    new Set([currentModel, ...providerOptions.map((p) => p.chatModel)].filter(Boolean)),
  );
  /** 模型 → 所属模型服务；选项来自「已启用」的服务列表 */
  const providerOf = (model: string) => {
    const key = model.trim().toLowerCase();
    const hit =
      providerOptions.find((p) => p.chatModel.toLowerCase() === key) ??
      providerOptions.find((p) => p.isDefault);
    return hit?.name ?? '';
  };
  const modelLabel = (model: string) => {
    const provider = providerOf(model);
    return provider ? `${provider} · ${model}` : model;
  };

  const loadConversations = (kw = keyword, childOverride?: string) => {
    const child = childOverride !== undefined ? childOverride : scope === 'child' ? activeChildId : '';
    const params = new URLSearchParams();
    if (kw) params.set('keyword', kw);
    if (child) params.set('childId', child);
    const qs = params.toString() ? `?${params.toString()}` : '';
    return api
      .get<{ items: Conversation[] }>(`/conversations${qs}`)
      .then((data) => setConversations(data.items))
      .catch(() => undefined);
  };

  const loadGroups = () =>
    api
      .get<{ items: ConversationGroup[] }>('/chat/groups')
      .then((data) => setGroups(data.items))
      .catch(() => undefined);

  // 孩子档案：给「孩子专属」tab 提供选择；家长首页带着 ?child=id 进来时直接落到那个孩子
  useEffect(() => {
    kidsApi
      .children()
      .then((data) => {
        setChildren(data.items);
        setActiveChildId((prev) => prev || data.items[0]?.id || '');
      })
      .catch(() => undefined);
  }, []);
  useEffect(() => {
    const requested = new URLSearchParams(location.search).get('child');
    if (!requested) return;
    setScope('child');
    setActiveChildId(requested);
  }, [location.search]);

  // 技能中心「在对话中试用」带过来的示例，填进输入框后清掉路由 state
  useEffect(() => {
    const draft = (location.state as { draft?: string } | null)?.draft;
    if (!draft) return;
    setInput(draft);
    const preset=location.state as {analysis?:boolean;kbIds?:string[];skillIds?:string[]};
    if(preset.analysis){setThinkMode(true);setSelectedKbs(preset.kbIds??[]);setSkillIds(preset.skillIds??[]);}
    navigate(`${location.pathname}${location.search}`, { replace: true });
  }, [location, navigate]);

  useEffect(() => {
    api
      .get<{ items: KnowledgeBase[] }>('/knowledge-bases')
      .then((data) => setKbList(data.items))
      .catch(() => undefined);
    api
      .get<{
        prompts: PromptItem[];
        llm?: { chatModel: string };
      }>('/settings')
      .then((data) => {
        setPrompts(data.prompts);
        if (data.llm?.chatModel) setDefaultModel(data.llm.chatModel);
      })
      .catch(() => undefined);
    api
      .get<{ items: ProviderOption[] }>('/settings/provider-options')
      .then((data) => {
        setProviderOptions(data.items);
        const def = data.items.find((p) => p.isDefault) ?? data.items[0];
        if (def) setDefaultModel((prev) => prev || def.chatModel);
      })
      .catch(() => setProviderOptions([]));
    void loadGroups();
    api
      .get<{ user: { isAdmin?: boolean } }>('/auth/me')
      .then(async (data) => {
        if (!data.user?.isAdmin) return;
        try {
          const list = await api.get<{ items: SkillSummary[] }>('/skills');
          setAllSkills(list.items.filter((skill) => skill.enabled));
        } catch {
          setAllSkills([]);
        }
      })
      .catch(() => undefined);
    return () => abortAll();
  }, []);

  const toggleSkillId = async (id: string) => {
    if (streaming) return;
    const next = skillIds.includes(id)
      ? skillIds.filter((item) => item !== id)
      : [...skillIds, id];
    const previous = skillIds;
    setSkillIds(next);
    if (!conversationId) return;
    try {
      await api.patch(`/conversations/${conversationId}`, { skillIds: next });
      loadConversations();
    } catch {
      setSkillIds(previous);
      setError('技能选择保存失败，请重试');
    }
  };

  useEffect(() => {
    const keys = Object.keys(collapsed).filter((key) => collapsed[key]);
    try { localStorage.setItem(COLLAPSED_STORAGE_KEY, JSON.stringify(keys)); } catch { /* storage unavailable */ }
  }, [collapsed]);

  useEffect(() => {
    const timer = setTimeout(() => loadConversations(keyword), 250);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keyword, scope, activeChildId]);

  useEffect(() => {
    if (!conversationId) {
      if (activeConvRef.current) { ++viewEpoch.current; abortAll(); setStreaming(false); setThinking(false); }
      if (!streaming || activeConvRef.current) {
        setMessages([]);
        setTitle('新对话');
        setActiveModel('');
        setPendingModel('');
        setRetrievalMode('auto');
        setSkillIds([]);
        setPolling(false);
        setConvChild(null);
        setSummary('');
        setSummaryUpto(0);
        setSummaryOpen(false);
        activeConvRef.current = null;
      }
      return;
    }
    if (activeConvRef.current === conversationId) return;
    const epoch = ++viewEpoch.current;
    abortAll();
    setStreaming(false); setThinking(false); setMessages([]); setError('');
    setPolling(false);
    api
      .get<{ conversation: Conversation; messages: ChatMessage[] }>(
        `/conversations/${conversationId}`,
      )
      .then((data) => {
        if (epoch !== viewEpoch.current) return;
        activeConvRef.current = data.conversation.id;
        setLoadedConversation(data.conversation.id);
        setTitle(data.conversation.title);
        setSelectedKbs(data.conversation.kb_ids);
        setActiveModel(data.conversation.model || '');
        setRetrievalMode(data.conversation.retrievalMode ?? 'auto');
        setSkillIds(data.conversation.skillIds ?? []);
        setConvChild(data.conversation.child ?? null);
        setSummary(data.conversation.summary ?? '');
        setSummaryUpto(data.conversation.summaryUpto ?? 0);
        setSummaryOpen(false);
        // 打开的是孩子专属对话：侧栏自动切到对应孩子的列表
        if (data.conversation.child?.id) {
          setScope('child');
          setActiveChildId(data.conversation.child.id);
        }
        // 刷新前发出的请求服务端还在生成：接着把它的进度显示出来，而不是让它凭空消失
        const generating = data.messages.some(isGenerating);
        setMessages(withGeneratingState(data.messages));
        setPolling(generating);
      })
      .catch((err) => { if (epoch === viewEpoch.current) setError(err instanceof Error ? err.message : '会话加载失败，请刷新重试'); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId]);

  // 切换会话 / 孩子时，聊天里的练习状态跟着清空，不把上一段练习带过来
  useEffect(() => {
    chatPractice.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId, practiceChildId]);

  /**
   * 服务端仍在生成时轮询会话：断线/刷新只失去事件流，生成结果照常落库。
   * 本地有流在跑时跳过本轮，避免两份数据互相覆盖。
   */
  useEffect(() => {
    if (!conversationId || !polling) return;
    let disposed = false;
    const timer = setInterval(async () => {
      if (disposed || localRunsRef.current > 0) return;
      try {
        const data = await api.get<{ conversation: Conversation; messages: ChatMessage[] }>(
          `/conversations/${conversationId}`,
        );
        if (disposed) return;
        const generating = data.messages.some(isGenerating);
        setMessages((prev) => {
          const remote = withGeneratingState(data.messages);
          // 本地刚追加、服务端还没回应的消息不能被轮询结果抹掉
          if (localRunsRef.current === 0) return remote;
          const ids = new Set(remote.map((m) => m.id));
          return [...remote, ...prev.filter((m) => !ids.has(m.id))];
        });
        if (!generating) {
          setPolling(false);
          loadConversations();
        }
      } catch {
        if (!disposed) setPolling(false);
      }
    }, 1500);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId, polling]);

  useEffect(() => {
    const el = scrollRef.current;
    // 用户上翻阅读时不拽回底部；只有本来就在底部才跟随新内容
    if (el && atBottomRef.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const onChatScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    if(!atBottomRef.current){setShowJump(true);return;}
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    atBottomRef.current = atBottom;
    setShowJump(!atBottom);
  };

  const jumpToBottom = () => {
    const el = scrollRef.current;
    if (!el) return;
    atBottomRef.current = true;
    setShowJump(false);
    el.scrollTop = el.scrollHeight;
  };

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [input]);

  useEffect(() => {
    setModelDraft(currentModel);
  }, [currentModel]);

  const toggleKb = (id: string) => {
    setSelectedKbs((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const selectModel = async (next: string) => {
    const value = next.trim();
    if (!value || value === currentModel) return;
    if (conversationId) {
      const previous = activeModel;
      setActiveModel(value);
      setConversations((prev) =>
        prev.map((c) => (c.id === conversationId ? { ...c, model: value } : c)),
      );
      try {
        await api.patch(`/conversations/${conversationId}`, { model: value });
      } catch (err) {
        setActiveModel(previous);
        void loadConversations();
        setError(err instanceof Error ? err.message : '切换模型失败');
      }
    } else {
      setPendingModel(value);
    }
  };

  const selectRetrievalMode = async (next: RetrievalMode) => {
    const previous = retrievalMode;
    setRetrievalMode(next);
    if (!conversationId) return;
    try {
      await api.patch(`/conversations/${conversationId}`, { retrievalMode: next });
    } catch (err) {
      setRetrievalMode(previous);
      setError(err instanceof Error ? err.message : '切换检索方式失败');
    }
  };

  const commitModelDraft = () => {
    const value = modelDraft.trim();
    if (!value || value === currentModel) return;
    void selectModel(value);
  };

  const startStream = async (opts: {
    message?: string;
    regenerate?: boolean;
    editMessageId?: string;
    assistantId: string;
    execFollowUp?: string;
    imageIds?: string[];
    thinkingOverride?:boolean;
    attachments?: {name:string;text:string}[];
    /** 对比模式：指定本路使用的模型 */
    modelOverride?: string;
    /** 本轮开启联网搜索 */
    webSearch?: boolean;
    /** 对比模式：第 2..N 路不重复落库用户消息 */
    skipUserMessage?: boolean;
    /** 对比模式：会话已在外部创建/指定 */
    conversationId?: string;
    /** 对比模式：并行多路，streaming 状态由调用方管理 */
    quiet?: boolean;
  }) => {
    const epoch = viewEpoch.current;
    const controller = new AbortController();
    abortRef.current.add(controller);
    localRunsRef.current += 1;
    setError('');
    setNotices([]);
    setKbMenu(false);
    setTplMenu(false);
    if (!opts.quiet) setStreaming(true);

    const assistantId = opts.assistantId;
    const modelAtSend = opts.modelOverride ?? currentModel;
    let convId = opts.conversationId ?? conversationId;
    let finalId = assistantId;
    /** 事件流里收到的告警，收尾时写进 meta，保证刷新前后看到的是同一份信息 */
    const streamNotices: string[] = [];
    let sawMeta = false;
    let sawDone = false;

    try {
      await streamChat(
        {
          conversationId: convId,
          message: opts.message,
          kbIds: selectedKbs,
          useKnowledge,
          model: modelAtSend || undefined,
          // 孩子专属 tab 里第一次发消息：让服务端按孩子建会话并自动命名「豪豪的对话N」
          childId: convId ? undefined : scope === 'child' && activeChildId ? activeChildId : undefined,
          retrievalMode,
          regenerate: opts.regenerate,
          editMessageId: opts.editMessageId,
          skipUserMessage: opts.skipUserMessage,
          webSearch: opts.webSearch,
          thinking: opts.thinkingOverride ?? thinkMode,
          skillIds,
          imageIds: opts.imageIds,
          attachments: opts.attachments,
          execFollowUp: opts.execFollowUp,
        },
        (evt) => {
          if (epoch !== viewEpoch.current) return;
          switch (evt.type) {
            case 'meta': {
              convId = evt.conversationId;
              activeConvRef.current = evt.conversationId;
              setTitle(evt.title);
              sawMeta = true;
              // 新建的孩子专属对话：meta 后加载 effect 会因 activeConvRef 提前返回，
              // 这里直接补上孩子信息，头部标签与副标题才不会丢
              if (!conversationId && scope === 'child' && activeChildId) {
                const kid = children.find((item) => item.id === activeChildId);
                if (kid) setConvChild({ id: kid.id, name: kid.name, grade: kid.grade, avatar: kid.avatar, color: kid.color });
              }
              // 服务端在推流前就把这条回复落库了：换用它的 id，
              // 这样刷新前后是同一条消息，停止/删除/轮询都能对上
              if (evt.assistantId) {
                const localId = finalId;
                finalId = evt.assistantId;
                setMessages((prev) =>
                  prev.map((m) =>
                    m.id === localId
                      ? {
                          ...m,
                          id: finalId,
                          meta: { ...m.meta, status: 'running' } as ChatMessage['meta'],
                        }
                      : m,
                  ),
                );
              }
              // 对比模式各路模型不同，不改写头部模型选择
              if (modelAtSend && !opts.modelOverride) {
                setActiveModel(modelAtSend);
                setPendingModel(modelAtSend);
              }
              if (!conversationId) navigate(`/chat/${evt.conversationId}`, { replace: true });
              loadConversations();
              break;
            }
            case 'sources': {
              const sources: SourceRef[] = evt.sources;
              setMessages((prev) =>
                prev.map((m) => (m.id === finalId ? { ...m, sources } : m)),
              );
              break;
            }
            case 'notice':
              streamNotices.push(evt.message);
              setNotices((prev) => [...prev.slice(-4), evt.message]);
              break;
            case 'web_sources':
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === finalId
                    ? {
                        ...m,
                        meta: {
                          ...(m.meta ?? {}),
                          webSources: evt.sources,
                        } as ChatMessage['meta'],
                      }
                    : m,
                ),
              );
              break;
            case 'reasoning':
              setMessages(prev=>prev.map(m=>m.id===finalId?{...m,meta:{...m.meta,reasoning:(m.meta?.reasoning??'')+(evt.content??'')}}:m));
              setThinking(true);
              break;
            case 'delta':
              setThinking(false);
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === finalId ? { ...m, content: m.content + evt.content } : m,
                ),
              );
              break;
            case 'tool':
              setMessages((prev) =>
                prev.map((m) => {
                  if (m.id !== finalId) return m;
                  const list = m.tools ? [...m.tools] : [];
                  const at = list.findIndex((item) => item.id === evt.id);
                  const prevCall = at >= 0 ? list[at] : undefined;
                  const next: ToolCallMeta = {
                    id: evt.id,
                    toolName: evt.toolName,
                    skillName: evt.skillName,
                    args: evt.args,
                    output: evt.output ?? prevCall?.output ?? '',
                    preview: evt.preview ?? prevCall?.preview ?? '',
                    durationMs: evt.durationMs ?? prevCall?.durationMs ?? 0,
                    error: evt.error ?? prevCall?.error,
                  };
                  if (at >= 0) list[at] = next;
                  else list.push(next);
                  return { ...m, tools: list };
                }),
              );
              break;
            case 'replace':
              setMessages((prev) =>
                prev.map((m) => (m.id === finalId ? { ...m, content: evt.content } : m)),
              );
              break;
            case 'exec': {
              const localId = finalId;
              finalId = evt.messageId;
              const meta: ExecMeta = {
                type: 'exec',
                status: evt.status,
                skillId: evt.skillId,
                skillName: evt.skillName,
                command: evt.command,
                understanding: evt.understanding,
                explanation: evt.explanation,
                stdout: evt.stdout,
                stderr: evt.stderr,
                exitCode: evt.exitCode,
                durationMs: evt.durationMs,
              };
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === localId || m.id === finalId ? { ...m, id: finalId, content: '', meta } : m,
                ),
              );
              break;
            }
            case 'file': {
              const localId = finalId;
              finalId = evt.messageId;
              const meta: FileMeta = {
                type: 'file',
                status: evt.status,
                skillId: evt.skillId,
                skillName: evt.skillName,
                fileId: evt.fileId,
                fileName: evt.fileName,
                size: evt.size,
              };
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === localId || m.id === finalId ? { ...m, id: finalId, meta } : m,
                ),
              );
              break;
            }
            case 'error':
              streamNotices.push(evt.message);
              setError(evt.message);
              // 没有正文时把错误写进气泡，避免只留一个空白回复框
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === finalId && !m.content ? { ...m, content: `⚠️ ${evt.message}` } : m,
                ),
              );
              break;
            case 'done': {
              sawDone = true;
              const localId = finalId;
              if (evt.messageId) finalId = evt.messageId;
              const notices = streamNotices.slice(-8);
              const doneStatus = evt.status ?? 'done';
              setMessages((prev) =>
                prev.map((m) => {
                  if (m.id !== localId) return m;
                  const meta = m.meta ?? {};
                  return {
                    ...m,
                    id: finalId,
                    pending: false,
                    // 待执行命令卡片的状态由执行结果维护，不能用 done 覆盖
                    meta: meta.type === 'exec'
                      ? meta
                      : ({
                          ...meta,
                          status: doneStatus,
                          ...(notices.length ? { notices } : {}),
                        } as ChatMessage['meta']),
                  };
                }),
              );
              break;
            }
          }
        },
        controller.signal,
      );
    } catch (err) {
      if (epoch === viewEpoch.current && !controller.signal.aborted) {
        setError(err instanceof Error ? err.message : '发送失败，请重试');
      }
    } finally {
      localRunsRef.current = Math.max(0, localRunsRef.current - 1);
      abortRef.current.delete(controller);
      if (epoch !== viewEpoch.current) return;
      if (!opts.quiet) setStreaming(false);
      setThinking(false);
      abortRef.current.delete(controller);
      if (sawMeta && !sawDone) {
        // 事件流断了不等于任务取消：服务端仍在生成，回到轮询接着看
        setPolling(true);
      } else {
        const tailId = finalId;
        setMessages((prev) =>
          prev.map((m) => {
            if (m.id !== tailId && m.id !== assistantId) return m;
            if (m.meta?.type === 'exec') return { ...m, pending: false };
            // 请求结束仍然没有正文时给出可见提示，避免用户以为「没有反应」
            if (!controller.signal.aborted && !m.content) {
              return {
                ...m,
                content: '⚠️ 没有收到模型回复：可能是模型思考超时或输出长度不足，请重试。',
                pending: false,
                meta: { ...(m.meta ?? {}), status: 'failed' } as ChatMessage['meta'],
              };
            }
            return { ...m, pending: false };
          }),
        );
      }
      loadConversations();
      // 孩子专属对话回答完成后服务端会自动压缩上下文：稍等一拍把新摘要取回来
      if (sawDone && convId) {
        window.setTimeout(() => {
          if (epoch !== viewEpoch.current) return;
          api
            .get<{ conversation: Conversation }>(`/conversations/${convId}`)
            .then((data) => {
              if (data.conversation?.id !== convId) return;
              setConvChild(data.conversation.child ?? null);
              if (data.conversation.summary) {
                setSummary(data.conversation.summary);
                setSummaryUpto(data.conversation.summaryUpto ?? 0);
              }
            })
            .catch(() => undefined);
        }, 1500);
      }
    }
  };

  const runExec = async (m: ChatMessage) => {
    const meta = m.meta;
    if (!meta || meta.type !== 'exec' || meta.status !== 'pending' || execBusy) return;
    setExecBusy(m.id);
    setMessages((prev) =>
      prev.map((item) =>
        item.id === m.id ? { ...item, meta: { ...meta, status: 'running' } } : item,
      ),
    );
    try {
      const data = await api.post<{ meta: ExecMeta }>(`/skills/${meta.skillId}/exec`, {
        command: meta.command,
        messageId: m.id,
        conversationId,
      });
      const result = data.meta;
      setMessages((prev) =>
        prev.map((item) => (item.id === m.id ? { ...item, meta: result } : item)),
      );
      const assistantId = `local-a-${Date.now()}`;
      setMessages((prev) => [
        ...prev,
        {
          id: assistantId,
          role: 'assistant',
          content: '',
          sources: [],
          created_at: new Date().toISOString(),
          pending: true,
        },
      ]);
      await startStream({ execFollowUp: m.id, assistantId });
    } catch (err) {
      setExecBusy(null);
      setMessages((prev) =>
        prev.map((item) =>
          item.id === m.id
            ? {
                ...item,
                meta: {
                  ...meta,
                  status: 'failed',
                  error: err instanceof Error ? err.message : '执行失败',
                },
              }
            : item,
        ),
      );
      return;
    }
    setExecBusy(null);
  };

  const cancelExec = async (m: ChatMessage) => {
    if (!m.meta || m.meta.type !== 'exec' || m.meta.status !== 'pending') return;
    if (!window.confirm('取消这条待执行的命令？')) return;
    await api.post(`/messages/${m.id}/exec-cancel`, {}).catch(() => undefined);
    setMessages((prev) =>
      prev.map((item) =>
        item.id === m.id && item.meta && item.meta.type === 'exec'
          ? { ...item, meta: { ...item.meta, status: 'cancelled' } }
          : item,
      ),
    );
  };

  const downloadFile = async (meta: FileMeta) => {
    if(navigator.userAgent.includes("AIHubNative")){window.location.assign(`/api/exports/${meta.fileId}?name=${encodeURIComponent(meta.fileName)}`);return;}
    try {
      const res = await fetch(
        `/api/exports/${meta.fileId}?name=${encodeURIComponent(meta.fileName)}`,
        { credentials: 'same-origin' },
      );
      if (!res.ok) throw new Error('download failed');
      downloadBlob(await res.blob(), meta.fileName);
    } catch {
      setError('PDF 下载失败，请刷新页面后重试');
    }
  };

  const pickImages = async (files: FileList | null) => {
    if (!files?.length || streaming || imageUploading) return;
    const room=4-imageDrafts.length;
    if(room<=0){setError('一条消息最多4个附件');return;}
    setError('');
    for(const file of Array.from(files).slice(0,room)){
      const id=crypto.randomUUID(),isFile=!file.type.startsWith('image/');
      attachmentFiles.current.set(id,file);
      const preview=isFile?'':URL.createObjectURL(file);
      setImageDrafts(prev=>[...prev,{id,name:file.name,url:preview,text:'',isFile,status:'uploading'}]);
      try{
        if(file.size>12*1024*1024)throw new Error('单个附件最大12MB');
        let result:ChatImageRef;
        if(isFile){const form=new FormData();form.append('file',file);const r=await api.post<{text:string}>('/chat/attachments',form);result={id,name:file.name,url:'',text:r.text,isFile:true};}
        else result=await uploadChatImage(file);
        setImageDrafts(prev=>prev.map(item=>item.id===id?{...result,status:'ready'}:item));
        if(preview)URL.revokeObjectURL(preview);
      }catch(err){setImageDrafts(prev=>prev.map(item=>item.id===id?{...item,status:'failed',error:err instanceof Error?err.message:'上传失败，请移除并重新选择'}:item));}
    }
    
  };

  const retryAttachment=async(item:ChatImageRef)=>{
    const file=attachmentFiles.current.get(item.id);if(!file||imageUploading)return;
    setImageDrafts(prev=>prev.map(x=>x.id===item.id?{...x,status:'uploading',error:undefined}:x));
    try{let result:ChatImageRef;if(item.isFile){const form=new FormData();form.append('file',file);const r=await api.post<{text:string}>('/chat/attachments',form);result={...item,text:r.text};}else result=await uploadChatImage(file);setImageDrafts(prev=>prev.map(x=>x.id===item.id?{...result,status:'ready',error:undefined}:x));}
    catch(err){setImageDrafts(prev=>prev.map(x=>x.id===item.id?{...x,status:'failed',error:err instanceof Error?err.message:'重试失败'}:x));}
  };
  const send = async () => {
    const text = input.trim();
    if ((!text && !imageDrafts.length) || streaming || imageUploading) return;
    if(imageDrafts.some(item=>item.status==='failed'||item.status==='uploading')){setError('请移除失败附件或重新添加后发送');return;}

    const drafts = imageDrafts;
    const stamp = new Date().toISOString();

    // 多模型对比：同一问题并行发给 2-3 个已启用模型，各答一路
    const lanes = compareModels.slice(0, 3);
    if (lanes.length > 1) {
      if (drafts.length) {
        setError('对比模式暂不支持图片附件，请去掉图片后重试');
        return;
      }
      let targetConv = conversationId;
      if (!targetConv) {
        try {
          const conv = await api.post<{ id?: string; conversation?: { id: string } }>(
            '/conversations',
            { title: text.slice(0, 28) || '模型对比', kbIds: selectedKbs, model: lanes[0] },
          );
          targetConv = conv.id || conv.conversation?.id;
        } catch {
          setError('创建会话失败，请重试');
          return;
        }
        if (targetConv) { activeConvRef.current = targetConv; navigate(`/chat/${targetConv}`, { replace: true }); }
      }
      const stamp2 = Date.now();
      const assistantIds = lanes.map((_, i) => `local-a-${stamp2}-${i}`);
      setMessages((prev) => [
        ...prev,
        {
          id: `local-u-${stamp2}`,
          role: 'user',
          content: text,
          sources: [],
          created_at: stamp,
        },
        ...lanes.map((m, i) => ({
          id: assistantIds[i],
          role: 'assistant' as const,
          content: '',
          sources: [],
          created_at: stamp,
          pending: true,
          laneModel: m,
        })),
      ]);
      setInput('');
      atBottomRef.current = true;
      setShowJump(false);
      setStreaming(true);
      try {
        await Promise.all(
          lanes.map((m, i) =>
            startStream({
              message: text,
              assistantId: assistantIds[i],
              modelOverride: m,
              skipUserMessage: i > 0,
              conversationId: targetConv || undefined,
              quiet: true,
              webSearch,
            }),
          ),
        );
      } finally {
        setStreaming(false);
        setThinking(false);
      }
      return;
    }

    const userId = `local-u-${Date.now()}`;
    const assistantId = `local-a-${Date.now()}`;
    setMessages((prev) => [
      ...prev,
      {
        id: userId,
        role: 'user',
        content: text,
        sources: [],
        created_at: stamp,
        meta: drafts.length
          ? {
              type: 'images',
              attachments: drafts.filter(x=>x.isFile).map(x=>({name:x.name,text:x.text})),
              images: drafts.filter(x=>!x.isFile).map((image) => ({
                id: image.id,
                name: image.name,
                text: image.text,
                url: image.url,
              })),
            }
          : undefined,
      },
      {
        id: assistantId,
        role: 'assistant',
        content: '',
        sources: [],
        created_at: stamp,
        pending: true,
      },
    ]);
    setInput('');
    setImageDrafts([]);
    await startStream({ message: text, assistantId, imageIds: drafts.filter(i=>!i.isFile).map((i) => i.id), attachments:drafts.filter(i=>i.isFile).map(i=>({name:i.name,text:i.text})), webSearch });
  };

  useEffect(()=>{
    const launch=location.state as {autoSend?:string;launchId?:string}|null;
    if(!launch?.autoSend||!launch.launchId||loadedConversation!==conversationId||autoSent.current.has(launch.launchId))return;
    autoSent.current.add(launch.launchId);const content=launch.autoSend;const assistantId='auto-a-'+launch.launchId;
    setMessages([{id:'auto-u-'+launch.launchId,role:'user',content,sources:[],created_at:new Date().toISOString()},{id:assistantId,role:'assistant',content:'',pending:true,sources:[],created_at:new Date().toISOString()}]);
    setInput('');navigate(location.pathname+location.search,{replace:true});
    if((location.state as {analysis?:boolean}).analysis)setThinkMode(true);
    void startStream({message:content,assistantId,conversationId,thinkingOverride:Boolean((location.state as {analysis?:boolean}).analysis)||thinkMode});
  },[loadedConversation,conversationId,location.state]);

  /** 编辑历史用户消息后重发：该消息之后的内容由服务端丢弃重答 */
  const submitEdit = async () => {
    if (!editing || streaming) return;
    const text = editing.text.trim();
    const idx = messages.findIndex((m) => m.id === editing.id);
    const targetId = editing.id;
    setEditing(null);
    if (!text || idx < 0) return;
    const assistantId = `local-a-${Date.now()}`;
    setMessages((prev) => [
      ...prev.slice(0, idx),
      { ...prev[idx], content: text },
      {
        id: assistantId,
        role: 'assistant',
        content: '',
        sources: [],
        created_at: new Date().toISOString(),
        pending: true,
      },
    ]);
    atBottomRef.current = true;
    setShowJump(false);
    await startStream({ editMessageId: targetId, message: text, assistantId });
  };

  const togglePin = async (c: Conversation) => {
    const next = !c.pinned;
    setConversations((prev) => prev.map((x) => (x.id === c.id ? { ...x, pinned: next } : x)));
    try {
      await api.patch(`/conversations/${c.id}`, { pinned: next });
    } catch {
      setConversations((prev) => prev.map((x) => (x.id === c.id ? { ...x, pinned: !next } : x)));
      setError('置顶失败，请重试');
    }
  };

  const regenerate = async () => {
    if (!conversationId || streaming) return;
    let lastUser = -1;
    messages.forEach((m, i) => {
      if (m.role === 'user') lastUser = i;
    });
    if (lastUser < 0) return;
    const assistantId = `local-a-${Date.now()}`;
    setMessages((prev) => [
      ...prev.slice(0, lastUser + 1),
      {
        id: assistantId,
        role: 'assistant',
        content: '',
        sources: [],
        created_at: new Date().toISOString(),
        pending: true,
      },
    ]);
    await startStream({ regenerate: true, assistantId, webSearch });
  };

  const removeMessage = async (m: ChatMessage) => {
    if (m.pending) return;
    if (!window.confirm('确定删除这条消息？')) return;
    if (!m.id.startsWith('local-')) {
      await api.del(`/messages/${m.id}`).catch(() => undefined);
    }
    setMessages((prev) => prev.filter((x) => x.id !== m.id));
    loadConversations();
  };

  const renameConversation = async () => {
    if (!conversationId) return;
    const next = window.prompt('会话名称', title)?.trim();
    if (!next || next === title) return;
    await api.patch(`/conversations/${conversationId}`, { title: next });
    setTitle(next);
    setConversations((prev) =>
      prev.map((c) => (c.id === conversationId ? { ...c, title: next } : c)),
    );
  };

  const insertPrompt = (tpl: PromptItem) => {
    setInput((prev) => (prev.trim() ? `${prev.trimEnd()}\n${tpl.content}` : tpl.content));
    setTplMenu(false);
    textareaRef.current?.focus();
  };

  /** 语音输入：浏览器 Web Speech API（Chrome/Edge 支持，其他浏览器给出提示） */
  const toggleRecording = () => {
    const SR =
      (window as unknown as { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown })
        .SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition;
    if (!SR) {
      pushNotice('当前浏览器不支持语音输入，请使用 Chrome 或 Edge');
      return;
    }
    if (recording) {
      recRef.current?.stop();
      return;
    }
    type RecEvent = {
      resultIndex: number;
      results: {
        length: number;
        [key: number]: { [key: number]: { transcript: string } };
      };
    };
    const rec = new (SR as new () => {
      lang: string;
      interimResults: boolean;
      continuous: boolean;
      onresult: ((e: RecEvent) => void) | null;
      onend: (() => void) | null;
      onerror: (() => void) | null;
      start: () => void;
      stop: () => void;
    })();
    rec.lang = 'zh-CN';
    rec.interimResults = true;
    rec.continuous = false;
    rec.onresult = (e) => {
      let transcript = '';
      for (let i = e.resultIndex; i < e.results.length; i += 1) {
        transcript += e.results[i][0].transcript;
      }
      if (transcript) setInput((prev) => (prev ? `${prev}${transcript}` : transcript));
    };
    rec.onend = () => setRecording(false);
    rec.onerror = () => {
      setRecording(false);
      pushNotice('语音识别失败，请重试或改用键盘输入');
    };
    recRef.current = rec;
    setRecording(true);
    rec.start();
  };

  /** 朗读助手回答：speechSynthesis，读前剥掉 Markdown 语法 */
  const toggleSpeak = (m: ChatMessage) => {
    if (!('speechSynthesis' in window)) {
      pushNotice('当前浏览器不支持语音朗读');
      return;
    }
    if (speakingId === m.id) {
      window.speechSynthesis.cancel();
      setSpeakingId(null);
      return;
    }
    const plain = splitPracticeMarker(m.content || '').text
      .replace(/```[\s\S]*?```/g, ' 代码内容省略。')
      .replace(/\[(\d+)\]/g, '$1')
      .replace(/[#*`>_~|]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!plain) return;
    const utter = new SpeechSynthesisUtterance(plain.slice(0, 3000));
    utter.lang = 'zh-CN';
    utter.onend = () => setSpeakingId((prev) => (prev === m.id ? null : prev));
    utter.onerror = () => setSpeakingId(null);
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utter);
    setSpeakingId(m.id);
  };

  /** 断线不再等于取消，所以停止必须显式通知服务端 */
  const stopRun = (target: { messageId?: string; conversationId?: string }) =>
    api.post('/chat/stop', target).catch(() => undefined);

  const markStopped = (list: ChatMessage[], predicate: (m: ChatMessage) => boolean) =>
    list.map((m) =>
      predicate(m)
        ? ({
            ...m,
            pending: false,
            meta: { ...(m.meta ?? {}), status: 'stopped' },
          } as ChatMessage)
        : m,
    );

  const stop = () => {
    abortAll();
    setStreaming(false);
    setPolling(false);
    setMessages((prev) => markStopped(prev, (m) => Boolean(m.pending)));
    if (conversationId) void stopRun({ conversationId });
  };

  /** 只停某一条仍在生成的回复：后台生成的消息可以和正在输入的新消息并存 */
  const stopMessage = (m: ChatMessage) => {
    setMessages((prev) => markStopped(prev, (x) => x.id === m.id));
    void stopRun({ messageId: m.id });
  };

  const newChat = () => {
    abortAll();
    activeConvRef.current = null;
    setMessages([]);
    setStreaming(false);
    setPolling(false);
    setTitle('新对话');
    setSelectedKbs([]);
    setActiveModel('');
    setPendingModel('');
    setError('');
    setNotices([]);
    setImageDrafts([]);
    setConvMenu(false);
    setConvChild(null);
    setSummary('');
    setSummaryUpto(0);
    setSummaryOpen(false);
    navigate('/chat');
  };

  const switchScope = (next: 'normal' | 'child') => {
    if (next === scope) return;
    setScope(next);
    if (next === 'child' && !activeChildId && children[0]) setActiveChildId(children[0].id);
    newChat();
  };

  const selectChild = (id: string) => {
    if (id === activeChildId && !conversationId) return;
    setScope('child');
    setActiveChildId(id);
    newChat();
  };

  /** 手动压缩上下文：更早的对话并进摘要，保留最近 10 轮原文 */
  const compressNow = async () => {
    if (!conversationId || compressing) return;
    setCompressing(true);
    try {
      const result = await api.post<{ compressed: boolean; summary: string; upto: number; keepRounds: number }>(
        `/conversations/${conversationId}/compress`,
      );
      if (result.compressed) {
        setSummary(result.summary);
        setSummaryUpto(result.upto);
        setSummaryOpen(true);
        pushNotice(`已把更早的对话压缩成摘要，保留最近 ${result.keepRounds} 轮原文`);
      } else {
        setSummary(result.summary ?? summary);
        pushNotice('暂时没有可压缩的内容：保留最近 10 轮原文，更早的对话才会并进摘要');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '压缩上下文失败，请重试');
    } finally {
      setCompressing(false);
    }
  };

  const openConversation = (id: string) => {
    abortAll();
    activeConvRef.current = null;
    setStreaming(false);
    setPolling(false);
    setActiveModel('');
    setConvMenu(false);
    navigate(`/chat/${id}`);
  };

  const removeConversation = async (id: string) => {
    if (!window.confirm('确定删除这个会话及其全部消息吗？')) return;
    await api.del(`/conversations/${id}`);
    if (id === conversationId) newChat();
    loadConversations();
  };

  const exportConversation = async () => {
    if (!conversationId) return;
    if(navigator.userAgent.includes("AIHubNative")){window.location.assign(`/api/conversations/${conversationId}/export`);return;}
    const res = await fetch(`/api/conversations/${conversationId}/export`, {
      credentials: 'same-origin',
    });
    if (!res.ok) return;
    downloadBlob(await res.blob(), `${title || 'conversation'}.md`);
  };

  const anchorMenu = (el: HTMLElement, width: number, height: number) => {
    const rect = el.getBoundingClientRect();
    return {
      x: Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8)),
      y: Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - height - 8)),
    };
  };

  const toggleCollapsed = (key: string) => {
    setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const moveConversation = async (convId: string, groupId: string | null) => {
    setMoveMenu(null);
    try {
      await api.patch(`/conversations/${convId}`, { groupId });
      await Promise.all([loadConversations(), loadGroups()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : '移动会话失败');
    }
  };

  const removeGroup = async (group: ConversationGroup) => {
    if (!window.confirm(`删除分组「${group.name}」？组内会话会回到未分组。`)) return;
    try {
      await api.del(`/chat/groups/${group.id}`);
      await Promise.all([loadConversations(), loadGroups()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除分组失败');
    }
  };

  const submitGroupEditor = async (name: string) => {
    if (!groupEditor) return;
    if (groupEditor.mode === 'create') {
      const data = await api.post<{ group: ConversationGroup }>('/chat/groups', { name });
      if (groupEditor.moveConvId) {
        await api.patch(`/conversations/${groupEditor.moveConvId}`, { groupId: data.group.id });
      }
    } else {
      await api.patch(`/chat/groups/${groupEditor.group.id}`, { name });
    }
    setGroupEditor(null);
    await Promise.all([loadConversations(), loadGroups()]);
  };

  const renderConversation = (c: Conversation) => (
    <div
      key={c.id}
      className={cx('conv-item', c.id === conversationId && 'active')}
      onClick={() => openConversation(c.id)}
    >
      <div className="conv-title">
        {c.pinned && <Icon name="pin" size={12} className="conv-pin-flag" />}
        {c.title}
      </div>
      <div className="conv-preview">{c.last_message || '暂无消息'}</div>
      <div className="conv-meta">
        <span>{formatTime(c.updated_at)}</span>
        <span>{c.message_count ?? 0} 条</span>
      </div>
      <button
        className={cx('conv-pin', c.pinned && 'on')}
        title={c.pinned ? '取消置顶' : '置顶会话'}
        onClick={(e) => {
          e.stopPropagation();
          void togglePin(c);
        }}
      >
        <Icon name="pin" size={14} />
      </button>
      {!c.childId && (
        <button
          className="conv-more"
          title="移动到分组"
          onClick={(e) => {
            e.stopPropagation();
            setMoveMenu({ id: c.id, ...anchorMenu(e.currentTarget, 200, 320) });
            setGroupMenu(null);
          }}
        >
          ⋯
        </button>
      )}
      <button
        className="conv-del"
        title="删除会话"
        onClick={(e) => {
          e.stopPropagation();
          void removeConversation(c.id);
        }}
      >
        <Icon name="trash" size={14} />
      </button>
    </div>
  );

  const skillConversations = conversations.filter((c) => (c.skillIds?.length ?? 0) > 0);
  const filtered = conversations.filter((c) => (c.skillIds?.length ?? 0) === 0);
  const ungrouped = filtered.filter(
    (c) => !c.groupId || !groups.some((g) => g.id === c.groupId),
  );
  const menuGroup = groupMenu ? groups.find((g) => g.id === groupMenu.id) : undefined;
  const movingConv = moveMenu ? conversations.find((c) => c.id === moveMenu.id) : undefined;
  const selectedNames = kbList.filter((k) => selectedKbs.includes(k.id));
  const lastAssistantId = [...messages].reverse().find((m) => m.role === 'assistant')?.id;
  /** 头部孩子标识：已打开的会话取会话孩子；孩子 tab 的新对话取当前选中的孩子 */
  const headChild =
    convChild ??
    (scope === 'child' && !conversationId && activeChild
      ? { id: activeChild.id, name: activeChild.name }
      : null);
  /** 孩子专属对话换浅色主题，普通对话保持深色 */
  const isKidChat = Boolean(headChild);
  const emptySuggestions =
    scope === 'child' && activeChild
      ? [
          `总结一下${activeChild.name}最近一周的学习情况`,
          `${activeChild.name}最近哪些知识点比较薄弱？`,
          `根据${activeChild.name}的错题，给一份本周练习建议`,
        ]
      : SUGGESTIONS;

  return (
    <div className={cx('chat-page', isKidChat && 'chat-kid')}>
      <aside className={cx('conv-panel', convMenu && 'open')}>
        <div className="conv-head">
          <button className="conv-home-link" onClick={() => navigate('/')}>
            ← 学习首页
          </button>
          <div className="conv-scope-tabs">
            <button className={cx('conv-scope-tab', scope === 'normal' && 'on')} onClick={() => switchScope('normal')}>
              普通对话
            </button>
            <button className={cx('conv-scope-tab', scope === 'child' && 'on')} onClick={() => switchScope('child')}>
              孩子专属
            </button>
          </div>
          {scope === 'child' && (
            <div className="conv-child-chips">
              {children.map((child) => (
                <button
                  key={child.id}
                  className={cx('conv-child-chip', child.id === activeChildId && 'on')}
                  onClick={() => selectChild(child.id)}
                >
                  <span className="conv-child-avatar" style={{ background: child.color || '#e8b04a' }}>
                    {child.avatar || child.name.slice(0, 1)}
                  </span>
                  {child.name}
                </button>
              ))}
              {children.length === 0 && <span className="conv-child-empty">还没有孩子档案，先到首页添加</span>}
            </div>
          )}
          <button className="btn primary block" onClick={newChat}>
            <Icon name="plus" size={16} /> {scope === 'child' && activeChild ? `新建${activeChild.name}的对话` : '新对话'}
          </button>
          <div className="conv-search-row">
            <div className="search-box">
              <Icon name="search" size={15} />
              <input
                placeholder="搜索会话"
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
              />
            </div>
            {scope === 'normal' && (
              <button
                className="conv-group-add"
                title="新建分组"
                onClick={() => setGroupEditor({ mode: 'create' })}
              >
                <Icon name="plus" size={14} />
                新建分组
              </button>
            )}
          </div>
        </div>
        <div className="conv-list">
          {scope === 'normal' ? (
            <>
          {skillConversations.length > 0 && (
            <div className="conv-group">
              <div className="group-head">
                <button
                  className="group-toggle"
                  onClick={() => toggleCollapsed(SKILL_GROUP_KEY)}
                >
                  <Icon
                    name="chevron"
                    size={12}
                    className={cx('group-arrow', !collapsed[SKILL_GROUP_KEY] && 'open')}
                  />
                  <span className="group-name">技能会话</span>
                  <span className="group-count">{skillConversations.length}</span>
                </button>
              </div>
              {!collapsed[SKILL_GROUP_KEY] && skillConversations.map(renderConversation)}
            </div>
          )}
          {filtered.length === 0 && skillConversations.length === 0 && (
            <div className="empty-hint">暂无会话</div>
          )}
          {groups.map((g) => {
            const items = filtered.filter((c) => c.groupId === g.id);
            const isCollapsed = Boolean(collapsed[g.id]);
            return (
              <div className="conv-group" key={g.id}>
                <div className="group-head">
                  <button className="group-toggle" onClick={() => toggleCollapsed(g.id)}>
                    <Icon
                      name="chevron"
                      size={12}
                      className={cx('group-arrow', !isCollapsed && 'open')}
                    />
                    <span className="group-name">{g.name}</span>
                    <span className="group-count">{items.length}</span>
                  </button>
                  <button
                    className="group-more"
                    title="分组操作"
                    onClick={(e) => {
                      e.stopPropagation();
                      setGroupMenu({ id: g.id, ...anchorMenu(e.currentTarget, 150, 96) });
                      setMoveMenu(null);
                    }}
                  >
                    ⋯
                  </button>
                </div>
                {!isCollapsed && items.length === 0 && filtered.length > 0 && (
                  <div className="empty-hint group-empty">暂无会话</div>
                )}
                {!isCollapsed && items.map(renderConversation)}
              </div>
            );
          })}
          <div className="conv-group">
            <div className="group-head">
              <button
                className="group-toggle"
                onClick={() => toggleCollapsed(UNGROUPED_KEY)}
              >
                <Icon
                  name="chevron"
                  size={12}
                  className={cx('group-arrow', !collapsed[UNGROUPED_KEY] && 'open')}
                />
                <span className="group-name">未分组</span>
                <span className="group-count">{ungrouped.length}</span>
              </button>
            </div>
            {!collapsed[UNGROUPED_KEY] && ungrouped.length === 0 && filtered.length > 0 && (
              <div className="empty-hint group-empty">暂无会话</div>
            )}
            {!collapsed[UNGROUPED_KEY] && ungrouped.map(renderConversation)}
          </div>
            </>
          ) : (
            <>
              {conversations.length === 0 && (
                <div className="empty-hint">
                  {activeChild
                    ? `还没有和${activeChild.name}的专属对话，发送第一条消息会自动创建`
                    : '还没有孩子档案，先到首页添加'}
                </div>
              )}
              {conversations.map(renderConversation)}
            </>
          )}
        </div>
      </aside>
      {convMenu && <div className="nav-backdrop" onClick={() => setConvMenu(false)} />}

      {groupMenu &&
        menuGroup &&
        createPortal(
          <>
            <div className="menu-backdrop" onClick={() => setGroupMenu(null)} />
            <div className="float-menu" style={{ left: groupMenu.x, top: groupMenu.y }}>
              <button
                className="menu-row"
                onClick={() => {
                  setGroupMenu(null);
                  setGroupEditor({ mode: 'rename', group: menuGroup });
                }}
              >
                <Icon name="edit" size={13} />
                <span>重命名</span>
              </button>
              <button
                className="menu-row danger"
                onClick={() => {
                  setGroupMenu(null);
                  void removeGroup(menuGroup);
                }}
              >
                <Icon name="trash" size={13} />
                <span>删除分组</span>
              </button>
            </div>
          </>,
          document.body,
        )}

      {moveMenu &&
        movingConv &&
        createPortal(
          <>
            <div className="menu-backdrop" onClick={() => setMoveMenu(null)} />
            <div className="float-menu conv-move-menu" style={{ left: moveMenu.x, top: moveMenu.y }}>
              <div className="float-menu-head">移动到分组</div>
              <div className="float-menu-list">
                <button
                  className={cx('menu-row', !movingConv.groupId && 'checked')}
                  onClick={() => void moveConversation(movingConv.id, null)}
                >
                  <span>未分组</span>
                  {!movingConv.groupId && <Icon name="check" size={13} />}
                </button>
                {groups.map((g) => (
                  <button
                    key={g.id}
                    className={cx('menu-row', movingConv.groupId === g.id && 'checked')}
                    onClick={() => void moveConversation(movingConv.id, g.id)}
                  >
                    <span>{g.name}</span>
                    {movingConv.groupId === g.id && <Icon name="check" size={13} />}
                  </button>
                ))}
              </div>
              <button
                className="menu-row menu-row-new"
                onClick={() => {
                  const convId = movingConv.id;
                  setMoveMenu(null);
                  setGroupEditor({ mode: 'create', moveConvId: convId });
                }}
              >
                <Icon name="plus" size={13} />
                <span>新建分组并移入…</span>
              </button>
            </div>
          </>,
          document.body,
        )}

      <section className="chat-main">
        <header className="chat-head">
          <button className="icon-btn mobile-only" aria-label="打开会话列表" aria-expanded={convMenu} onClick={() => setConvMenu(true)}>
            <Icon name="menu" size={18} />
          </button>
          <div className="chat-title">
            <h2>
              {title}
              {headChild && <span className="chat-child-tag">{headChild.name}的专属对话</span>}
            </h2>
            <span className="muted">
              {headChild ? '已自动读取孩子资料、错题本与学习报告 · ' : ''}
              {selectedNames.length
                ? `知识库：${selectedNames.map((k) => k.name).join('、')}`
                : '未挂载知识库'}
            </span>
          </div>
          <div className="chat-head-actions">
            {allSkills.length > 0 && (
              <details className="skill-picker">
                <summary className={cx('skill-toggle', skillIds.length > 0 && 'is-on')}>
                  <Icon name="spark" size={14} /> 技能{skillIds.length > 0 ? ` · ${skillIds.length}` : ''}
                </summary>
                <div className="skill-menu">
                  {allSkills.map((skill) => (
                    <label key={skill.id} className="skill-option">
                      <input
                        type="checkbox"
                        checked={skillIds.includes(skill.id)}
                        disabled={streaming}
                        onChange={() => void toggleSkillId(skill.id)}
                      />
                      <span className="skill-option-main">
                        {skill.type === 'pdf'
                          ? `PDF 生成 · ${skill.name}`
                          : skill.type === 'mcp'
                            ? `MCP 工具 · ${skill.name}`
                            : skill.name}
                        <em>
                          {skill.type === 'pdf'
                            ? skill.description || '自动排版并生成可下载 PDF'
                            : skill.type === 'mcp'
                              ? skill.transport === 'stdio'
                                ? `${skill.command} ${(skill.args || []).join(' ')}`
                                : skill.url || skill.description
                              : `${skill.username}@${skill.host}:${skill.port}`}
                        </em>
                      </span>
                    </label>
                  ))}
                </div>
              </details>
            )}
            <div className="model-picker" title="当前会话的知识库检索方式">
              <span className="model-picker-label">检索</span>
              <select
                className="model-select"
                aria-label="知识库检索方式"
                value={retrievalMode}
                onChange={(e) => void selectRetrievalMode(e.target.value as RetrievalMode)}
                disabled={streaming}
              >
                <option value="auto">跟随设置</option>
                <option value="hybrid">向量+关键字</option>
                <option value="vector">仅向量</option>
                <option value="keyword">仅关键字</option>
              </select>
            </div>
            <div
              className="model-picker"
              title={currentModel ? `当前模型：${modelLabel(currentModel)}` : '使用默认模型'}
            >
              <span className="model-picker-label">模型</span>
              {providerOptions.length > 0 ? (
                <select
                  className="model-select"
                  aria-label="对话模型"
                  value={currentModel}
                  onChange={(e) => void selectModel(e.target.value)}
                  disabled={streaming}
                >
                  {!currentModel && <option value="">默认模型</option>}
                  {modelChoices.map((m) => (
                    <option key={m} value={m}>
                      {modelLabel(m)}
                    </option>
                  ))}
                </select>
              ) : (
                <>
                  <input
                    className="model-select model-input"
                    list="chat-model-options"
                    value={modelDraft}
                    onChange={(e) => setModelDraft(e.target.value)}
                    onBlur={commitModelDraft}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        commitModelDraft();
                      }
                    }}
                    placeholder="输入模型名"
                    disabled={streaming}
                  />
                  <datalist id="chat-model-options">
                    {modelChoices.map((m) => (
                      <option key={m} value={m} label={modelLabel(m)} />
                    ))}
                  </datalist>
                </>
              )}
            </div>
            {conversationId && (
              <button className="icon-btn" title="重命名会话" onClick={renameConversation}>
                <Icon name="edit" size={16} />
              </button>
            )}
            <button className="icon-btn" title="导出 Markdown" onClick={exportConversation} disabled={!conversationId}>
              <Icon name="download" size={17} />
            </button>
          </div>
        </header>

        {conversationId && convChild && (
          <div className="chat-summary-bar">
            <button
              className={cx('chat-summary-main', summary && 'has-summary')}
              onClick={() => summary && setSummaryOpen((v) => !v)}
              title={summary ? '查看 / 收起前情摘要' : '更早的对话还没有压缩'}
            >
              <Icon name="spark" size={14} />
              <span>
                {summary
                  ? `前情摘要：${summary.slice(0, 90)}${summary.length > 90 ? '…' : ''}`
                  : '更早的对话还没有压缩，当前保留最近 10 轮原文'}
              </span>
            </button>
            <button
              className="btn ghost small chat-summary-compress"
              onClick={() => void compressNow()}
              disabled={compressing || streaming}
              title="把最近 10 轮之外的旧对话压成摘要，省下上下文 token"
            >
              {compressing ? '压缩中…' : '压缩上下文'}
            </button>
            {summary && (
              <button className="chat-summary-toggle" onClick={() => setSummaryOpen((v) => !v)}>
                {summaryOpen ? '收起' : '展开'}
              </button>
            )}
          </div>
        )}
        {summaryOpen && summary && (
          <div className="chat-summary-full">
            <p>{summary}</p>
            <small>
              已覆盖到第 {summaryUpto} 条消息；最近 10 轮问答保留原文
            </small>
          </div>
        )}

        <div className="chat-scroll" ref={scrollRef} onScroll={onChatScroll} onWheel={()=>{atBottomRef.current=false;setShowJump(true);}} onTouchMove={()=>{atBottomRef.current=false;setShowJump(true);}}>
          {messages.length === 0 ? (
            <div className="chat-empty">
              <span className="logo-mark large">AI</span>
              <h2>{headChild ? `想了解${headChild.name}的什么？` : '今天想聊点什么？'}</h2>
              <p>
                {headChild
                  ? `这是${headChild.name}的专属对话：回答会自动参考${headChild.name}的资料库、错题本和最近学习报告，并给出可执行的建议。`
                  : '挂载知识库后，回答会优先引用你的资料并标注来源。'}
              </p>
              <QuickStart />
              <div className="suggestion-row">
                {emptySuggestions.map((s) => (
                  <button key={s} className="suggestion" onClick={() => setInput(s)}>
                    {s}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((m) => {
              // 孩子对话：AI 回复尾部可能带练习标记，渲染前剥掉并换成练习卡片
              const kidParsed =
                isKidChat && m.role === 'assistant' && m.meta?.type !== 'exec'
                  ? splitPracticeMarker(m.content || '')
                  : null;
              return (
              <div key={m.id} className={cx('msg', m.role)}>
                <div className="msg-avatar">
                  {m.role === 'user' ? <Icon name="user" size={16} /> : <Icon name="spark" size={16} />}
                </div>
                <div className="msg-body">
                  {m.role === 'assistant' ? (
                    <>
                      {m.meta?.type === 'exec' ? (
                        <div className="exec-card">
                          <div className="exec-head">
                            <span className="exec-skill">
                              <Icon name="spark" size={14} /> {m.meta.skillName}
                            </span>
                            <span className={cx('exec-status', m.meta.status)}>
                              {EXEC_STATUS[m.meta.status]}
                            </span>
                          </div>
                          {m.meta.understanding && (
                            <div className="exec-understanding">
                              <span>需求理解</span>
                              <p>{m.meta.understanding}</p>
                            </div>
                          )}
                          <pre className="exec-command">
                            <code>{m.meta.command}</code>
                          </pre>
                          {m.meta.explanation && (
                            <p className="exec-explain">{m.meta.explanation}</p>
                          )}
                          {m.meta.status === 'pending' && (
                            <div className="exec-actions">
                              <button
                                className="btn primary small"
                                onClick={() => void runExec(m)}
                                disabled={execBusy === m.id}
                              >
                                执行
                              </button>
                              <button className="btn ghost small" onClick={() => void cancelExec(m)}>
                                取消
                              </button>
                            </div>
                          )}
                          {(m.meta.stdout || m.meta.stderr) && (
                            <div className="exec-result">
                              <div className="exec-result-head">
                                <span>退出码 {m.meta.exitCode ?? '未知'}</span>
                                {typeof m.meta.durationMs === 'number' && (
                                  <span>{(m.meta.durationMs / 1000).toFixed(2)}s</span>
                                )}
                              </div>
                              {m.meta.stdout && <pre className="exec-output">{m.meta.stdout}</pre>}
                              {m.meta.stderr && (
                                <pre className="exec-output exec-error">{m.meta.stderr}</pre>
                              )}
                            </div>
                          )}
                          {m.meta.error && <p className="exec-error-text">{m.meta.error}</p>}
                          {m.meta.status === 'cancelled' && (
                            <p className="exec-hint">已取消，不会执行该命令。</p>
                          )}
                        </div>
                      ) : (
                        <>
                          {m.meta?.type === 'file' && (
                            <div className="file-card">
                              <span className="file-card-icon">
                                <Icon name="file" size={20} />
                              </span>
                              <div className="file-card-main">
                                <div className="file-card-name">{m.meta.fileName}</div>
                                <div className="file-card-sub">
                                  {m.meta.skillName ? `${m.meta.skillName} · ` : ''}
                                  {typeof m.meta.size === 'number'
                                    ? `${(m.meta.size / 1024 / 1024).toFixed(2)}MB`
                                    : 'PDF'}
                                </div>
                              </div>
                              <button
                                className="btn primary small"
                                onClick={() => void downloadFile(m.meta as FileMeta)}
                              >
                                下载
                              </button>
                            </div>
                          )}
                          <ToolCards
                            calls={
                              m.tools?.length
                                ? m.tools
                                : m.meta?.type === 'tools'
                                  ? m.meta.calls
                                  : m.meta?.type === 'file'
                                    ? m.meta.toolCalls || []
                                    : []
                            }
                          />
                          {(m.laneModel || m.meta?.model) && (
                            <span className="lane-chip">
                              {modelLabel(String(m.laneModel || m.meta?.model))}
                            </span>
                          )}
                          {m.meta?.reasoning && <details open className="reasoning-panel"><summary>思考过程 · 点击展开/收起</summary><pre>{m.meta.reasoning}</pre></details>}
                          {m.content ? (
                            <Markdown content={kidParsed ? kidParsed.text : m.content} />
                          ) : (
                            m.pending && (
                              <div className="typing">
                                <span />
                                <span />
                                <span />
                                {thinking && (
                                  <em className="typing-hint">推理模型正在思考，可能需要几十秒…</em>
                                )}
                              </div>
                            )
                          )}
                        </>
                      )}
                      {m.pending && m.content && <span className="caret" />}
                      {m.role === 'assistant' &&
                        m.meta?.type !== 'exec' &&
                        !!m.meta?.status &&
                        RUN_STATUS_LABEL[m.meta.status] && (
                          <span className={cx('run-chip', m.meta.status)}>
                            {RUN_STATUS_LABEL[m.meta.status]}
                          </span>
                        )}
                      {!!m.meta?.notices?.length && (
                        <div className="msg-notices">
                          {m.meta.notices.map((item, i) => (
                            <span key={`${i}-${item.slice(0, 12)}`}>
                              <Icon name="alert" size={13} /> {item}
                            </span>
                          ))}
                        </div>
                      )}
                      {!!m.meta?.webSources?.length && (
                        <div className="web-sources">
                          <span className="web-sources-label">联网来源</span>
                          {m.meta.webSources.map((s, i) => (
                            <a key={s.url + i} href={s.url} target="_blank" rel="noreferrer">
                              [{i + 1}] {s.title}
                            </a>
                          ))}
                        </div>
                      )}
                      {!!m.sources.length && (
                        <details className="sources">
                          <summary>
                            <Icon name="book" size={14} /> 引用 {m.sources.length} 条知识
                          </summary>
                          <div className="source-list">
                            {m.sources.map((s) => (
                              <div className="source-card" key={`${s.docId}-${s.chunkIdx}`}>
                                <div className="source-head">
                                  <span className="source-index">[{s.index}]</span>
                                  <span className="source-doc">{s.docTitle}</span>
                                  <span className="source-score">
                                    {(s.score * 100).toFixed(0)}% 匹配
                                  </span>
                                </div>
                                <div className="source-snippet">
                                  {s.content ? s.content.slice(0, 160) : s.snippet}
                                </div>
                                {s.content && s.content.length > 160 && (
                                  <details className="source-more">
                                    <summary>展开全文</summary>
                                    <div className="source-full">{s.content}</div>
                                  </details>
                                )}
                                <div className="source-kb">{s.kbName}</div>
                              </div>
                            ))}
                          </div>
                        </details>
                      )}
                      {kidParsed?.card && !m.pending && (
                        <ChatPracticeCardView
                          card={kidParsed.card}
                          session={
                            chatPractice.session?.messageId === m.id ? chatPractice.session : null
                          }
                          launching={
                            chatPractice.launching?.messageId === m.id && chatPractice.launching.busy
                          }
                          launchError={
                            chatPractice.launching?.messageId === m.id
                              ? chatPractice.launching.error
                              : ''
                          }
                          onStart={() => kidParsed.card && void chatPractice.start(kidParsed.card, m.id)}
                          onOpen={() => chatPractice.setOpen(true)}
                          onAgain={() => void chatPractice.again()}
                        />
                      )}
                    </>
                  ) : (
                    <>
                      {m.meta?.attachments?.map((file,i)=><div className="attachment-history" key={i}>📎 {file.name}</div>)}
                      {m.meta?.type === 'images' && m.meta.images.length > 0 && (
                        <div className="msg-images">
                          {m.meta.images.map((image) => (
                            <a
                              key={image.id}
                              className="msg-image"
                              href={image.url ?? `/api/chat/images/${image.id}`}
                              target="_blank"
                              rel="noreferrer"
                            >
                              <img
                                src={image.url ?? `/api/chat/images/${image.id}`}
                                alt={image.name || '图片'}
                                loading="lazy"
                              />
                            </a>
                          ))}
                        </div>
                      )}
                      {editing?.id === m.id ? (
                        <div className="edit-box">
                          <textarea
                            autoFocus
                            value={editing.text}
                            rows={Math.min(8, editing.text.split('\n').length + 1)}
                            onChange={(e) => setEditing({ id: m.id, text: e.target.value })}
                            onKeyDown={(e) => {
                              const modifierSend = readPreference('send-key', 'enter') === 'modifier';
                if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229 && !e.shiftKey &&
                    (modifierSend ? e.ctrlKey || e.metaKey : !e.ctrlKey && !e.metaKey)) {
                                e.preventDefault();
                                void submitEdit();
                              }
                              if (e.key === 'Escape') setEditing(null);
                            }}
                          />
                          <div className="edit-actions">
                            <button className="btn ghost small" onClick={() => setEditing(null)}>
                              取消
                            </button>
                            <button
                              className="btn primary small"
                              onClick={() => void submitEdit()}
                              disabled={!editing.text.trim() || streaming}
                            >
                              保存并重发
                            </button>
                          </div>
                        </div>
                      ) : (
                        m.content && <div className="user-bubble">{m.content}</div>
                      )}
                    </>
                  )}
                  {!m.pending && (
                    <div className="msg-actions">
                      {m.role === 'user' && conversationId && !streaming && (
                        <button
                          className="icon-btn tiny"
                          title="编辑并重发"
                          onClick={() => setEditing({ id: m.id, text: m.content })}
                        >
                          <Icon name="edit" size={13} />
                        </button>
                      )}
                      {m.role === 'assistant' && m.content && (
                        <button
                          className="icon-btn tiny"
                          title={speakingId === m.id ? '停止朗读' : '朗读回答'}
                          onClick={() => toggleSpeak(m)}
                        >
                          <Icon name="volume" size={13} />
                        </button>
                      )}
                      {m.role === 'assistant' && m.content && (
                        <button
                          className="icon-btn tiny"
                          title="复制"
                          onClick={() =>
                            navigator.clipboard.writeText(kidParsed ? kidParsed.text : m.content)
                          }
                        >
                          <Icon name="copy" size={13} />
                        </button>
                      )}
                      {m.role === 'assistant' && m.id === lastAssistantId && !streaming && (
                        <button
                          className="icon-btn tiny"
                          title="重新生成"
                          onClick={() => void regenerate()}
                        >
                          <Icon name="refresh" size={13} />
                        </button>
                      )}
                      <button
                        className="icon-btn tiny"
                        title="删除这条消息"
                        onClick={() => void removeMessage(m)}
                      >
                        <Icon name="trash" size={13} />
                      </button>
                    </div>
                  )}
                  {m.pending && isGenerating(m) && (
                    <div className="msg-actions">
                      <button
                        className="icon-btn tiny"
                        title="停止这条生成"
                        onClick={() => stopMessage(m)}
                      >
                        <Icon name="stop" size={13} />
                      </button>
                      <span className="run-hint">服务端仍在生成，可以先发送下一条消息</span>
                    </div>
                  )}
                </div>
              </div>
              );
            })
          )}
          <ChatPracticePanel
            practice={chatPractice}
            onNeedsScroll={() => {
              window.setTimeout(jumpToBottom, 30);
            }}
          />
        </div>

        {showJump && (
          <button className="jump-bottom" title="回到底部" onClick={jumpToBottom}>
            <Icon name="chevron" size={16} />
          </button>
        )}

        {(error || notices.length > 0) && (
          <div className="chat-alerts">
            {error && (
              <div className="chat-alert error">
                <Icon name="alert" size={15} />
                <span>{error}</span>
                <button className="icon-btn tiny" onClick={() => setError('')}>
                  <Icon name="close" size={13} />
                </button>
              </div>
            )}
            {notices.map((item, index) => (
              <div className="chat-alert notice" key={`${index}-${item.slice(0, 12)}`}>
                <Icon name="book" size={15} />
                <span>{item}</span>
                <button
                  className="icon-btn tiny"
                  onClick={() => setNotices((prev) => prev.filter((_, i) => i !== index))}
                >
                  <Icon name="close" size={13} />
                </button>
              </div>
            ))}
          </div>
        )}

        {isKidChat && <ChatPracticeDock practice={chatPractice} />}

        <div
          className={cx('composer', dragOver && 'dragover')}
          onDragOver={(e) => {
            if (!e.dataTransfer.types.includes('Files')) return;
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false);
          }}
          onDrop={(e) => {
            if (!e.dataTransfer.types.includes('Files')) return;
            e.preventDefault();
            setDragOver(false);
            if (streaming || imageUploading) return;
            void pickImages(e.dataTransfer.files);
          }}
        >
          <div className="composer-toolbar">
            <button
              className={cx('chip-btn', imageDrafts.length > 0 && 'active')}
              onClick={() => fileInputRef.current?.click()}
              disabled={streaming || imageUploading}
              title="上传图片，自动识别图片中的文字"
            >
              <Icon name="image" size={14} />
              {imageUploading ? '解析中…' : '照片 / 文件'}
              {imageDrafts.length > 0 && <span className="count">{imageDrafts.length}</span>}
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*,.pdf,.docx,.xlsx,.pptx,.txt,.md,.csv,.json,.html,.xml,.yaml,.yml,.log,.py,.js,.ts,.java,.swift,.kt"
              multiple
              hidden
              onChange={(e) => {
                void pickImages(e.target.files);
                e.target.value = '';
              }}
            />
            <button
              className={cx('chip-btn', webSearch && 'active')}
              onClick={() => setWebSearch((v) => !v)}
              disabled={streaming}
              title="联网搜索：先获取最新网页资料再回答"
            >
              <Icon name="globe" size={14} />
              联网
            </button>
            <button
              className={cx('chip-btn', thinkMode && 'active')}
              onClick={() => setThinkMode((v) => !v)}
              disabled={streaming}
              title="深度思考：开启后推理模型先思考再回答（更慢更严谨）。默认关闭，回答更快"
            >
              <Icon name="spark" size={14} />
              思考
            </button>
            <div className="kb-picker">
              <button
                className={cx('chip-btn', compareModels.length > 0 && 'active')}
                onClick={() => {
                  setCompareOpen((v) => !v);
                  setKbMenu(false);
                  setTplMenu(false);
                }}
                disabled={streaming}
                title="多模型对比：同一问题让 2-3 个已启用模型分别回答"
              >
                <Icon name="dashboard" size={14} />
                对比
                {compareModels.length > 0 && <span className="count">{compareModels.length}</span>}
                <Icon name="chevron" size={12} />
              </button>
              {compareOpen && (
                <>
                  <div className="popover-backdrop" onClick={() => setCompareOpen(false)} />
                  <div className="kb-menu">
                    <div className="kb-menu-head">
                      <span>选 2-3 个模型同时回答</span>
                      <button className="link" onClick={() => setCompareModels([])}>
                        清空
                      </button>
                    </div>
                    <div className="kb-menu-list">
                      {providerOptions.length === 0 && (
                        <div className="empty-hint">没有已启用的模型服务，去设置页启用</div>
                      )}
                      {providerOptions.map((p) => (
                        <label key={p.id} className="check-row">
                          <input
                            type="checkbox"
                            checked={compareModels.includes(p.chatModel)}
                            onChange={() =>
                              setCompareModels((prev) =>
                                prev.includes(p.chatModel)
                                  ? prev.filter((x) => x !== p.chatModel)
                                  : prev.length >= 3
                                    ? prev
                                    : [...prev, p.chatModel],
                              )
                            }
                          />
                          <span>{p.name}</span>
                          <em>{p.chatModel}</em>
                        </label>
                      ))}
                    </div>
                  </div>
                </>
              )}
            </div>
            <div className="kb-picker">
              <button
                className={cx('chip-btn', tplMenu && 'active')}
                onClick={() => {
                  setTplMenu((v) => !v);
                  setKbMenu(false);
                }}
              >
                <Icon name="spark" size={14} />
                模板
                <Icon name="chevron" size={12} />
              </button>
              {tplMenu && (
                <>
                  <div className="popover-backdrop" onClick={() => setTplMenu(false)} />
                  <div className="kb-menu tpl-menu">
                    <div className="kb-menu-head">
                      <span>提示词模板</span>
                      <a className="link" href="/settings">
                        管理
                      </a>
                    </div>
                    <div className="kb-menu-list">
                      {prompts.length === 0 && (
                        <div className="empty-hint">还没有模板，去设置页添加</div>
                      )}
                      {prompts.map((t) => (
                        <button key={t.id} className="tpl-item" onClick={() => insertPrompt(t)}>
                          {t.title}
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              )}
            </div>
            <div className="kb-picker">
              <button
                className={cx('chip-btn', selectedKbs.length > 0 && 'active')}
                onClick={() => setKbMenu((v) => !v)}
              >
                <Icon name="book" size={14} />
                知识库
                {selectedKbs.length > 0 && <span className="count">{selectedKbs.length}</span>}
                <Icon name="chevron" size={12} />
              </button>
              {kbMenu && (
                <>
                  <div className="popover-backdrop" onClick={() => setKbMenu(false)} />
                  <div className="kb-menu">
                    <div className="kb-menu-head">
                      <span>选择知识库</span>
                      <button className="link" onClick={() => setSelectedKbs([])}>
                        清空
                      </button>
                    </div>
                    <div className="kb-menu-list">
                      {kbList.length === 0 && (
                        <div className="empty-hint">
                          还没有知识库，去 <a href="/knowledge">知识库</a> 创建
                        </div>
                      )}
                      {kbList.map((kb) => (
                        <label key={kb.id} className="check-row">
                          <input
                            type="checkbox"
                            checked={selectedKbs.includes(kb.id)}
                            onChange={() => toggleKb(kb.id)}
                          />
                          <span>{kb.name}</span>
                          <em>{kb.chunk_count} 片段</em>
                        </label>
                      ))}
                    </div>
                    <label className="check-row switch-row">
                      <input
                        type="checkbox"
                        checked={useKnowledge}
                        onChange={(e) => setUseKnowledge(e.target.checked)}
                      />
                      <span>本次对话检索知识库</span>
                    </label>
                  </div>
                </>
              )}
            </div>
            {selectedNames.map((kb) => (
              <span className="kb-tag" key={kb.id}>
                {kb.name}
                <button onClick={() => toggleKb(kb.id)}>
                  <Icon name="close" size={11} />
                </button>
              </span>
            ))}
          </div>

          {imageDrafts.length > 0 && (
            <div className="composer-images">
              {imageDrafts.map((image) => (
                <div className="composer-image" key={image.id}>
                  {image.url ? <img src={image.url} alt={image.name} /> : <Icon name="book" size={24} />}
                  <span>{image.name}</span>{image.status==='failed'&&<button type="button" onClick={()=>void retryAttachment(image)}>重试</button>}<small role="status">{image.status==='uploading'?'正在解析…':image.status==='failed'?image.error:(image.warning||'已就绪')}</small>
                  <button
                    type="button"
                    className="composer-image-remove"
                    title="移除附件"
                    onClick={() => setImageDrafts((prev) => prev.filter((x) => x.id !== image.id))}
                  >
                    <Icon name="close" size={11} />
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="composer-box">
            <textarea
              ref={textareaRef}
              rows={1}
              aria-label="消息内容"
              placeholder={readPreference('send-key', 'enter') === 'modifier' ? '输入消息，Ctrl / ⌘ + Enter 发送' : '输入消息，Enter 发送，Shift + Enter 换行'}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                const modifierSend = readPreference('send-key', 'enter') === 'modifier';
                if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229 && !e.shiftKey &&
                    (modifierSend ? e.ctrlKey || e.metaKey : !e.ctrlKey && !e.metaKey)) {
                  e.preventDefault();
                  void send();
                }
              }}
              disabled={streaming}
            />
            <button
              className={cx('mic-btn', recording && 'recording')}
              onClick={toggleRecording}
              disabled={streaming}
              title={recording ? '停止录音' : '语音输入（说完自动转文字）'}
            >
              <Icon name="mic" size={16} />
            </button>
            {streaming ? (
              <button className="send-btn stop" onClick={stop} title="停止生成">
                <Icon name="stop" size={16} />
              </button>
            ) : (
              <button
                className="send-btn"
                aria-label="发送消息"
                onClick={() => void send()}
                disabled={(!input.trim() && !imageDrafts.length) || imageUploading}
              >
                <Icon name="send" size={17} />
              </button>
            )}
          </div>
          <div className="composer-hint">
            AI 可能会出错，重要信息请核对原文。所有对话已保存到你的数据库。
          </div>
        </div>
      </section>

      {groupEditor && (
        <GroupNameModal
          title={groupEditor.mode === 'create' ? '新建分组' : '重命名分组'}
          initial={groupEditor.mode === 'create' ? '' : groupEditor.group.name}
          onClose={() => setGroupEditor(null)}
          onSubmit={submitGroupEditor}
        />
      )}
    </div>
  );
}

function GroupNameModal({
  title,
  initial,
  onClose,
  onSubmit,
}: {
  title: string;
  initial: string;
  onClose: () => void;
  onSubmit: (name: string) => Promise<void>;
}) {
  const [name, setName] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const value = name.trim();
    if (!value || saving) return;
    setSaving(true);
    setError('');
    try {
      await onSubmit(value);
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form className="modal group-modal" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <h2>{title}</h2>
        <label className="field">
          <span>分组名称</span>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={30}
            autoFocus
            required
          />
        </label>
        <div className="modal-hint">最多 30 个字符</div>
        {error && <div className="form-error">{error}</div>}
        <div className="modal-actions">
          <button type="button" className="btn ghost" onClick={onClose}>
            取消
          </button>
          <button className="btn primary" disabled={saving || !name.trim()}>
            {saving ? '保存中…' : '保存'}
          </button>
        </div>
      </form>
    </div>
  );
}

function ToolCards({ calls }: { calls: ToolCallMeta[] }) {
  if (!calls.length) return null;
  return (
    <div className="tool-cards">
      {calls.map((call) => (
        <details className="tool-card" key={call.id}>
          <summary>
            <span className="tool-card-dot" />
            <span className="tool-card-name">
              {call.skillName} · {call.toolName}
            </span>
            <span className={cx('tool-card-status', call.error && 'failed')}>
              {call.error
                ? '失败'
                : call.durationMs
                  ? `${(call.durationMs / 1000).toFixed(1)}s`
                  : '执行中…'}
            </span>
          </summary>
          <div className="tool-card-body">
            <div className="tool-card-label">参数</div>
            <pre className="tool-card-pre">{JSON.stringify(call.args, null, 2)}</pre>
            <div className="tool-card-label">结果</div>
            <pre className="tool-card-pre">{call.preview || '（暂无输出）'}</pre>
            {call.output && call.output.length > (call.preview?.length || 0) && (
              <details className="tool-card-more">
                <summary>查看完整结果（{call.output.length} 字）</summary>
                <pre className="tool-card-pre">{call.output}</pre>
              </details>
            )}
          </div>
        </details>
      ))}
    </div>
  );
}
