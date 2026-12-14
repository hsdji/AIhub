import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  api,
  ApiError,
  type KnowledgeBase,
  type ProviderOption,
  type VideoCapabilities,
  type VideoCategory,
  type VideoRecord,
  type VideoSettings,
} from '../api';
import { Icon } from '../components/Icon';
import { cx, formatTime } from '../utils';
import { KbChips, LinkedNotes, Sheet, STATUS_LABEL, useKnowledgeBases, kbNames } from '../components/learning';

type Tab = 'feed' | 'library' | 'search' | 'settings';

const STYLES: { key: string; label: string; hint: string }[] = [
  { key: 'anime', label: '日系动漫', hint: '线条明亮、人物夸张，适合故事化讲解' },
  { key: 'cartoon', label: '卡通', hint: '圆润造型，低龄友好' },
  { key: 'picture-book', label: '绘本', hint: '水彩质感，适合语文 / 英语情景' },
  { key: 'minimal', label: '简洁板书', hint: '图形化板书，适合公式与步骤推导' },
];

const STATUS_FILTERS = ['all', 'ready', 'queued', 'failed'] as const;

export default function Videos() {
  const bases = useKnowledgeBases();
  const [params, setParams] = useSearchParams();
  const [tab, setTab] = useState<Tab>('feed');
  const [caps, setCaps] = useState<VideoCapabilities | null>(null);
  const [items, setItems] = useState<VideoRecord[]>([]);
  const [categories, setCategories] = useState<VideoCategory[]>([]);
  const [category, setCategory] = useState(params.get('category') || 'all');
  const [status, setStatus] = useState<(typeof STATUS_FILTERS)[number]>('all');
  const [creating, setCreating] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [focusId, setFocusId] = useState(params.get('id') || '');

  const load = useCallback(async () => {
    try {
      const search = new URLSearchParams({ limit: '60' });
      if (status !== 'all') search.set('status', status);
      if (category && category !== 'all') search.set('category', category);
      const data = await api.get<{ items: VideoRecord[]; categories: VideoCategory[] }>(`/videos?${search}`);
      setItems(data.items);
      setCategories(data.categories);
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof ApiError ? err.message : '加载视频失败' });
    }
  }, [status, category]);

  useEffect(() => {
    void load();
    api
      .get<VideoCapabilities>('/videos/capabilities')
      .then(setCaps)
      .catch(() => setCaps(null));
  }, [load]);

  /** 有任务在跑就轻量轮询，卡片上的进度条和阶段文案跟着动 */
  useEffect(() => {
    const running = items.some((item) => !['ready', 'failed'].includes(item.status));
    if (!running) return;
    const timer = setTimeout(() => void load(), 3000);
    return () => clearTimeout(timer);
  }, [items, load]);

  const act = async (key: string, run: () => Promise<void>) => {
    try {
      await run();
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof ApiError ? err.message : '操作失败' });
    } finally {
      if (key) void load();
    }
  };

  const warnings = useMemo(() => {
    if (!caps) return [];
    const list: string[] = [];
    if (!caps.ffmpeg.available) list.push(`服务器缺少 ffmpeg，暂时无法合成视频${caps.ffmpeg.reason ? `（${caps.ffmpeg.reason}）` : ''}`);
    if (!caps.illustration.configured) list.push(`未配置文生图服务，分镜会退化为 Chromium 排版卡片`);
    if (!caps.tts.configured) list.push(`配音未配置：${caps.tts.reason}`);
    return list;
  }, [caps]);

  const categoryNames = useMemo(() => categories.map((item) => item.name), [categories]);

  return (
    <div className="page study-page">
      <header className="page-head">
        <div>
          <h1>知识动画</h1>
          <p>按知识库生成竖屏讲解动画（分镜 + 配音 + 淡入淡出背景音乐），也能收藏网上的讲解视频，组成推荐播放列表。</p>
        </div>
        <div className="page-head-actions">
          <button className="btn primary small" onClick={() => setCreating(true)}>
            <Icon name="plus" size={14} /> 生成动画
          </button>
        </div>
      </header>

      {message && (
        <div className={cx('banner', message.kind === 'error' ? 'error' : 'success')}>
          <Icon name={message.kind === 'error' ? 'alert' : 'check'} size={16} />
          <span>{message.text}</span>
          <button className="icon-btn tiny" onClick={() => setMessage(null)}>
            <Icon name="close" size={13} />
          </button>
        </div>
      )}

      {warnings.length > 0 && tab !== 'settings' && (
        <div className="banner warn">
          <Icon name="alert" size={15} />
          <div>
            {warnings.map((text) => (
              <div key={text}>{text}</div>
            ))}
          </div>
          <button className="link-btn" onClick={() => setTab('settings')}>
            去设置
          </button>
        </div>
      )}

      <div className="segmented">
        {(
          [
            { key: 'feed', label: '推荐流' },
            { key: 'library', label: '视频库' },
            { key: 'search', label: '找全网视频' },
            { key: 'settings', label: '生成设置' },
          ] as { key: Tab; label: string }[]
        ).map((item) => (
          <button key={item.key} className={cx('seg-item', tab === item.key && 'active')} onClick={() => setTab(item.key)}>
            {item.label}
          </button>
        ))}
      </div>

      {tab === 'feed' && (
        <VideoFeed bases={bases} focusId={focusId} onMessage={(kind, text) => setMessage({ kind, text })} />
      )}

      {tab === 'library' && (
        <section className="panel">
          <div className="skill-toolbar">
            <div className="skill-filters">
              {STATUS_FILTERS.map((item) => (
                <button key={item} className={cx('chip-btn', status === item && 'active')} onClick={() => setStatus(item)}>
                  {item === 'all' ? '全部' : STATUS_LABEL[item]}
                </button>
              ))}
            </div>
            <div className="skill-filters">
              <button className={cx('chip-btn', category === 'all' && 'active')} onClick={() => setCategory('all')}>
                全部分类<span className="count">{items.length}</span>
              </button>
              {categories.map((item) => (
                <button
                  key={item.name}
                  className={cx('chip-btn', category === item.name && 'active')}
                  onClick={() => {
                    setCategory(item.name);
                    const next = new URLSearchParams(params);
                    next.set('category', item.name);
                    setParams(next, { replace: true });
                  }}
                >
                  {item.name}
                  <span className="count">{item.count}</span>
                </button>
              ))}
            </div>
          </div>

          {items.length === 0 ? (
            <div className="empty-hint pad">
              还没有视频。点右上角「生成动画」选知识库出题，或到「找全网视频」把网上的讲解收藏进来。
            </div>
          ) : (
            <div className="skill-grid video-grid">
              {items.map((item) => (
                <VideoCard
                  key={item.id}
                  video={item}
                  bases={bases}
                  onPlay={() => {
                    setFocusId(item.id);
                    setTab('feed');
                  }}
                  onAction={act}
                  onMessage={(kind, text) => setMessage({ kind, text })}
                />
              ))}
            </div>
          )}
        </section>
      )}

      {tab === 'search' && <WebSearchPanel bases={bases} categories={categoryNames} onMessage={(kind, text) => setMessage({ kind, text })} />}

      {tab === 'settings' && <GenerationSettings caps={caps} onReload={setCaps} onMessage={(kind, text) => setMessage({ kind, text })} />}

      {creating && (
        <CreateVideoModal
          bases={bases}
          categories={categoryNames}
          onClose={() => setCreating(false)}
          onCreated={(video) => {
            setCreating(false);
            setMessage({ kind: 'ok', text: `已提交「${video.title}」，生成进度可在视频库查看` });
            setTab('library');
            void load();
          }}
          onMessage={(kind, text) => setMessage({ kind, text })}
        />
      )}
    </div>
  );
}

