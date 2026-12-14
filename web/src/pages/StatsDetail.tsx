import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  api,
  ApiError,
  type StatsChunkItem,
  type StatsConversationItem,
  type StatsMessageItem,
} from '../api';
import { Icon } from '../components/Icon';
import { cx, formatNumber, formatTime } from '../utils';

type Kind = 'conversations' | 'messages' | 'chunks';

const META: Record<Kind, { title: string; desc: string }> = {
  conversations: {
    title: '全部会话',
    desc: '按最近更新时间排列，点击标题进入对应会话。',
  },
  messages: {
    title: '消息明细',
    desc: '最近 100 条消息，可按关键词搜索内容，点击会话标题进入对话。',
  },
  chunks: {
    title: '知识片段',
    desc: '知识库中的分块内容，点击条目可展开完整预览。',
  },
};

function useDebouncedValue<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

export default function StatsDetail() {
  const { pathname } = useLocation();
  const kind: Kind = pathname.endsWith('/messages')
    ? 'messages'
    : pathname.endsWith('/chunks')
      ? 'chunks'
      : 'conversations';
  const meta = META[kind];

  return (
    <div className="page stats-page">
      <header className="page-head">
        <div>
          <Link to="/" className="back-link">
            ← 返回概览
          </Link>
          <h1>{meta.title}</h1>
          <p>{meta.desc}</p>
        </div>
      </header>

      {kind === 'conversations' && <ConversationsPanel />}
      {kind === 'messages' && <MessagesPanel />}
      {kind === 'chunks' && <ChunksPanel />}
    </div>
  );
}

