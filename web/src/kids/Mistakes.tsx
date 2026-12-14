import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { kidsApi, SUBJECT_OPTIONS, type MistakeBook, type MistakeItem } from './api';
import { KidsHead, Sheet, Toast, useKidsBody } from './ui';

const SOURCE_LABEL: Record<string, string> = {
  tutor: '讲题时记下',
  manual: '手动记下',
  practice: '练习答错',
  dictation: '听写写错',
};

export default function Mistakes() {
  useKidsBody();
  const { childId = '' } = useParams();
  const navigate = useNavigate();
  const [book, setBook] = useState<MistakeBook | null>(null);
  const [subjects, setSubjects] = useState<string[]>(SUBJECT_OPTIONS);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [busy, setBusy] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [form, setForm] = useState({ subject: '', knowledge: '', question: '', reason: '', unitId: '' });
  const [saving, setSaving] = useState(false);
  const [units, setUnits] = useState<{ id: string; name: string }[]>([]);

  const flash = (text: string) => {
    setToast(text);
    window.setTimeout(() => setToast(''), 2200);
  };

  /** 学科一变就把它教材单元带出来，错题才不会被记到进度之外 */
  const loadUnits = (subject: string) => {
    if (!subject) {
      setUnits([]);
      return;
    }
    kidsApi
      .units(childId, subject)
      .then((overview) => setUnits(overview.items.map((item) => ({ id: item.id, name: item.name }))))
      .catch(() => setUnits([]));
  };

  useEffect(() => {
    loadUnits(form.subject);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form.subject, childId]);

  const load = async () => {
    try {
      const [children, data, list] = await Promise.all([
        kidsApi.children(),
        kidsApi.mistakes(childId),
        kidsApi.subjects(childId).catch(() => null),
      ]);
      const found = children.items.find((item) => item.id === childId) || null;
      if (!found) {
        navigate('/', { replace: true });
        return;
      }
      setBook(data);
      const names = list?.items.map((item) => item.name) || [];
      const subjectNames = names.length ? names : SUBJECT_OPTIONS;
      setSubjects(subjectNames);
      setForm((prev) => ({ ...prev, subject: prev.subject || data.items[0]?.subject || subjectNames[0] || '' }));
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载错题本失败');
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [childId]);

  const pickSubject = (subject: string) => {
    setForm((prev) => ({ ...prev, subject, unitId: '' }));
  };

  const toggleResolved = async (item: MistakeItem) => {
    setBusy(true);
    try {
      await kidsApi.resolveMistake(childId, item.id, !item.resolved);
      await load();
      flash(item.resolved ? '已放回待复习' : '真棒，这道题会了');
    } catch (err) {
      flash(err instanceof Error ? err.message : '操作失败');
    } finally {
      setBusy(false);
    }
  };

  const remove = async (item: MistakeItem) => {
    if (!window.confirm(`删除这道错题？\n${item.question}`)) return;
    setBusy(true);
    try {
      await kidsApi.deleteMistake(childId, item.id);
      await load();
      flash('已删除');
    } catch (err) {
      flash(err instanceof Error ? err.message : '删除失败');
    } finally {
      setBusy(false);
    }
  };

  const addMistake = async () => {
    if (!form.question.trim()) return;
    setSaving(true);
    try {
      await kidsApi.addMistake(childId, {
        subject: form.subject,
        knowledge: form.knowledge.trim(),
        question: form.question.trim(),
        reason: form.reason.trim(),
        source: 'manual',
        unitId: form.unitId || undefined,
      });
      setAddOpen(false);
      setForm({ subject: form.subject, knowledge: '', question: '', reason: '', unitId: '' });
      await load();
      flash('已记入错题本');
    } catch (err) {
      flash(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const generate = async (item?: MistakeItem) => {
    if (!book?.stats.unresolved) return;
    setBusy(true);
    setError('');
    try {
      const practice = await kidsApi.generatePractice(childId, { scope: 'mistake', count: item ? 1 : 5, ...(item ? { mistakeIds: [item.id], subject: item.subject || undefined } : {}) });
      navigate(`/child/${childId}/practice/${practice.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '出题失败，请再试一次');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="kd-root">
      <div className="kd-phone-wrap">
        <div className="kd-phone">
          <div className="kd-phone-body">
            <KidsHead
              title="错题练习"
              onBack={() => navigate(`/child/${childId}`)}
              right={<span className="kd-chip">{book ? `${book.stats.unresolved} 道待复习` : '…'}</span>}
            />

            {error && <div className="kd-error">{error}</div>}

            <div className="kd-bubble ai" style={{ marginBottom: 6 }}>
              讲题时记下的、练习答错的、听写写错的题都会收进这里，按知识点分组，复习更快。
            </div>

            {!book ? (
              <div className="kd-loading">正在打开错题本…</div>
            ) : !book.items.length ? (
              <div className="kd-empty" style={{ marginTop: 18 }}>
                <b>还没有错题</b>
                <p>问作业时点「记入错题本」，或者在这里手动记一道。</p>
              </div>
            ) : (
              book.groups.map((group) => (
                <div key={group.knowledge}>
                  <div className="kd-group-head">
                    <h4>{group.knowledge}</h4>
                    <span>
                      {group.unresolved > 0 ? `${group.unresolved} 道待复习` : '都复习过了'}
                      {group.weak ? ' · 薄弱' : ''}
                    </span>
                  </div>
                  {group.items.map((item) => (
                    <article className={`kd-mistake ${item.resolved ? 'done' : ''}`} key={item.id}>
                      <div className="top">
                        <span className="kd-mini-badge">错了 {item.wrongCount} 次</span>
                        <span>{item.createdAt.slice(5, 10).replace('-', '/')}</span>
                      </div>
                      <div className="q">{item.question}</div>
                      {item.reason && <div className="why">上次错因：{item.reason}</div>}
                      <div className="meta">
                        <span>{SOURCE_LABEL[item.source] || '记录'}</span>
                        {item.subject && <span>{item.subject}</span>}
                      </div>
                      {!item.resolved && <div className="meta">已连续答对 {item.correctionCorrect ?? 0}/{item.correctionTarget ?? 2} 次</div>}
                      <div className="ops">
                        {!item.resolved && <button className="kd-btn small primary" disabled={busy} onClick={() => void generate(item)}>练这道</button>}
                        <button className="kd-btn small soft" disabled={busy} onClick={() => void toggleResolved(item)}>
                          {item.resolved ? '再练一次' : '已经会了'}
                        </button>
                        <button className="kd-icon-btn" title="删除" disabled={busy} onClick={() => void remove(item)}>
                          ✕
                        </button>
                      </div>
                    </article>
                  ))}
                </div>
              ))
            )}

            <div className="kd-practice-foot">
              <button className="kd-btn primary block" disabled={!book?.stats.unresolved || busy} onClick={() => void generate()}>
                {busy ? '正在根据错题出题…' : '针对这些错题生成练习'}
              </button>
              <button className="kd-btn ghost block" style={{ marginTop: 8 }} onClick={() => setAddOpen(true)}>
                ＋ 手动记一道错题
              </button>
            </div>

            <p className="kd-hint" style={{ marginTop: 12 }}>
              练完的题会自动判对错，答错的还会回到错题本。
            </p>
          </div>
        </div>
      </div>

      <Sheet
        open={addOpen}
        title="记一道错题"
        onClose={() => setAddOpen(false)}
        footer={
          <>
            <button className="kd-btn ghost" onClick={() => setAddOpen(false)}>
              取消
            </button>
            <button className="kd-btn primary" disabled={!form.question.trim() || saving} onClick={() => void addMistake()}>
              {saving ? '保存中…' : '记下来'}
            </button>
          </>
        }
      >
        <div className="kd-field">
          <label>学科</label>
          <div className="kd-chips">
            {subjects.map((subject) => (
              <button
                key={subject}
                className={form.subject === subject ? 'on' : ''}
                onClick={() => pickSubject(subject)}
              >
                {subject}
              </button>
            ))}
          </div>
          <p className="kd-hint" style={{ marginTop: 6 }}>
            学科在「资料库」里建，改名或删掉都会跟着变。
          </p>
        </div>
        <div className="kd-field">
          <label>所属单元（可选）</label>
          <select
            className="kd-select"
            value={form.unitId}
            onChange={(e) => setForm((prev) => ({ ...prev, unitId: e.target.value }))}
          >
            <option value="">{form.subject ? '不指定（不算进某个单元的进度）' : '先选学科'}</option>
            {units.map((unit) => (
              <option key={unit.id} value={unit.id}>
                {unit.name}
              </option>
            ))}
          </select>
          {form.subject && units.length === 0 && (
            <p className="kd-hint" style={{ marginTop: 6 }}>
              「{form.subject}」还没有教材单元，去「教材单元」页面识别目录或按年级生成，错题就能算进单元进度。
            </p>
          )}
        </div>
        <div className="kd-field">
          <label>题目或知识点</label>
          <textarea
            className="kd-textarea"
            rows={3}
            value={form.question}
            placeholder="比如：9 + 6 = ?"
            onChange={(e) => setForm((prev) => ({ ...prev, question: e.target.value }))}
          />
        </div>
        <div className="kd-field">
          <label>知识点（可选）</label>
          <input
            className="kd-input"
            value={form.knowledge}
            placeholder="比如：20 以内进位加法"
            onChange={(e) => setForm((prev) => ({ ...prev, knowledge: e.target.value }))}
          />
        </div>
        <div className="kd-field">
          <label>错在哪里（可选）</label>
          <input
            className="kd-input"
            value={form.reason}
            placeholder="比如：忘记进位，写成了 14"
            onChange={(e) => setForm((prev) => ({ ...prev, reason: e.target.value }))}
          />
        </div>
      </Sheet>
      <Toast text={toast} />
    </div>
  );
}