const PAGE = 4;

function VideoFeed({
  bases,
  focusId,
  onMessage,
}: {
  bases: KnowledgeBase[];
  focusId: string;
  onMessage: (kind: 'ok' | 'error', text: string) => void;
}) {
  const [list, setList] = useState<VideoRecord[]>([]);
  const [index, setIndex] = useState(0);
  const [cursor, setCursor] = useState(0);
  const [done, setDone] = useState(false);
  const [notes, setNotes] = useState(0);
  const [showNotes, setShowNotes] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const counted = useRef('');

  const fetchPage = useCallback(async (next: number, append: boolean) => {
    const data = await api.get<{ items: VideoRecord[]; nextCursor: number }>(`/videos/feed?limit=${PAGE}&cursor=${next}`);
    setList((prev) => (append ? Array.from(new Map([...prev, ...data.items].map((v) => [v.id, v])).values()) : data.items));
    setCursor(data.nextCursor);
    if (data.nextCursor === -1) setDone(true);
    return data.items;
  }, []);

  useEffect(() => {
    void fetchPage(0, false).then((items) => {
      if (focusId) {
        const at = items.findIndex((item) => item.id === focusId);
        if (at >= 0) setIndex(at);
      }
    });
  }, [fetchPage, focusId]);

  useEffect(() => {
    if (!list.length || !focusId) return;
    const at = list.findIndex((item) => item.id === focusId);
    if (at >= 0) setIndex(at);
  }, [list, focusId]);

  const current = list[index];

  useEffect(() => {
    if (!current || counted.current === current.id) return;
    counted.current = current.id;
    api.post(`/videos/${current.id}/event`, { kind: 'play' }).catch(() => undefined);
    setShowNotes(false);
    void api
      .get<{ items: { id: string }[] }>(`/notes/for/video/${current.id}`)
      .then((data) => setNotes(data.items.length))
      .catch(() => setNotes(0));
  }, [current]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    el.load();
    void el.play().catch(() => undefined);
  }, [current?.id]);

  if (!list.length) {
    return (
      <div className="panel">
        <div className="empty-hint pad">
          播放列表还是空的。到「视频库」点「生成动画」做第一条，或在「找全网视频」里收藏网上的讲解视频；系统会把与你的知识库、错题薄弱点相关的排在前面。
        </div>
      </div>
    );
  }

  const next = () => {
    if (index + 1 < list.length) {
      setIndex((prev) => prev + 1);
      if (index + 2 >= list.length && !done) void fetchPage(cursor, true);
    } else if (!done) {
      void fetchPage(cursor, true).then((items) => items[0] && setIndex((prev) => prev + 1));
    } else {
      onMessage('ok', '已经刷到最后一条了');
    }
  };

  const isExternal = Boolean(current.externalUrl);

  return (
    <div className="video-feed">
      <div className="video-stage">
        {isExternal ? (
          <div className="external-card">
            <Icon name="globe" size={26} />
            <h3>{current.title}</h3>
            <p className="muted">{current.transcript || '这条视频来自网络，点击按钮在	new 标签页打开原始页面观看。'}</p>
            <a className="btn primary small" href={current.externalUrl} target="_blank" rel="noreferrer">
              <Icon name="arrow-up-right" size={13} /> 打开原始链接
            </a>
          </div>
        ) : (
          <video
            ref={videoRef}
            className="video-player"
            src={`/api/videos/${current.id}/stream`}
            poster={`/api/videos/${current.id}/cover`}
            playsInline
            controls
            autoPlay
            onEnded={next}
          />
        )}

        <div className="video-side">
          <button
            className={cx('side-btn', current.likeCount > 0 && 'used')}
            title="点赞（影响推荐排序）"
            onClick={() => {
              void api.post(`/videos/${current.id}/event`, { kind: 'like' }).then(() => {
                setList((prev) => prev.map((row) => (row.id === current.id ? { ...row, likeCount: row.likeCount + 1 } : row)));
                onMessage('ok', '已点赞，这类内容会更靠前');
              });
            }}
          >
            <Icon name="heart" size={18} />
            <span>{current.likeCount}</span>
          </button>
          <button className="side-btn" title="这条视频的笔记" onClick={() => setShowNotes((prev) => !prev)}>
            <Icon name="note" size={18} />
            <span>{notes}</span>
          </button>
          <button className="side-btn" title="下一条" onClick={next}>
            <Icon name="chevron" size={18} />
          </button>
        </div>
      </div>

      <div className="video-meta panel">
        <div className="video-meta-head">
          <h2>{current.title}</h2>
          <div className="skill-card-badges">
            <span className="skill-badge cat">{current.category}</span>
            {current.style && <span className="skill-badge">{STYLES.find((s) => s.key === current.style)?.label || current.style}</span>}
            {isExternal && <span className="skill-badge tools">网络</span>}
            <span className="skill-badge">{current.viewCount} 次播放</span>
          </div>
        </div>
        <p className="muted">
          {current.topic || '—'}
          {current.kbIds.length > 0 && ` · 关联知识库：${kbNames(bases, current.kbIds).join('、')}`}
        </p>
        {current.scenes.length > 0 && (
          <div className="scene-chips">
            {current.scenes.map((scene) => (
              <span key={scene.idx} className="tag-item" title={scene.narration}>
                {scene.idx + 1}. {scene.title || scene.caption.slice(0, 12)}
              </span>
            ))}
          </div>
        )}
        {!isExternal && current.transcript && (
          <details className="transcript">
            <summary>旁白文稿</summary>
            <p className="pre-wrap">{current.transcript}</p>
          </details>
        )}
        {!isExternal && (
          <div className="form-actions">
            <a className="btn ghost small" href={`/api/videos/${current.id}/caption`} download={`${current.id}.srt`}>
              <Icon name="download" size={13} /> 下载字幕
            </a>
          </div>
        )}
        {showNotes && (
          <LinkedNotes
            targetType="video"
            targetId={current.id}
            defaultTitle={current.title}
            defaultCategory="视频笔记"
            onCount={setNotes}
          />
        )}
      </div>
    </div>
  );
}