function ConversationsPanel() {
  const [items, setItems] = useState<StatsConversationItem[]>([]);
  const [keyword, setKeyword] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const navigate = useNavigate();

  useEffect(() => {
    let alive = true;
    api
      .get<{ items: StatsConversationItem[] }>('/stats/conversations')
      .then((data) => {
        if (alive) setItems(data.items);
      })
      .catch((err) => {
        if (alive) setError(err instanceof ApiError ? err.message : '加载会话列表失败');
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const filtered = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    if (!kw) return items;
    return items.filter((item) => item.title.toLowerCase().includes(kw));
  }, [items, keyword]);

  return (
    <section className="panel">
      {error && (
        <div className="banner error">
          <Icon name="alert" size={16} />
          <span>{error}</span>
        </div>
      )}
      <div className="stats-toolbar">
        <div className="search-box stats-search">
          <Icon name="search" size={15} />
          <input
            placeholder="搜索会话标题"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
          />
        </div>
        <span className="muted">共 {filtered.length} 个会话</span>
      </div>

      {loading ? (
        <div className="empty-hint">加载中…</div>
      ) : filtered.length === 0 ? (
        <div className="empty-hint">
          {keyword.trim() ? '没有匹配的会话。' : '还没有会话。'}
        </div>
      ) : (
        <div className="data-table">
          <div className="data-row data-head">
            <span>会话标题</span>
            <span>消息数</span>
            <span>Token</span>
            <span className="hide-sm">更新时间</span>
          </div>
          {filtered.map((item) => (
            <div className="data-row" key={item.id}>
              <span className="data-title">
                <button
                  className="data-link"
                  title={item.title}
                  onClick={() => navigate(`/chat/${item.id}`)}
                >
                  {item.title}
                </button>
              </span>
              <span className="muted">{formatNumber(item.messageCount)}</span>
              <span className="muted">{formatNumber(item.tokens)}</span>
              <span className="muted hide-sm">{formatTime(item.updatedAt)}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function MessagesPanel() {
  const [items, setItems] = useState<StatsMessageItem[]>([]);
  const [keyword, setKeyword] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const debounced = useDebouncedValue(keyword, 300);
  const navigate = useNavigate();

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError('');
    const kw = debounced.trim();
    const query = kw
      ? `?keyword=${encodeURIComponent(kw)}&limit=100`
      : '?limit=100';
    api
      .get<{ items: StatsMessageItem[] }>(`/stats/messages${query}`)
      .then((data) => {
        if (alive) setItems(data.items);
      })
      .catch((err) => {
        if (alive) setError(err instanceof ApiError ? err.message : '加载消息失败');
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [debounced]);

  return (
    <section className="panel">
      {error && (
        <div className="banner error">
          <Icon name="alert" size={16} />
          <span>{error}</span>
        </div>
      )}
      <div className="stats-toolbar">
        <div className="search-box stats-search">
          <Icon name="search" size={15} />
          <input
            placeholder="搜索消息内容，例如：部署"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
          />
        </div>
        <span className="muted">共 {items.length} 条</span>
      </div>

      {loading && items.length === 0 ? (
        <div className="empty-hint">加载中…</div>
      ) : items.length === 0 ? (
        <div className="empty-hint">
          {keyword.trim() ? '没有匹配的消息。' : '还没有消息。'}
        </div>
      ) : (
        <div className="stat-list">
          {items.map((item) => (
            <div className="message-stat" key={item.id}>
              <div className="message-stat-head">
                <span className={cx('role-badge', item.role)}>
                  {item.role === 'user' ? '用户' : item.role === 'assistant' ? '助手' : '系统'}
                </span>
                <button
                  className="data-link"
                  onClick={() => navigate(`/chat/${item.conversationId}`)}
                >
                  {item.conversationTitle}
                </button>
                <span className="message-stat-time">{formatTime(item.createdAt)}</span>
              </div>
              <div className="message-stat-content">{item.content || '（空消息）'}</div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function ChunksPanel() {
  const [items, setItems] = useState<StatsChunkItem[]>([]);
  const [keyword, setKeyword] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [expanded, setExpanded] = useState<string[]>([]);
  const debounced = useDebouncedValue(keyword, 300);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError('');
    const kw = debounced.trim();
    const query = kw
      ? `?keyword=${encodeURIComponent(kw)}&limit=100`
      : '?limit=100';
    api
      .get<{ items: StatsChunkItem[] }>(`/stats/chunks${query}`)
      .then((data) => {
        if (alive) setItems(data.items);
      })
      .catch((err) => {
        if (alive) setError(err instanceof ApiError ? err.message : '加载知识片段失败');
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [debounced]);

  const toggle = (chunkId: string) => {
    setExpanded((prev) =>
      prev.includes(chunkId) ? prev.filter((id) => id !== chunkId) : [...prev, chunkId],
    );
  };

  return (
    <section className="panel">
      {error && (
        <div className="banner error">
          <Icon name="alert" size={16} />
          <span>{error}</span>
        </div>
      )}
      <div className="stats-toolbar">
        <div className="search-box stats-search">
          <Icon name="search" size={15} />
          <input
            placeholder="搜索片段内容或文档名"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
          />
        </div>
        <span className="muted">共 {items.length} 段</span>
      </div>

      {loading && items.length === 0 ? (
        <div className="empty-hint">加载中…</div>
      ) : items.length === 0 ? (
        <div className="empty-hint">
          {keyword.trim() ? '没有匹配的知识片段。' : '还没有知识片段。'}
        </div>
      ) : (
        <div className="stat-list">
          {items.map((item) => {
            const open = expanded.includes(item.id);
            return (
              <button
                key={item.id}
                className={cx('chunk-stat', open && 'expanded')}
                onClick={() => toggle(item.id)}
                title={open ? '收起预览' : '展开预览'}
              >
                <div className="chunk-stat-head">
                  <span className="chunk-stat-doc">
                    <Icon name="file" size={14} /> {item.docTitle}
                  </span>
                  <span className="tag-item">{item.kbName}</span>
                  <span className="muted">
                    第 {item.idx + 1} 段 · {item.chars} 字
                  </span>
                  <span className="muted chunk-stat-time">{formatTime(item.createdAt)}</span>
                </div>
                <p className="chunk-stat-preview">{item.preview || '（空片段）'}</p>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}
