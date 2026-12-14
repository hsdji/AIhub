import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  kidsApi,
  PAGE_STATUS_LABEL,
  type DocPage,
  type DocPagesData,
  type PageStatus,
} from './api';
import { KidsHead, Toast, useKidsBody } from './ui';

/**
 * 源资料预览：翻一页、标一页。
 * 目录认不出来时，家长在这里把「学到哪儿」标在页上；出题范围就取学习中 + 已学完的页。
 * 页图按需生成（PDF 逐页转图），生成进度、解析中、骨架屏都有明确加载态。
 */

const STATUS_PILL: Record<PageStatus, string> = {
  todo: '',
  now: 'now',
  done: 'done',
};

function nowPagesText(pages: DocPage[]): string {
  const nos = pages.filter((page) => page.status === 'now').map((page) => page.pageNo);
  if (!nos.length) return '还没标「学习中」';
  if (nos.length <= 8) return `学习中：第 ${nos.join('、')} 页`;
  return `学习中有 ${nos.length} 页（第 ${nos.slice(0, 6).join('、')}…）`;
}

function PageThumb({
  docId,
  page,
  onImage,
}: {
  docId: string;
  page: DocPage;
  onImage: (pageNo: number, state: 'ok' | 'err') => void;
}) {
  return (
    <div className={`kd-pg-thumb ${page.status === 'done' ? 'done' : ''}`}>
      {page.hasImage ? (
        <img
          src={kidsApi.pageImageUrl(docId, page.pageNo)}
          alt={`第 ${page.pageNo} 页`}
          onLoad={() => onImage(page.pageNo, 'ok')}
          onError={() => onImage(page.pageNo, 'err')}
        />
      ) : (
        <div className="kd-pg-paper" aria-hidden>
          <i />
          <i />
          <i />
          <i />
          <b>P{page.pageNo}</b>
        </div>
      )}
    </div>
  );
}

function SkeletonCards({ count = 3 }: { count?: number }) {
  return (
    <>
      {Array.from({ length: count }, (_, index) => (
        <div className="kd-sk-card" key={index}>
          <div className="kd-sk-thumb" />
          <div className="kd-sk-lines">
            <i />
            <i />
            <i />
          </div>
        </div>
      ))}
    </>
  );
}