function VideoCard({
  video,
  bases,
  onPlay,
  onAction,
  onMessage,
}: {
  video: VideoRecord;
  bases: KnowledgeBase[];
  onPlay: () => void;
  onAction: (key: string, run: () => Promise<void>) => Promise<void>;
  onMessage: (kind: 'ok' | 'error', text: string) => void;
}) {
  const ready = video.status === 'ready';
  const working = !['ready', 'failed'].includes(video.status);
  return (
    <article className="skill-card video-card">
      <button className="video-cover" onClick={onPlay} disabled={!ready}>
        {ready && !video.externalUrl ? (
          <img src={`/api/videos/${video.id}/cover`} alt={video.title} loading="lazy" />
        ) : (
          <span className="video-cover-placeholder">
            <Icon name={video.externalUrl ? 'globe' : working ? 'refresh' : 'alert'} size={22} />
          </span>
        )}
        {ready && <span className="video-play-badge"><Icon name="play" size={14} /></span>}
        {video.durationMs > 0 && <span className="video-duration">{Math.round(video.durationMs / 1000)}s</span>}
        {working && (
          <span className="video-progress">
            <i style={{ width: `${video.progress}%` }} />
            <em>{video.stage || STATUS_LABEL[video.status]}</em>
          </span>
        )}
      </button>
      <div className="skill-card-title">
        <h3 title={video.title}>{video.title}</h3>
        <div className="skill-card-badges">
          <span className="skill-badge cat">{video.category}</span>
          <span className={cx('skill-badge', ready ? 'pdf' : video.status === 'failed' ? 'fail' : 'tools')}>
            {STATUS_LABEL[video.status]}
          </span>
          {video.kbIds.length > 0 && <span className="skill-badge">{kbNames(bases, video.kbIds)[0]}</span>}
          {video.hasAudio && <span className="skill-badge">配音</span>}
        </div>
      </div>
      <p className="skill-card-desc" title={video.topic || video.error}>
        {video.status === 'failed' ? video.error || '生成失败' : video.topic || `${video.scenes.length} 个分镜`}
      </p>
      <div className="mistake-meta">
        <span className="muted">{formatTime(video.createdAt)}</span>
        <span className="muted">{video.viewCount} 播放 · {video.likeCount} 赞</span>
      </div>
      <footer className="skill-card-actions">
        {ready ? (
          <button className="btn primary small" onClick={onPlay}>
            播放
          </button>
        ) : video.status === 'failed' ? (
          <button
            className="btn primary small"
            onClick={() =>
              void onAction(`${video.id}:retry`, async () => {
                await api.post(`/videos/${video.id}/retry`, {});
                onMessage('ok', '已重新排队生成');
              })
            }
          >
            重新生成
          </button>
        ) : (
          <span className="muted">{video.progress}% · {video.stage || STATUS_LABEL[video.status]}</span>
        )}
        {video.externalUrl && (
          <a className="btn ghost small" href={video.externalUrl} target="_blank" rel="noreferrer">
            <Icon name="arrow-up-right" size={13} /> 原站
          </a>
        )}
        <button
          className="btn danger-ghost small"
          onClick={() => {
            if (!window.confirm(`删除「${video.title}」？视频文件与字幕会一并删除。`)) return;
            void onAction(`${video.id}:del`, async () => {
              await api.del(`/videos/${video.id}`);
              onMessage('ok', '已删除');
            });
          }}
        >
          删除
        </button>
      </footer>
    </article>
  );
}

