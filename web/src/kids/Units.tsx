import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { kidsApi, type ScanUnitsResult, type SubjectItem, type UnitOverview, type UnitState, type UnitView } from './api';
import { Sheet, Toast, useKidsBody } from './ui';

const STATE_CLASS: Record<UnitState, string> = {
  now: 'now',
  ok: 'ok',
  weak: 'weak',
  doing: 'todo',
  todo: 'todo',
};

export default function Units() {
  useKidsBody(true);
  const { childId = '' } = useParams();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();

  const [subjects, setSubjects] = useState<SubjectItem[]>([]);
  const [subject, setSubject] = useState(params.get('subject') || '');
  const [overview, setOverview] = useState<UnitOverview | null>(null);
  const [labels, setLabels] = useState<{ unitState: Record<UnitState, string> }['unitState']>({
    now: '在学',
    ok: '已掌握',
    weak: '练得不够',
    doing: '在推进',
    todo: '还没开始',
  });
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [busy, setBusy] = useState('');

  const [scan, setScan] = useState<ScanUnitsResult | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [newUnit, setNewUnit] = useState('');
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [pendingDelete, setPendingDelete] = useState<{ id: string; name: string } | null>(null);

  const flash = (text: string) => {
    setToast(text);
    window.setTimeout(() => setToast(''), 2400);
  };

  const loadSubjects = async () => {
    try {
      const data = await kidsApi.subjects(childId);
      setSubjects(data.items);
      setSubject((prev) => {
        const wanted = prev || data.items[0]?.name || '';
        return data.items.some((item) => item.name === wanted) ? wanted : data.items[0]?.name || '';
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : '学科清单加载失败');
    }
  };

  const loadUnits = async (name: string) => {
    if (!name) {
      setOverview(null);
      return;
    }
    try {
      const data = await kidsApi.units(childId, name);
      setOverview(data);
      setLabels(data.labels.unitState);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '单元加载失败');
    }
  };

  useEffect(() => {
    void loadSubjects();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [childId]);

  useEffect(() => {
    if (!subject) return;
    setParams(subject ? { subject } : {}, { replace: true });
    void loadUnits(subject);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [childId, subject]);

  const pickSubject = (name: string) => {
    setSubject(name);
    setScan(null);
    setPendingDelete(null);
    setRenaming(null);
  };

  const applyOverview = (next: UnitOverview) => {
    setOverview(next);
    void loadSubjects();
  };

  /* --------------------------------- 三档来源 --------------------------------- */

  const rescan = async () => {
    setBusy('scan');
    setError('');
    try {
      const result = await kidsApi.scanUnits(childId, subject);
      setScan(result);
      if (!result.items.length) flash(result.note || '没有从材料里认出单元，可以用年级骨架或自己写');
    } catch (err) {
      setError(err instanceof Error ? err.message : '识别目录失败');
    } finally {
      setBusy('');
    }
  };

  const useSkeleton = async () => {
    setBusy('skeleton');
    try {
      const result = await kidsApi.useSkeletonUnits(childId, subject);
      applyOverview(result.overview);
      flash(result.count ? `已按年级常见顺序放了 ${result.count} 个单元` : '年级骨架已有单元，没有重复添加');
    } catch (err) {
      setError(err instanceof Error ? err.message : '生成骨架失败');
    } finally {
      setBusy('');
    }
  };

  const saveScan = async () => {
    if (!scan) return;
    const items = scan.items.filter((item) => item.keep && item.name.trim());
    if (!items.length) {
      flash('至少要保留一个单元，否则出题没有范围');
      return;
    }
    setBusy('apply');
    try {
      const result = await kidsApi.applyUnits(
        childId,
        subject,
        {
          items: items.map((item, index) => ({ name: item.name.trim(), order: index })),
          current: items.find((item) => item.name.trim() === (overview?.current?.name || ''))?.name.trim() || '',
          sourceLabel: scan.sourceLabel,
          documentId: scan.documentId,
        },
      );
      applyOverview(result.overview);
      setScan(null);
      flash(`已采用：新增 ${result.added} 个 · 保留 ${result.kept} 个 · 移除 ${result.removed} 个`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '采用失败');
    } finally {
      setBusy('');
    }
  };

  const addUnit = async () => {
    const name = newUnit.trim();
    if (!name) return;
    setBusy('add');
    try {
      const result = await kidsApi.addUnit(childId, subject, name);
      applyOverview(result.overview);
      setAddOpen(false);
      setNewUnit('');
      flash('已加好一个单元');
    } catch (err) {
      flash(err instanceof Error ? err.message : '新增失败');
    } finally {
      setBusy('');
    }
  };

  /* --------------------------------- 行内操作 --------------------------------- */

  const markCurrent = async (unitId: string) => {
    setBusy(unitId);
    try {
      const result = await kidsApi.patchUnit(childId, unitId, { current: true });
      applyOverview(result.overview);
      flash('已标为在学，出题范围会跟着走');
    } catch (err) {
      flash(err instanceof Error ? err.message : '操作失败');
    } finally {
      setBusy('');
    }
  };

  /** 家长手动标「已学完」：不依赖练习掌握度；在学单元标学完会顺延到下一课 */
  const toggleDone = async (unit: UnitView) => {
    setBusy(unit.id);
    try {
      const result = await kidsApi.patchUnit(childId, unit.id, { done: !unit.done });
      applyOverview(result.overview);
      flash(
        unit.done
          ? '已取消「已学完」，复习范围不再算它'
          : result.advancedTo
            ? `已标为学完，在学自动挪到「${result.advancedTo}」`
            : '已标为学完，出题时会把它算进「已学完 + 正在学」范围',
      );
    } catch (err) {
      flash(err instanceof Error ? err.message : '操作失败');
    } finally {
      setBusy('');
    }
  };

  const rename = async () => {
    if (!renaming || !renaming.name.trim()) return;
    setBusy(renaming.id);
    try {
      const result = await kidsApi.patchUnit(childId, renaming.id, { name: renaming.name.trim() });
      applyOverview(result.overview);
      setRenaming(null);
      flash('已改名，练习与错题记录都跟着走');
    } catch (err) {
      flash(err instanceof Error ? err.message : '改名失败');
    } finally {
      setBusy('');
    }
  };

  const removeUnit = async () => {
    if (!pendingDelete) return;
    setBusy(pendingDelete.id);
    try {
      const result = await kidsApi.deleteUnit(childId, pendingDelete.id);
      applyOverview(result.overview);
      setPendingDelete(null);
      flash('已删除：记录还在，只是不再算进出题范围');
    } catch (err) {
      flash(err instanceof Error ? err.message : '删除失败');
    } finally {
      setBusy('');
    }
  };

  const move = async (index: number, delta: number) => {
    if (!overview) return;
    const names = overview.items.map((item) => item.name);
    const target = index + delta;
    if (target < 0 || target >= names.length) return;
    [names[index], names[target]] = [names[target], names[index]];
    setBusy('reorder');
    try {
      const result = await kidsApi.reorderUnits(childId, subject, names);
      setOverview({ ...overview, items: result.items });
      void loadUnits(subject);
    } catch (err) {
      flash(err instanceof Error ? err.message : '排序失败');
    } finally {
      setBusy('');
    }
  };

  const scanKept = useMemo(() => (scan ? scan.items.filter((item) => item.keep).length : 0), [scan]);
  const currentSubject = subjects.find((item) => item.name === subject) || null;

  return (
    <div className="kd-root">
      <div className="kd-page">
        <header className="kd-topbar">
          <button className="kd-icon-btn" onClick={() => navigate(`/child/${childId}/practice-center`)} aria-label="返回练习中心">
            ‹
          </button>
          <div className="kd-topbar-title">
            单元进度
            <small>出题范围与「学到哪儿了」都以这里为准</small>
          </div>
          <div className="kd-topbar-right">
            <button className="kd-btn ghost small" onClick={() => navigate(`/child/${childId}/library`)}>
              回资料库
            </button>
          </div>
        </header>

        {error && <div className="kd-error">{error}</div>}

        {subjects.length > 0 && (
          <div className="kd-seg" style={{ maxWidth: 520 }}>
            {subjects.map((item) => (
              <button key={item.name} className={item.name === subject ? 'on' : ''} onClick={() => pickSubject(item.name)}>
                {item.name}
                <small>
                  {item.unitCount
                    ? `${item.unitCount} 个单元${item.currentUnit ? ` · 在学 ${item.currentUnit}` : ''}`
                    : '未识别课本'}
                </small>
              </button>
            ))}
          </div>
        )}

        {!subjects.length ? (
          <div className="kd-empty">还没有学科，先去资料库建一个（名字随便写）。</div>
        ) : !overview ? (
          <div className="kd-loading">正在读单元进度…</div>
        ) : (
          <>
            <div className="kd-sec-title page">
              单元从哪来 <span>三种单元来源，另可按页跟进度</span>
            </div>
            <div className="kd-set-card">
              <div className="kd-set-row">
                <div className="grow">
                  <div>
                    ① 从已上传教材识别目录{' '}
                    <span className={`kd-st-tag ${overview.source === 'textbook' ? 'ok' : 'todo'}`}>
                      {overview.source === 'textbook' ? '已采用' : '未采用'}
                    </span>
                  </div>
                  <small>
                    {overview.source === 'textbook'
                      ? `${overview.sourceLabel || '已采用教材目录'}${overview.confirmed ? ' · 家长已确认' : ' · 还没确认'}`
                      : currentSubject && currentSubject.materialCount === 0
                        ? '这个学科还没有材料，传教材或练习册后就能认目录'
                        : '还没从材料认过目录；认完你会看到一份待确认清单，勾掉不该算单元的再保存'}
                  </small>
                </div>
                <button className="kd-link-btn" disabled={busy === 'scan'} onClick={() => void rescan()}>
                  {busy === 'scan' ? (
                    <>
                      <span className="kd-spin" aria-hidden /> 正在读目录…
                    </>
                  ) : (
                    '重新识别'
                  )}
                </button>
              </div>

              <div className="kd-set-row">
                <div className="grow">
                  <div>
                    ② 年级学习顺序骨架{' '}
                    <span className={`kd-st-tag ${overview.source === 'skeleton' ? 'now' : 'todo'}`}>
                      {overview.source === 'skeleton' ? '正在用' : '兜底'}
                    </span>
                  </div>
                  <small>没有教材、或教材是扫描件认不出目录时，按这个年级的常见顺序排范围</small>
                </div>
                <button className="kd-link-btn" disabled={busy === 'skeleton'} onClick={() => void useSkeleton()}>
                  {busy === 'skeleton' ? '生成中…' : '改用骨架'}
                </button>
              </div>

              <div className="kd-set-row">
                <div className="grow">
                  <div>③ 自己增删改单元</div>
                  <small>名字随便写：「第 4 单元」「乘法口诀」「这周错的那类」都行，它只是出题范围的一个标签</small>
                </div>
                <button className="kd-link-btn" onClick={() => setAddOpen(true)}>
                  ＋ 新增单元
                </button>
              </div>
              {overview.source !== 'textbook' && (
                <div className="kd-set-row">
                  <div className="grow">
                    <div>
                      ④ 目录认不出，就翻源资料按页标{' '}
                      <span className="kd-st-tag now">按页出题</span>
                    </div>
                    <small>
                      在资料库点材料卡片上的「翻源资料」，逐页标「学习中 / 已学完」；出题只用标过的页，和上面的单元来源互不影响
                    </small>
                  </div>
                  <button
                    className="kd-link-btn"
                    onClick={() =>
                      navigate(`/child/${childId}/library${subject ? `?subject=${encodeURIComponent(subject)}` : ''}`)
                    }
                  >
                    去标页
                  </button>
                </div>
              )}
            </div>

            <div className="kd-sec-title page">
              <b>单元清单</b>{' '}
              <span>
                {overview.current ? `在学：${overview.current.name}` : '还没有在学单元'} · 平均掌握度 {overview.avgMastery}% ·
                已学完 {overview.doneCount}/{overview.total} · 已掌握 {overview.mastered}/{overview.total}
              </span>
            </div>

            {overview.items.length === 0 ? (
              <div className="kd-empty">这个学科还没有单元。识别目录、用年级骨架，或者自己写一个都行。</div>
            ) : (
              <div className="kd-unit-list">
                {overview.items.map((item, index) => (
                  <div className="kd-unit-row" key={item.id}>
                    <span className="ord">{index + 1}</span>
                    <div className="ub">
                      {renaming?.id === item.id ? (
                        <div className="kd-unit-edit">
                          <input
                            className="kd-input"
                            value={renaming.name}
                            maxLength={40}
                            onChange={(e) => setRenaming({ id: item.id, name: e.target.value })}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') void rename();
                              if (e.key === 'Escape') setRenaming(null);
                            }}
                          />
                          <button className="kd-btn primary small" disabled={busy === item.id || !renaming.name.trim()} onClick={() => void rename()}>
                            存
                          </button>
                          <button className="kd-btn ghost small" onClick={() => setRenaming(null)}>
                            取消
                          </button>
                        </div>
                      ) : (
                        <>
                          <b>{item.name}</b>
                          <small>
                            {item.attempts ? `练过 ${item.attempts} 组` : '还没练过'} · 掌握度 {item.mastery}%
                            {item.openMistakes ? ` · ${item.openMistakes} 道待订正` : ''}
                            {item.lastPracticeAt ? ` · 上次 ${item.lastPracticeAt.slice(0, 10)}` : ''}
                            {' · '}
                            {item.source === 'textbook' ? '教材目录' : '年级骨架'}
                          </small>
                          <span className="ubar">
                            <i style={{ width: `${item.mastery}%` }} className={item.state === 'weak' ? 'weak' : ''} />
                          </span>
                        </>
                      )}
                    </div>
                    <span className={`kd-st-tag ${STATE_CLASS[item.state]}`}>{labels[item.state] || item.stateLabel}</span>
                    {item.done && <span className="kd-st-tag ok">已学完</span>}
                    <div className="kd-unit-ops">
                      {item.state !== 'now' && (
                        <button className="kd-link-btn" disabled={busy === item.id} onClick={() => void markCurrent(item.id)}>
                          设为在学
                        </button>
                      )}
                      <button className="kd-link-btn" disabled={busy === item.id} onClick={() => void toggleDone(item)}>
                        {item.done ? '取消已学完' : '已学完'}
                      </button>
                      <button className="kd-link-btn" onClick={() => setRenaming({ id: item.id, name: item.name })}>
                        改名
                      </button>
                      <button className="kd-link-btn" disabled={busy === 'reorder' || index === 0} onClick={() => void move(index, -1)}>
                        ↑
                      </button>
                      <button
                        className="kd-link-btn"
                        disabled={busy === 'reorder' || index === overview.items.length - 1}
                        onClick={() => void move(index, 1)}
                      >
                        ↓
                      </button>
                      <button className="kd-link-btn danger" onClick={() => setPendingDelete({ id: item.id, name: item.name })}>
                        删除
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <p className="kd-kid-hint">
              单元进度是「出题范围」的坐标，不是孩子必须按顺序打卡的清单。跳过某单元、提前学后面的都可以，把「在学」标对就够。
              孩子在学校学完一课，点一下「已学完」：出题时这课会进复习范围，在学单元会自动挪到下一课。
            </p>
          </>
        )}
      </div>

      {/* 识别结果待确认 */}
      <Sheet
        open={Boolean(scan)}
        title="识别结果待确认"
        onClose={() => setScan(null)}
        footer={
          <>
            <button className="kd-btn ghost" onClick={() => setScan(null)}>
              先不用
            </button>
            <button className="kd-btn primary" disabled={busy === 'apply' || scanKept === 0} onClick={() => void saveScan()}>
              {busy === 'apply' ? '保存中…' : `就用这版（${scanKept} 个）`}
            </button>
          </>
        }
      >
        {scan && (
          <>
            <p className="kd-hint" style={{ textAlign: 'left', marginTop: 0 }}>
              {scan.note || 'AI 从材料里读到的目录，勾掉不该算单元的（封面、总复习、附录）；名字可以直接改，之后出题范围就按这个走。'}
              {scan.existing > 0 ? ` 现在已有 ${scan.existing} 个单元，同名的会保留答题记录。` : ''}
            </p>
            <div className="kd-check-list">
              {scan.items.map((item, index) => (
                <div className={`kd-check-item ${item.keep ? 'on' : ''}`} key={`${item.name}-${index}`}>
                  <button
                    className="box"
                    aria-pressed={item.keep}
                    onClick={() =>
                      setScan((prev) =>
                        prev
                          ? {
                              ...prev,
                              items: prev.items.map((row, i) => (i === index ? { ...row, keep: !row.keep } : row)),
                            }
                          : prev,
                      )
                    }
                  >
                    {item.keep ? '✓' : ''}
                  </button>
                  <input
                    value={item.name}
                    maxLength={40}
                    onChange={(e) =>
                      setScan((prev) =>
                        prev
                          ? { ...prev, items: prev.items.map((row, i) => (i === index ? { ...row, name: e.target.value } : row)) }
                          : prev,
                      )
                    }
                  />
                  <small>{item.reason}</small>
                </div>
              ))}
              {scan.items.length === 0 && <div className="kd-empty">没认出任何单元，改用年级骨架或自己写吧。</div>}
            </div>
            {scan.docTitles.length > 0 && (
              <p className="kd-hint" style={{ textAlign: 'left' }}>
                依据材料：{scan.docTitles.join('、')}
              </p>
            )}
          </>
        )}
      </Sheet>

      <Sheet
        open={addOpen}
        title={`新增单元 · ${subject}`}
        onClose={() => setAddOpen(false)}
        footer={
          <>
            <button className="kd-btn ghost" onClick={() => setAddOpen(false)}>
              取消
            </button>
            <button className="kd-btn primary" disabled={busy === 'add' || !newUnit.trim()} onClick={() => void addUnit()}>
              {busy === 'add' ? '保存中…' : '加进来'}
            </button>
          </>
        }
      >
        <div className="kd-field">
          <label>单元名</label>
          <input
            className="kd-input"
            value={newUnit}
            maxLength={40}
            placeholder="比如：第 5 单元 · 除法初步"
            onChange={(e) => setNewUnit(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void addUnit();
            }}
          />
        </div>
        <p className="kd-hint" style={{ textAlign: 'left', margin: 0 }}>
          新单元排在最后，默认「还没开始」；要让它变成出题重点，加完点「设为在学」。
        </p>
      </Sheet>

      <Sheet
        open={Boolean(pendingDelete)}
        title={pendingDelete ? `删除「${pendingDelete.name}」` : '删除单元'}
        onClose={() => setPendingDelete(null)}
        footer={
          <>
            <button className="kd-btn ghost" onClick={() => setPendingDelete(null)}>
              取消
            </button>
            <button className="kd-btn danger" disabled={busy === pendingDelete?.id} onClick={() => void removeUnit()}>
              删除单元
            </button>
          </>
        }
      >
        <div className="kd-danger-note">
          <ul>
            <li>删：这个单元名下的出题范围与材料归属</li>
            <li>不删：错题、练习记录、听写记录，它们的知识点标签保持不变</li>
            <li>只想换名字就用「改名」，改名不会丢任何记录</li>
          </ul>
        </div>
      </Sheet>

      <Toast text={toast} />
    </div>
  );
}