export default function SourcePages() {
  useKidsBody(true);
  const { childId = '', docId = '' } = useParams();
  const navigate = useNavigate();

  const [data, setData] = useState<DocPagesData | null>(null);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [savingPage, setSavingPage] = useState<number | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [imgState, setImgState] = useState<Record<number, 'ok' | 'err'>>({});
  const pollRef = useRef<number | null>(null);

  const flash = (text: string) => {
    setToast(text);
    window.setTimeout(() => setToast(''), 2400);
  };

  const load = async () => {
    try {
      const next = await kidsApi.docPages(docId);
      setData(next);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '这份材料的分页打不开');
    }
  };

  useEffect(() => {
    setData(null);
    setImgState({});
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docId]);

  // 材料还在解析时轮询：解析完成页就自动出现，不用家长手动刷新
  useEffect(() => {
    const processing = data?.document.status === 'pending' || data?.document.status === 'indexing';
    if (!processing) {
      if (pollRef.current) {
        window.clearInterval(pollRef.current);
        pollRef.current = null;
      }
      return;
    }
    if (!pollRef.current) {
      pollRef.current = window.setInterval(() => void load(), 2500);
    }
    return () => {
      if (pollRef.current) {
        window.clearInterval(pollRef.current);
        pollRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.document.status, docId]);

  const imagePages = useMemo(() => (data?.pages || []).filter((page) => page.hasImage), [data]);
  const imageDone = imagePages.filter((page) => imgState[page.pageNo]).length;
  const imageFailed = imagePages.filter((page) => imgState[page.pageNo] === 'err').length;
  const imageLoading = imagePages.length > imageDone;

  const markImage = (pageNo: number, state: 'ok' | 'err') => {
    setImgState((prev) => (prev[pageNo] ? prev : { ...prev, [pageNo]: state }));
  };

  const pages = data?.pages || [];
  const summary = data?.summary;
  const nowPages = pages.filter((page) => page.status === 'now');
  const maxNow = nowPages.length ? Math.max(...nowPages.map((page) => page.pageNo)) : 0;

  const toggle = async (page: DocPage, target: Exclude<PageStatus, 'todo'>) => {
    if (savingPage === page.pageNo || bulkBusy) return;
    const next: PageStatus = page.status === target ? 'todo' : target;
    setSavingPage(page.pageNo);
    try {
      const result = await kidsApi.setPageStatus(docId, page.pageNo, next);
      setData((prev) =>
        prev
          ? {
              ...prev,
              pages: prev.pages.map((item) =>
                item.pageNo === page.pageNo
                  ? { ...item, ...(result.page || {}), status: next }
                  : item,
              ),
              summary: result.summary,
            }
          : prev,
      );
      if (next === 'todo') flash(`第 ${page.pageNo} 页取消「${PAGE_STATUS_LABEL[page.status]}」`);
      else flash(`第 ${page.pageNo} 页标为「${PAGE_STATUS_LABEL[next]}」，其他页不变`);
    } catch (err) {
      flash(err instanceof Error ? err.message : '没保存成功，再点一次');
    } finally {
      setSavingPage(null);
    }
  };

  const bulkDone = async () => {
    if (!maxNow || bulkBusy) return;
    setBulkBusy(true);
    try {
      const result = await kidsApi.bulkMarkPages(docId, maxNow, 'done');
      await load();
      flash(
        result.changed
          ? `第 1 ~ ${maxNow} 页里补标了 ${result.changed} 页「已学完」，已经标过的不动`
          : `第 1 ~ ${maxNow} 页都已经标过了`,
      );
    } catch (err) {
      flash(err instanceof Error ? err.message : '批量标没成功');
    } finally {
      setBulkBusy(false);
    }
  };

  if (!data) {
    return (
      <div className="kd-root">
        <div className="kd-page">
          <KidsHead title="源资料预览" onBack={() => navigate(-1)} />
          {error ? (
            <div className="kd-error">{error}</div>
          ) : (
            <div className="kd-src-body">
              <div className="kd-load-note">
                <span className="kd-spin" aria-hidden />
                <div>
                  正在打开这份材料的分页…
                  <small>PDF 会逐页转成预览图，页数多时先看正文也能标</small>
                </div>
              </div>
              <SkeletonCards />
            </div>
          )}
        </div>
      </div>
    );
  }

  const doc = data.document;
  const processing = doc.status === 'pending' || doc.status === 'indexing';
  const isPdf = doc.sourceName.toLowerCase().endsWith('.pdf');

  return (
    <div className="kd-root">
      <div className="kd-page">
        <KidsHead
          title="源资料预览"
          onBack={() => navigate(-1)}
          right={<span className="kd-chip">{doc.pageCount ? `${doc.pageCount} 页` : '逐页打标'}</span>}
        />

        <div className="kd-src-body">
          <div className="kd-src-mat">
            <b>{doc.title}</b>
            <small>
              {doc.sourceName || '粘贴的文字'}
              {doc.pageCount ? ` · ${doc.pageCount} 页` : ''} · 翻一页标一页，出题就按标过的页来
            </small>
          </div>

          {data.note && <div className="kd-note warn">{data.note}</div>}
          {processing && (
            <div className="kd-load-note">
              <span className="kd-spin" aria-hidden />
              <div>
                材料还在解析，解析完这里会自动出现每一页…
                <small>不用刷新页面，先把要标的内容看一遍就行</small>
              </div>
            </div>
          )}

          {summary && summary.total > 0 && (
            <div className="kd-progress-card">
              <div className="row1">
                <b>
                  已学完 <span>{summary.done}</span> / {summary.total} 页
                </b>
                <span className="now-text">{nowPagesText(pages)}</span>
              </div>
              <div className="kd-bar">
                <i style={{ width: `${Math.round((summary.done / Math.max(summary.total, 1)) * 100)}%` }} />
              </div>
              <div className="kd-pg-meta">
                学习中 {summary.now} 页 · 未学习 {summary.todo} 页
                {summary.low > 0 ? ` · 识别不清 ${summary.low} 页（出题会跳过）` : ''}
              </div>
              {maxNow > 0 && (
                <button className="kd-bulk" disabled={bulkBusy} onClick={() => void bulkDone()}>
                  {bulkBusy ? '正在补标…' : `第 ${maxNow} 页及以前都标「已学完」`}
                </button>
              )}
            </div>
          )}

          {imageLoading && isPdf && (
            <div className="kd-load-note">
              <span className="kd-spin" aria-hidden />
              <div>
                正在把扫描页逐页转成预览图：{imageDone} / {imagePages.length} 页
                <small>转好的页会直接显示，正文摘要和打标不用等它</small>
              </div>
            </div>
          )}
          {!imageLoading && imageFailed > 0 && (
            <div className="kd-note warn">
              有 {imageFailed} 页预览图没生成（服务器可能缺少 PDF 转图组件），不影响看正文摘要和标进度。
            </div>
          )}

          {pages.length === 0 ? (
            processing ? (
              <SkeletonCards />
            ) : (
              <div className="kd-empty">
                {doc.status === 'failed'
                  ? doc.error || '这份材料解析失败，暂时没有可预览的正文。回资料库重新上传一次试试。'
                  : '这份材料还没有可预览的分页。'}
              </div>
            )
          ) : (
            <div className="kd-pg-list">
              {pages.map((page) => (
                <div className={`kd-pg-card ${STATUS_PILL[page.status]}`} key={page.pageNo}>
                  <PageThumb docId={docId} page={page} onImage={markImage} />
                  <div className="kd-pg-info">
                    <div className="kd-pg-top">
                      <b>第 {page.pageNo} 页</b>
                      {page.quality === 'low' && <span className="kd-tag err">识别不清</span>}
                      <span className={`kd-pg-pill ${STATUS_PILL[page.status]}`}>
                        {PAGE_STATUS_LABEL[page.status]}
                      </span>
                    </div>
                    <p className="kd-pg-text">
                      {page.textPreview || (page.chars ? '这页没识别出可读的文字' : '这页是空的（可能没有字）')}
                    </p>
                    <div className="kd-pg-ops">
                      <button
                        className={page.status === 'now' ? 'on' : ''}
                        disabled={savingPage === page.pageNo || bulkBusy}
                        onClick={() => void toggle(page, 'now')}
                      >
                        {savingPage === page.pageNo ? '保存中…' : '学习中'}
                      </button>
                      <button
                        className={page.status === 'done' ? 'done' : ''}
                        disabled={savingPage === page.pageNo || bulkBusy}
                        onClick={() => void toggle(page, 'done')}
                      >
                        {savingPage === page.pageNo ? '保存中…' : '已学完'}
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="kd-src-foot">
            出题范围 = 已学完 + 学习中的页；未学习的页不参与。可以多页同时「学习中」，再点一次同一个按钮就取消；
            识别不清的页出题时会跳过，并在练习前提示。
          </div>

          <div className="kd-src-cta">
            <button className="kd-btn ghost" onClick={() => navigate(`/child/${childId}/library`)}>
              回资料库
            </button>
            <button className="kd-btn sun" onClick={() => navigate(`/child/${childId}/practice-center`)}>
              按页进度去出题
            </button>
          </div>
        </div>
      </div>
      <Toast text={toast} />
    </div>
  );
}