function WebSearchPanel({
  bases,
  categories,
  onMessage,
}: {
  bases: KnowledgeBase[];
  categories: string[];
  onMessage: (kind: 'ok' | 'error', text: string) => void;
}) {
  const [q, setQ] = useState('');
  const [items, setItems] = useState<VideoRecord[]>([]);
  const [busy, setBusy] = useState(false);
  const [warning, setWarning] = useState('');
  const [saved, setSaved] = useState<Record<string, boolean>>({});
  const [category, setCategory] = useState(categories[0] || '网络视频');
  const [kbId, setKbId] = useState('');

  const run = async () => {
    if (q.trim().length < 2) return;
    setBusy(true);
    setWarning('');
    try {
      const data = await api.get<{ items: VideoRecord[]; warning?: string }>(
        `/videos/search?q=${encodeURIComponent(q.trim().slice(0, 80))}&limit=10`,
      );
      setItems(data.items);
      setWarning(data.warning || (data.items.length ? '' : '没有搜到合适的内容，换个关键词试试'));
    } catch (err) {
      onMessage('error', err instanceof ApiError ? err.message : '搜索失败');
    } finally {
      setBusy(false);
    }
  };

  const save = async (item: VideoRecord) => {
    try {
      await api.post('/videos/external', {
        title: item.title,
        url: item.externalUrl,
        category,
        kbId: undefined,
        kbIds: kbId ? [kbId] : [],
        topic: item.topic || q,
        summary: item.transcript.slice(0, 600),
      });
      setSaved((prev) => ({ ...prev, [item.id]: true }));
      onMessage('ok', `已收藏进「${category}」播放列表`);
    } catch (err) {
      onMessage('error', err instanceof ApiError ? err.message : '收藏失败');
    }
  };

  return (
    <section className="panel">
      <header className="panel-head">
        <div>
          <h2>找全网讲解视频</h2>
          <span className="muted">按知识点或题型搜索，收藏后与自制动画一起进入推荐流；已在列表里的会自动标记</span>
        </div>
      </header>
      <div className="input-row">
        <input
          className="text-input"
          value={q}
          maxLength={80}
          placeholder="例如：三年级两位数乘法进位 讲解 / 鸡兔同笼 动画"
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void run()}
        />
        <button className="btn primary" onClick={() => void run()} disabled={busy || q.trim().length < 2}>
          <Icon name="search" size={14} /> {busy ? '搜索中…' : '搜索'}
        </button>
      </div>
      <div className="chip-row">
        <span className="muted">收藏到分类</span>
        {Array.from(new Set([...categories, '网络视频'])).map((name) => (
          <button key={name} className={cx('chip-btn', category === name && 'active')} onClick={() => setCategory(name)}>
            {name}
          </button>
        ))}
        <span className="muted">关联知识库</span>
        <KbChips single bases={bases} value={kbId ? [kbId] : []} onChange={(ids) => setKbId(ids[0] || '')} />
      </div>
      {warning && <div className="banner warn">{warning}</div>}
      {items.length > 0 && (
        <div className="plain-list">
          {items.map((item) => (
            <div key={item.id} className="data-row">
              <div className="data-title">
                <a href={item.externalUrl} target="_blank" rel="noreferrer">
                  {item.title}
                </a>
                <span className="muted">{item.transcript.slice(0, 90) || item.externalUrl}</span>
              </div>
              <button className="btn ghost small" onClick={() => void save(item)} disabled={saved[item.id] || item.source === 'external' && saved[item.id]}>
                {saved[item.id] ? '已收藏' : <><Icon name="plus" size={13} /> 收藏</>}
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function GenerationSettings({
  caps,
  onReload,
  onMessage,
}: {
  caps: VideoCapabilities | null;
  onReload: (caps: VideoCapabilities) => void;
  onMessage: (kind: 'ok' | 'error', text: string) => void;
}) {
  const [settings, setSettings] = useState<VideoSettings | null>(caps?.settings ?? null);
  const [providers, setProviders] = useState<ProviderOption[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (caps?.settings) setSettings(caps.settings);
  }, [caps]);

  useEffect(() => {
    api.get<{ items: ProviderOption[] }>('/settings/provider-options').then((data) => setProviders(data.items)).catch(() => setProviders([]));
  }, []);

  if (!settings) return <div className="panel"><div className="empty-hint pad">正在读取生成设置…</div></div>;

  const save = async () => {
    setBusy(true);
    try {
      const data = await api.put<{ settings: VideoSettings }>('/videos/settings', settings);
      setSettings(data.settings);
      onReload({ ...(caps as VideoCapabilities), settings: data.settings, tts: data.settings.ttsProviderId ? (caps?.tts ?? { configured: false, reason: '', providerName: '', model: '', voice: '' }) : caps?.tts } as VideoCapabilities);
      onMessage('ok', '视频生成设置已保存（下一次生成生效）');
    } catch (err) {
      onMessage('error', err instanceof ApiError ? err.message : '保存失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="panel">
      <header className="panel-head">
        <div>
          <h2>动画生成设置</h2>
          <span className="muted">画面比例、分镜数量、配音服务与背景音乐音量；背景音乐默认压得很低，不盖过人声</span>
        </div>
      </header>
      <div className="form-grid">
        <label className="field">
          <span>画面比例</span>
          <div className="chip-row">
            {(['9:16', '1:1', '16:9'] as VideoSettings['aspect'][]).map((item) => (
              <button key={item} type="button" className={cx('chip-btn', settings.aspect === item && 'active')} onClick={() => setSettings({ ...settings, aspect: item })}>
                {item === '9:16' ? '竖屏 9:16' : item === '1:1' ? '方形 1:1' : '横屏 16:9'}
              </button>
            ))}
          </div>
        </label>
        <label className="field">
          <span>分镜数量（{settings.sceneCount}）</span>
          <input type="range" min={2} max={12} value={settings.sceneCount} onChange={(e) => setSettings({ ...settings, sceneCount: Number(e.target.value) })} />
        </label>
        <label className="field">
          <span>每个分镜最短秒数（{settings.sceneSeconds}）</span>
          <input type="range" min={2} max={12} value={settings.sceneSeconds} onChange={(e) => setSettings({ ...settings, sceneSeconds: Number(e.target.value) })} />
          <em>实际时长跟着解说走：每句话念完还会停 3 秒，给孩子理解的时间。</em>
        </label>
        <label className="field">
          <span>单次最长时长（{settings.maxMinutes} 分钟）</span>
          <input type="range" min={1} max={30} value={settings.maxMinutes} onChange={(e) => setSettings({ ...settings, maxMinutes: Number(e.target.value) })} />
        </label>
        <label className="field">
          <span>配音服务</span>
          <select value={settings.ttsProviderId} onChange={(e) => setSettings({ ...settings, ttsProviderId: e.target.value })}>
            <option value="">不配音（只出画面 + 字幕）</option>
            {providers.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
          <em>需支持 OpenAI 兼容的 /audio/speech；没有就把「配音服务」留空。</em>
        </label>
        <label className="field">
          <span>TTS 模型名</span>
          <input value={settings.ttsModel} maxLength={120} placeholder="tts-1 / cosyvoice-v1" onChange={(e) => setSettings({ ...settings, ttsModel: e.target.value })} />
        </label>
        <label className="field">
          <span>音色</span>
          <input value={settings.ttsVoice} maxLength={60} placeholder="alloy / cherry" onChange={(e) => setSettings({ ...settings, ttsVoice: e.target.value })} />
        </label>
        <label className="field">
          <span>语速（{settings.ttsSpeed.toFixed(1)}）</span>
          <input type="range" min={0.5} max={2} step={0.1} value={settings.ttsSpeed} onChange={(e) => setSettings({ ...settings, ttsSpeed: Number(e.target.value) })} />
        </label>
        <label className="check-row">
          <input type="checkbox" checked={settings.bgmEnabled} onChange={(e) => setSettings({ ...settings, bgmEnabled: e.target.checked })} />
          <span>叠加背景音乐（淡入淡出）</span>
        </label>
        <label className="field">
          <span>背景音乐音量（{Math.round(settings.bgmVolume * 100)}%）</span>
          <input type="range" min={0} max={0.6} step={0.02} value={settings.bgmVolume} onChange={(e) => setSettings({ ...settings, bgmVolume: Number(e.target.value) })} />
          <em>建议 10%~20%，超过 60% 会盖过讲解。</em>
        </label>
        <label className="check-row">
          <input type="checkbox" checked={settings.burnCaptions} onChange={(e) => setSettings({ ...settings, burnCaptions: e.target.checked })} />
          <span>把字幕烧进画面</span>
        </label>
        <div className="form-actions span-2">
          <button className="btn primary" onClick={() => void save()} disabled={busy}>
            {busy ? '保存中…' : '保存生成设置'}
          </button>
          {caps && (
            <span className="muted">
              ffmpeg：{caps.ffmpeg.available ? '可用' : '不可用'} · 文生图：{caps.illustration.configured ? '已配置' : '未配置'} · 配音：
              {caps.tts.configured ? `${caps.tts.providerName}/${caps.tts.model}` : '未配置'}
            </span>
          )}
        </div>
      </div>
    </section>
  );
}

function CreateVideoModal({
  bases,
  categories,
  onClose,
  onCreated,
  onMessage,
}: {
  bases: KnowledgeBase[];
  categories: string[];
  onClose: () => void;
  onCreated: (video: VideoRecord) => void;
  onMessage: (kind: 'ok' | 'error', text: string) => void;
}) {
  const [form, setForm] = useState({
    kbIds: [] as string[],
    topic: '',
    title: '',
    category: '知识动画',
    style: 'anime',
    sceneCount: 0,
    useMistakes: false,
    material: '',
    model: '',
  });
  const [providers, setProviders] = useState<ProviderOption[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.get<{ items: ProviderOption[] }>('/settings/provider-options').then((data) => setProviders(data.items)).catch(() => setProviders([]));
  }, []);

  const submit = async () => {
    if (!form.topic.trim() && !form.material.trim()) {
      onMessage('error', '请填写要讲的主题，或粘贴讲解素材');
      return;
    }
    setBusy(true);
    try {
      const data = await api.post<{ video: VideoRecord }>('/videos', {
        kbIds: form.kbIds,
        topic: form.topic,
        title: form.title || undefined,
        category: form.category || undefined,
        style: form.style,
        sceneCount: form.sceneCount || undefined,
        useMistakes: form.useMistakes || undefined,
        material: form.material || undefined,
        model: form.model || undefined,
      });
      onCreated(data.video);
    } catch (err) {
      onMessage('error', err instanceof ApiError ? err.message : '提交失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      title={
        <>
          <h2 style={{ margin: 0 }}>生成知识动画</h2>
          <span className="muted">模型先写分镜脚本，再逐镜出图、配音，最后合成竖屏视频（约 1~4 分钟）</span>
        </>
      }
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>
            取消
          </button>
          <button className="btn primary" onClick={() => void submit()} disabled={busy}>
            {busy ? '提交中…' : '开始生成'}
          </button>
        </>
      }
    >
      <div className="form-grid">
        <label className="field span-2">
          <span>取材的知识库（最多 4 个）</span>
          <KbChips bases={bases} max={4} value={form.kbIds} onChange={(kbIds) => setForm({ ...form, kbIds })} />
        </label>
        <label className="field span-2">
          <span>主题 *</span>
          <input value={form.topic} maxLength={200} placeholder="例如：分数乘法的意义与应用" onChange={(e) => setForm({ ...form, topic: e.target.value })} />
        </label>
        <label className="field">
          <span>标题（可选）</span>
          <input value={form.title} maxLength={80} placeholder="留空由模型起标题" onChange={(e) => setForm({ ...form, title: e.target.value })} />
        </label>
        <label className="field">
          <span>分类</span>
          <input list="video-category-options" value={form.category} maxLength={24} onChange={(e) => setForm({ ...form, category: e.target.value })} />
          <datalist id="video-category-options">
            {Array.from(new Set([...categories, '知识动画', '错题讲解', '知识拓展', '网络视频'])).map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
        </label>
        <label className="field span-2">
          <span>画面风格</span>
          <div className="chip-row">
            {STYLES.map((item) => (
              <button
                key={item.key}
                type="button"
                className={cx('chip-btn', form.style === item.key && 'active')}
                title={item.hint}
                onClick={() => setForm({ ...form, style: item.key })}
              >
                {item.label}
              </button>
            ))}
          </div>
        </label>
        <label className="field">
          <span>分镜数（0=按全局设置）</span>
          <input type="number" min={0} max={12} value={form.sceneCount} onChange={(e) => setForm({ ...form, sceneCount: Number(e.target.value) })} />
        </label>
        <label className="field">
          <span>出题模型</span>
          <select value={form.model} onChange={(e) => setForm({ ...form, model: e.target.value })}>
            <option value="">默认服务</option>
            {providers.map((item) => (
              <option key={item.id} value={item.chatModel}>
                {item.name} · {item.chatModel}
              </option>
            ))}
          </select>
        </label>
        <label className="check-row span-2">
          <input type="checkbox" checked={form.useMistakes} onChange={(e) => setForm({ ...form, useMistakes: e.target.checked })} />
          <span>结合错题本的薄弱点来讲（推荐做「错题讲解」时勾选）</span>
        </label>
        <label className="field span-2">
          <span>额外素材（可选：把讲义、题目原文粘进来，旁白会直接使用）</span>
          <textarea rows={5} value={form.material} maxLength={20000} onChange={(e) => setForm({ ...form, material: e.target.value })} />
        </label>
      </div>
    </Sheet>
  );
}
