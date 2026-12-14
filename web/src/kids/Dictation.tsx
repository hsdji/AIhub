import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { kidsApi, type DictList, type DictationData } from './api';
import { KidsHead, Sheet, Toast, useKidsBody } from './ui';

function canSpeak() {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

function speakWord(text: string, subject: string) {
  if (!canSpeak()) return false;
  window.speechSynthesis.cancel();
  const utter = new SpeechSynthesisUtterance(text);
  utter.lang = subject === '英语' ? 'en-US' : 'zh-CN';
  utter.rate = subject === '英语' ? 0.8 : 0.85;
  window.speechSynthesis.speak(utter);
  return true;
}

interface Judged {
  word: string;
  ok: boolean;
}

export default function Dictation() {
  useKidsBody();
  const { childId = '' } = useParams();
  const navigate = useNavigate();
  const [data, setData] = useState<DictationData | null>(null);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [addOpen, setAddOpen] = useState(false);
  const [form, setForm] = useState({ subject: '语文', title: '', words: '' });
  const [saving, setSaving] = useState(false);

  const [runList, setRunList] = useState<DictList | null>(null);
  const [idx, setIdx] = useState(0);
  const [judged, setJudged] = useState<Judged[]>([]);
  const [phase, setPhase] = useState<'listen' | 'judge' | 'done'>('listen');
  const [speechOk, setSpeechOk] = useState(true);
  const savedRef = useRef(false);
  const [againKey, setAgainKey] = useState(0);

  const flash = (text: string) => {
    setToast(text);
    window.setTimeout(() => setToast(''), 2200);
  };

  const load = async () => {
    try {
      const result = await kidsApi.dictation(childId);
      setData(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载听写词表失败');
    }
  };

  useEffect(() => {
    setSpeechOk(canSpeak());
    void load();
    return () => {
      if (canSpeak()) window.speechSynthesis.cancel();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [childId]);

  const start = (list: DictList) => {
    setRunList(list);
    setIdx(0);
    setJudged([]);
    setPhase('listen');
    savedRef.current = false;
    setAgainKey((key) => key + 1);
    if (!speakWord(list.words[0] || '', list.subject)) setSpeechOk(false);
  };

  const replay = () => {
    if (!runList) return;
    if (!speakWord(runList.words[idx] || '', runList.subject)) {
      setSpeechOk(false);
      flash('这个浏览器不能朗读，可以请家长读，或看提示');
    }
  };

  const doneWriting = () => {
    if (!runList) return;
    setPhase('judge');
  };

  const judge = (ok: boolean) => {
    if (!runList) return;
    const word = runList.words[idx];
    const nextJudged = [...judged, { word, ok }];
    setJudged(nextJudged);
    if (idx + 1 >= runList.words.length) {
      setPhase('done');
      void finish(runList, nextJudged);
      return;
    }
    setIdx(idx + 1);
    setPhase('listen');
    speakWord(runList.words[idx + 1], runList.subject);
  };

  const finish = async (list: DictList, results: Judged[]) => {
    if (savedRef.current) return;
    savedRef.current = true;
    const right = results.filter((item) => item.ok).length;
    const wrong = results.filter((item) => !item.ok).map((item) => item.word);
    try {
      await kidsApi.saveDictation(childId, {
        listId: list.id,
        title: `${list.title} · 听写`,
        subject: list.subject,
        total: results.length,
        rightCount: right,
        wrongWords: wrong,
      });
      await load();
    } catch (err) {
      flash(err instanceof Error ? err.message : '听写记录没保存上');
    }
  };

  const again = () => {
    if (!runList) return;
    setIdx(0);
    setJudged([]);
    setPhase('listen');
    savedRef.current = false;
    setAgainKey((key) => key + 1);
    speakWord(runList.words[0], runList.subject);
  };

  const leave = () => {
    if (canSpeak()) window.speechSynthesis.cancel();
    setRunList(null);
  };

  const createList = async () => {
    if (!form.title.trim() || !form.words.trim()) return;
    setSaving(true);
    try {
      await kidsApi.createDictList(childId, {
        subject: form.subject,
        title: form.title.trim(),
        words: form.words,
      });
      setAddOpen(false);
      setForm({ subject: form.subject, title: '', words: '' });
      await load();
      flash('词表已保存');
    } catch (err) {
      flash(err instanceof Error ? err.message : '保存词表失败');
    } finally {
      setSaving(false);
    }
  };

  const removeList = async (list: DictList) => {
    if (!window.confirm(`删除词表《${list.title}》？`)) return;
    try {
      await kidsApi.deleteDictList(childId, list.id);
      await load();
      flash('已删除');
    } catch (err) {
      flash(err instanceof Error ? err.message : '删除失败');
    }
  };

  const word = runList?.words[idx] || '';
  const rightCount = judged.filter((item) => item.ok).length;
  const wrongWords = judged.filter((item) => !item.ok).map((item) => item.word);

  return (
    <div className="kd-root">
      <div className="kd-phone-wrap">
        <div className="kd-phone">
          <div className="kd-phone-body">
            <KidsHead
              title="背一背 · 听写"
              onBack={() => (runList ? leave() : navigate(`/child/${childId}`))}
              right={runList ? <span className="kd-chip">{runList.subject}</span> : undefined}
            />

            {error && <div className="kd-error">{error}</div>}

            {!runList ? (
              <>
                {!data ? (
                  <div className="kd-loading">正在打开听写…</div>
                ) : (
                  <>
                    {!data.lists.length && (
                      <div className="kd-empty" style={{ marginTop: 10 }}>
                        <b>还没有听写词表</b>
                        <p>让家长粘贴一小组词，一行一个；孩子听音写字，写完自己对。</p>
                      </div>
                    )}
                    {data.lists.map((list) => (
                      <div className="kd-dict-card" key={list.id}>
                        <div className="kd-dict-top">
                          <span className="kd-chip">{list.subject}</span>
                          <span className="kd-hint">{list.words.length} 个词</span>
                        </div>
                        <div className="kd-dict-title">{list.title}</div>
                        <div className="kd-dict-preview">{list.words.slice(0, 6).join(' · ')}</div>
                        <div className="kd-dict-actions">
                          <button className="kd-btn sun" onClick={() => start(list)}>
                            开始听写
                          </button>
                          <button className="kd-icon-btn" title="删除词表" onClick={() => void removeList(list)}>
                            ✕
                          </button>
                        </div>
                      </div>
                    ))}
                    <button className="kd-add-box" style={{ marginTop: 12 }} onClick={() => setAddOpen(true)}>
                      <b>＋ 新建词表</b>
                      <small>家长把这一课的生字词粘进来</small>
                    </button>

                    {data.sessions.length > 0 && (
                      <div style={{ marginTop: 18 }}>
                        <div className="kd-group-head">
                          <h4>最近的听写</h4>
                          <span>{data.sessions.length} 次</span>
                        </div>
                        {data.sessions.map((session) => (
                          <div className="kd-session-row" key={session.id}>
                            <div className="body">
                              <b>{session.title}</b>
                              <small>
                                {session.createdAt.slice(5, 16).replace('-', '/')} · 对 {session.rightCount}/{session.total}
                                {session.wrongWords.length ? ` · 错词：${session.wrongWords.slice(0, 3).join('、')}` : ''}
                              </small>
                            </div>
                            <span className="kd-mini-badge">{session.subject}</span>
                          </div>
                        ))}
                      </div>
                    )}

                    <p className="kd-hint" style={{ marginTop: 14 }}>
                      AI 读一个词，孩子在纸上写；写完点「我写好了」再看对错。写错的词会自动进错题本。
                    </p>
                  </>
                )}
              </>
            ) : phase === 'done' ? (
              <div className="kd-dict-card" key={againKey} style={{ marginTop: 10 }}>
                <div style={{ fontSize: 16, fontWeight: 700 }}>听写完成</div>
                <div className="kd-score-row">
                  <div>
                    <b style={{ color: 'var(--mint)' }}>{rightCount}</b>
                    <span>写对</span>
                  </div>
                  <div>
                    <b style={{ color: 'var(--danger)' }}>{wrongWords.length}</b>
                    <span>写错</span>
                  </div>
                </div>
                {wrongWords.length > 0 ? (
                  <>
                    <div className="kd-wrong-words">
                      {wrongWords.map((item) => (
                        <span key={item}>{item}</span>
                      ))}
                    </div>
                    <p className="kd-hint" style={{ textAlign: 'center' }}>
                      错词已经加入错题本，明天再练一次。
                    </p>
                  </>
                ) : (
                  <p className="kd-hint" style={{ textAlign: 'center' }}>
                    全部写对，太棒了！
                  </p>
                )}
                <button className="kd-btn sun block" style={{ marginTop: 16 }} onClick={again}>
                  再来一遍
                </button>
                <button className="kd-btn ghost block" style={{ marginTop: 8 }} onClick={leave}>
                  换一组 / 回主页
                </button>
              </div>
            ) : (
              <>
                <div className="kd-dict-card" key={againKey}>
                  <div className="kd-hint">
                    第 {idx + 1} 个词，共 {runList.words.length} 个
                  </div>
                  <button className="kd-dict-play" onClick={replay} aria-label="播放读音">
                    <span>🔊</span>
                  </button>
                  <div className="kd-hint" style={{ textAlign: 'center' }}>
                    {speechOk ? '点喇叭再听一遍，写好后点下面按钮' : '浏览器不能朗读，请家长读这个词'}
                  </div>

                  {phase === 'listen' ? (
                    <>
                      <div className="kd-dict-hidden">在纸上写好后，点「我写好了」</div>
                      <button className="kd-btn primary block" style={{ marginTop: 14 }} onClick={doneWriting}>
                        我写好了
                      </button>
                      {!speechOk && (
                        <button className="kd-btn ghost block" style={{ marginTop: 8 }} onClick={doneWriting}>
                          先看看这个词
                        </button>
                      )}
                    </>
                  ) : (
                    <>
                      <div className="kd-dict-word">{word}</div>
                      <div className="kd-btn-row" style={{ justifyContent: 'center', marginTop: 12 }}>
                        <button className="kd-btn soft" style={{ color: '#1D7A61' }} onClick={() => judge(true)}>
                          写对了
                        </button>
                        <button className="kd-btn soft" style={{ color: 'var(--danger)' }} onClick={() => judge(false)}>
                          写错了
                        </button>
                      </div>
                    </>
                  )}
                  <div className="kd-dict-progress">
                    <i style={{ width: `${Math.round(((idx + (phase === 'judge' ? 1 : 0)) / runList.words.length) * 100)}%` }} />
                  </div>
                </div>
                <div className="kd-hint" style={{ textAlign: 'center', marginTop: 10 }}>
                  {judged.length > 0 ? `已经完成 ${judged.length} 个，写对 ${rightCount} 个` : '写错的词会自动加入错题本'}
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      <Sheet
        open={addOpen}
        title="新建听写词表"
        onClose={() => setAddOpen(false)}
        footer={
          <>
            <button className="kd-btn ghost" onClick={() => setAddOpen(false)}>
              取消
            </button>
            <button
              className="kd-btn primary"
              disabled={!form.title.trim() || !form.words.trim() || saving}
              onClick={() => void createList()}
            >
              {saving ? '保存中…' : '保存词表'}
            </button>
          </>
        }
      >
        <div className="kd-field">
          <label>学科</label>
          <select
            className="kd-select"
            value={form.subject}
            onChange={(e) => setForm((prev) => ({ ...prev, subject: e.target.value }))}
          >
            <option>语文</option>
            <option>英语</option>
          </select>
        </div>
        <div className="kd-field">
          <label>词表名字</label>
          <input
            className="kd-input"
            value={form.title}
            placeholder="比如：二年级上册 第 3 课"
            onChange={(e) => setForm((prev) => ({ ...prev, title: e.target.value }))}
          />
        </div>
        <div className="kd-field">
          <label>词语（一行一个，最多 100 个）</label>
          <textarea
            className="kd-textarea"
            rows={7}
            value={form.words}
            placeholder={'苹果\n朋友\n早上\n学习\n老师'}
            onChange={(e) => setForm((prev) => ({ ...prev, words: e.target.value }))}
          />
        </div>
      </Sheet>
      <Toast text={toast} />
    </div>
  );
}
