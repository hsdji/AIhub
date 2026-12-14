import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  kidsApi,
  MATERIAL_TYPES,
  SUBJECT_OPTIONS,
  type LibraryData,
  type Material,
  type SubjectInfo,
  type UnitView,
} from './api';
import { Avatar, Sheet, Toast, useKidsBody } from './ui';
import ChildForm, { type ChildFormTarget } from './ChildForm';

const STATUS_LABEL: Record<Material['status'], string> = {
  pending: '排队中',
  indexing: '解析中',
  ready: '已就绪',
  failed: '失败',
};

const STATUS_CLASS: Record<Material['status'], string> = {
  pending: 'run',
  indexing: 'run',
  ready: 'ok',
  failed: 'err',
};

function materialIcon(material: Material): string {
  if (material.mediaKind === 'audio') return '🎧';
  if (material.mediaKind === 'video') return '🎬';
  if (material.materialType === '答案') return '🔑';
  if (material.sourceType === 'image') return '🖼️';
  if (material.sourceType === 'text') return '📝';
  return '📄';
}

interface AddForm {
  subject: string;
  unitId: string;
  title: string;
  materialType: string;
  allowCitation: boolean;
  note: string;
  content: string;
}

const EMPTY_FORM: AddForm = {
  subject: '',
  unitId: '',
  title: '',
  materialType: '教辅',
  allowCitation: true,
  note: '',
  content: '',
};

export default function Library() {
  useKidsBody(true);
  const { childId = '' } = useParams();
  const navigate = useNavigate();

  const [data, setData] = useState<LibraryData | null>(null);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [tab, setTab] = useState(() => new URLSearchParams(window.location.search).get('subject') || 'all');
  const [busy, setBusy] = useState(false);

  const [addMode, setAddMode] = useState<'' | 'file' | 'paste' | 'media'>('');
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [form, setForm] = useState<AddForm>(EMPTY_FORM);
  const [pinOpen, setPinOpen] = useState(false);
  const [pinValue, setPinValue] = useState('');
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [confirmName, setConfirmName] = useState('');
  const [editOpen, setEditOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<ChildFormTarget | null>(null);
  // 学科清单：自由命名新建、改名（记录跟随）、删除（有级联说明）
  const [subjMode, setSubjMode] = useState<'' | 'create' | 'manage'>('');
  const [subjName, setSubjName] = useState('');
  const [subjFromUpload, setSubjFromUpload] = useState(false);
  const [renaming, setRenaming] = useState('');
  const [renameValue, setRenameValue] = useState('');
  const [delTarget, setDelTarget] = useState<SubjectInfo | null>(null);
  const [delConfirm, setDelConfirm] = useState('');
  const [units, setUnits] = useState<UnitView[]>([]);

  const fileRef = useRef<HTMLInputElement | null>(null);
  const mediaRef = useRef<HTMLInputElement | null>(null);
  const pollRef = useRef<number | null>(null);

  const flash = (text: string) => {
    setToast(text);
    window.setTimeout(() => setToast(''), 2200);
  };

  const load = async () => {
    try {
      const next = await kidsApi.library(childId);
      setData(next);
      setError('');
      if (tab !== 'all' && !next.subjects.some((item) => item.subject === tab)) setTab('all');
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载资料库失败');
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [childId]);

  useEffect(() => {
    const processing = Boolean(
      data?.materials.some((item) => item.status === 'pending' || item.status === 'indexing'),
    );
    if (!processing) {
      if (pollRef.current) {
        window.clearInterval(pollRef.current);
        pollRef.current = null;
      }
      return;
    }
    if (!pollRef.current) {
      pollRef.current = window.setInterval(() => void load(), 3000);
    }
    return () => {
      if (pollRef.current) {
        window.clearInterval(pollRef.current);
        pollRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.materials]);

  const loadUnits = async (subject: string) => {
    if (!subject) {
      setUnits([]);
      return;
    }
    try {
      const overview = await kidsApi.units(childId, subject);
      setUnits(overview.items);
    } catch {
      setUnits([]);
    }
  };

  const openAdd = (mode: 'paste' | 'file' | 'media') => {
    const defaultSubject = tab !== 'all' ? tab : data?.subjects[0]?.subject || '语文';
    setForm({
      ...EMPTY_FORM,
      subject: defaultSubject,
      materialType: mode === 'media' ? '音频' : '教辅',
      allowCitation: mode !== 'media',
    });
    setPendingFile(null);
    setAddMode(mode);
    void loadUnits(defaultSubject);
  };

  const pickFile = (mode: 'file' | 'media') => {
    openAdd(mode);
    window.setTimeout(() => (mode === 'file' ? fileRef : mediaRef).current?.click(), 60);
  };

  const submitAdd = async () => {
    if (!form.subject) {
      flash('先选一个学科');
      return;
    }
    setBusy(true);
    try {
      const kb = await kidsApi.ensureKb(childId, form.subject);
      if (addMode === 'paste') {
        if (!form.content.trim()) throw new Error('内容不能为空');
        await kidsApi.addPaste(kb.id, {
          title: form.title.trim() || '未命名资料',
          content: form.content,
          materialType: form.materialType,
          allowCitation: form.allowCitation,
          note: form.note,
          unitId: form.unitId || undefined,
        });
      } else {
        if (!pendingFile) throw new Error('请选择文件');
        let materialType = form.materialType;
        let allowCitation = form.allowCitation;
        if (addMode === 'media') {
          const isVideo =
            pendingFile.type.startsWith('video/') || /\.(mp4|mov|m4v|webm|mkv|avi)$/i.test(pendingFile.name);
          materialType = isVideo ? '视频' : '音频';
          allowCitation = false;
        }
        const payload = new FormData();
        payload.append('file', pendingFile);
        payload.append('materialType', materialType);
        payload.append('allowCitation', allowCitation ? '1' : '0');
        if (form.note.trim()) payload.append('note', form.note.trim());
        if (form.unitId) payload.append('unitId', form.unitId);
        await kidsApi.uploadMaterial(kb.id, payload);
      }
      setAddMode('');
      setPendingFile(null);
      setTab(form.subject);
      flash('已加入资料库，正在解析');
      await load();
    } catch (err) {
      flash(err instanceof Error ? err.message : '添加失败');
    } finally {
      setBusy(false);
    }
  };

  const toggleCitation = async (material: Material) => {
    if (material.mediaKind) return;
    try {
      await kidsApi.updateMaterial(material.id, { allowCitation: !material.allowCitation });
      setData((prev) =>
        prev
          ? {
              ...prev,
              materials: prev.materials.map((item) =>
                item.id === material.id ? { ...item, allowCitation: !item.allowCitation } : item,
              ),
            }
          : prev,
      );
    } catch (err) {
      flash(err instanceof Error ? err.message : '修改失败');
    }
  };

  const removeMaterial = async (material: Material) => {
    if (!window.confirm(`删除《${material.title}》？删除后无法恢复。`)) return;
    try {
      await kidsApi.deleteMaterial(material.id);
      await load();
      flash('已删除');
    } catch (err) {
      flash(err instanceof Error ? err.message : '删除失败');
    }
  };

  const addSubject = async (subject: string) => {
    if (!subject) return;
    setBusy(true);
    try {
      await kidsApi.addSubject(childId, subject);
      setSubjMode('');
      setSubjName('');
      setTab(subject);
      await load();
      flash(`已建「${subject}」资料库，现在就能传东西`);
      if (subjFromUpload) {
        setSubjFromUpload(false);
        setForm((prev) => ({ ...prev, subject, unitId: '' }));
        void loadUnits(subject);
      }
    } catch (err) {
      flash(err instanceof Error ? err.message : '创建学科失败');
    } finally {
      setBusy(false);
    }
  };

  const renameSubject = async (from: string) => {
    const to = renameValue.trim();
    setRenaming('');
    if (!to || to === from) return;
    setBusy(true);
    try {
      await kidsApi.renameSubject(childId, from, to);
      if (tab === from) setTab(to);
      await load();
      flash(`「${from}」已改成「${to}」：材料、错题、练习、报告口径一起换，记录不丢`);
    } catch (err) {
      flash(err instanceof Error ? err.message : '改名失败');
    } finally {
      setBusy(false);
    }
  };

  const removeSubject = async () => {
    if (!delTarget) return;
    setBusy(true);
    try {
      const result = await kidsApi.deleteSubject(childId, delTarget.subject, delConfirm);
      flash(
        `已删除「${delTarget.subject}」：清掉 ${result.removed.materials} 份材料、${result.removed.mistakes} 道错题、${result.removed.practices} 组练习`,
      );
      setDelTarget(null);
      setDelConfirm('');
      setSubjMode('');
      if (tab === delTarget.subject) setTab('all');
      await load();
    } catch (err) {
      flash(err instanceof Error ? err.message : '删除学科失败');
    } finally {
      setBusy(false);
    }
  };

  const reindex = async () => {
    setBusy(true);
    try {
      const result = await kidsApi.reindex(childId, tab === 'all' ? undefined : tab);
      flash(`已开始重建 ${result.count} 份材料的向量`);
      await load();
    } catch (err) {
      flash(err instanceof Error ? err.message : '重建失败');
    } finally {
      setBusy(false);
    }
  };

  const savePin = async () => {
    if (pinValue && !/^\d{4}$/.test(pinValue)) {
      flash('PIN 需要 4 位数字');
      return;
    }
    setBusy(true);
    try {
      await kidsApi.setPin(childId, pinValue);
      setPinOpen(false);
      setPinValue('');
      await load();
      flash(pinValue ? '已设置家长 PIN' : '已关闭家长 PIN');
    } catch (err) {
      flash(err instanceof Error ? err.message : '保存失败');
    } finally {
      setBusy(false);
    }
  };

  const removeChild = async () => {
    if (!data) return;
    if (confirmName.trim() !== data.child.name) {
      flash('请输入孩子的名字来确认');
      return;
    }
    setBusy(true);
    try {
      await kidsApi.deleteChild(childId);
      navigate('/', { replace: true });
    } catch (err) {
      flash(err instanceof Error ? err.message : '删除失败');
      setBusy(false);
    }
  };

  if (!data) {
    return (
      <div className="kd-root">
        {error ? <div className="kd-page kd-error">{error}</div> : <div className="kd-loading">正在打开资料库…</div>}
      </div>
    );
  }

  const materials = data.materials.filter((item) => tab === 'all' || item.subject === tab);
  const embed = tab === 'all' ? data.embed : data.subjects.find((item) => item.subject === tab)?.embed || data.embed;
  const missingSubjects = SUBJECT_OPTIONS.filter((subject) => !data.subjects.some((item) => item.subject === subject));

  return (
    <div className="kd-root">
      <div className="kd-page">
        <header className="kd-topbar">
          <button className="kd-icon-btn" onClick={() => navigate('/')} aria-label="返回家长首页">
            ‹
          </button>
          <div className="kd-topbar-title">
            孩子资料库
            <small>教材、练习、答案都在这里，可控地引用</small>
          </div>
          <div className="kd-topbar-right">
            <button className="kd-btn ghost small" onClick={() => navigate(`/child/${data.child.id}`)}>
              进入孩子模式
            </button>
          </div>
        </header>

        <section className="kd-prof">
          <Avatar name={data.child.name} avatar={data.child.avatar} color={data.child.color} size={60} />
          <div>
            <h3>
              {data.child.name}
              <span className="kd-tag">{data.child.grade || '未填年级'}</span>
            </h3>
            <div className="pm">资料库按学科分开，讲题时只会引用允许引用的材料</div>
            <div className="ps">
              <span>
                <b>{data.materials.length}</b>份材料
              </span>
              <span>
                <b>{data.materials.filter((item) => item.status === 'ready').length}</b>份已就绪
              </span>
              <span>
                <b>{embed.embeddedChunks}</b>/<b>{embed.totalChunks}</b> 段已生成向量
              </span>
            </div>
          </div>
          <div className="side">
            <button
              className="kd-btn soft small"
              onClick={() => {
                setEditTarget({
                  id: data.child.id,
                  name: data.child.name,
                  grade: data.child.grade,
                  avatar: data.child.avatar,
                  color: data.child.color,
                });
                setEditOpen(true);
              }}
            >
              编辑资料
            </button>
            <button className="kd-btn ghost small" onClick={() => setPinOpen(true)}>
              {data.child.hasPin ? '家长 PIN 已开' : '设置家长 PIN'}
            </button>
            <button className="kd-btn danger small" onClick={() => setDeleteOpen(true)}>
              删除孩子
            </button>
          </div>
        </section>

        <div className={`kd-embed-bar ${!embed.canEmbed || embed.staleDocs > 0 ? 'warn' : ''}`}>
          <span className="grow">
            {!embed.canEmbed
              ? '还没有可用的向量模型：讲解会退回关键词检索。请到「设置 → 模型服务」配置 Embedding。'
              : embed.staleDocs > 0
                ? `有 ${embed.staleDocs} 份材料还没生成向量${tab === 'all' ? '' : `（${tab}）`}，重建后讲题才能按语义找到资料。`
                : `向量已就绪：${embed.embeddedChunks}/${embed.totalChunks} 段。`}
          </span>
          <button className="kd-btn small ghost" disabled={busy} onClick={() => void reindex()}>
            重建向量
          </button>
        </div>

        <div className="kd-subj-tabs">
          <button className={tab === 'all' ? 'on' : ''} onClick={() => setTab('all')}>
            全部<small>{data.materials.length}</small>
          </button>
          {data.subjects.map((item) => (
            <button
              key={item.subject}
              className={tab === item.subject ? 'on' : ''}
              title={item.currentUnit ? `在学：${item.currentUnit}` : '这个学科还没定单元'}
              onClick={() => setTab(item.subject)}
            >
              {item.subject}<small>{item.count}</small>
            </button>
          ))}
        </div>

        <div className="kd-subj-ops">
          <button
            className="kd-link-btn"
            onClick={() => {
              setSubjFromUpload(false);
              setSubjName('');
              setSubjMode('create');
            }}
          >
            ＋ 新建学科
          </button>
          <button className="kd-link-btn" onClick={() => setSubjMode('manage')}>
            管理学科（改名 · 删除）
          </button>
          <button
            className="kd-link-btn"
            onClick={() =>
              navigate(`/child/${childId}/units${tab !== 'all' ? `?subject=${encodeURIComponent(tab)}` : ''}`)
            }
          >
            设置教材单元
          </button>
          <span className="grow">
            {data.subjects.length} 个学科 · {data.materials.filter((item) => item.allowCitation && !item.mediaKind).length}{' '}
            份可被讲解引用
          </span>
        </div>

        {materials.length === 0 ? (
          <div className="kd-empty">
            这里还没有材料。先上传教材、练习，或者把一段知识粘贴进来。
          </div>
        ) : (
          <div>
            {materials.map((material) => (
              <div className="kd-mat" key={material.id}>
                <span className={`fic ${material.materialType === '答案' ? 'ans' : material.mediaKind ? 'media' : ''}`}>
                  {materialIcon(material)}
                </span>
                <div className="body">
                  <h4>
                    {material.title}
                    <span className="kd-tag">{material.materialType || '资料'}</span>
                    {material.subject && <span className="kd-tag">{material.subject}</span>}
                    {material.unitName && (
                      <span className="kd-tag" title="这份材料算进这个单元的出题进度">
                        {material.unitName}
                      </span>
                    )}
                    <span className={`kd-tag ${STATUS_CLASS[material.status]}`} title={material.error || ''}>
                      {STATUS_LABEL[material.status]}
                    </span>
                  </h4>
                  <div className="meta">
                    {material.mediaKind ? (
                      <span>{material.mediaKind === 'audio' ? '音频' : '视频'} · 只存放和播放，不参与检索</span>
                    ) : (
                      <span>
                        {material.charCount} 字 · {material.chunkCount} 段
                      </span>
                    )}
                    {material.note && <span>备注：{material.note}</span>}
                    {material.error && <span style={{ color: '#b4463e' }}>{material.error}</span>}
                  </div>
                  {material.mediaKind && (
                    material.mediaKind === 'audio' ? (
                      <audio controls preload="none" src={kidsApi.materialFileUrl(material.id)} />
                    ) : (
                      <video controls preload="none" src={kidsApi.materialFileUrl(material.id)} />
                    )
                  )}
                </div>
                <div className="side">
                  {!material.mediaKind && (material.status === 'ready' || material.status === 'failed') && (
                    <button
                      className="kd-btn ghost small"
                      title="逐页看识别结果，标「学到哪儿」，出题就按这些页来"
                      onClick={() => navigate(`/child/${childId}/library/${material.id}/pages`)}
                    >
                      翻源资料
                    </button>
                  )}
                  {!material.mediaKind && (
                    <span className="allow">
                      <button
                        className={`kd-switch ${material.allowCitation ? 'on' : ''}`}
                        onClick={() => void toggleCitation(material)}
                        aria-label="允许 AI 在讲解中引用"
                        aria-pressed={material.allowCitation}
                      >
                        <i />
                      </button>
                      {material.allowCitation ? '允许引用' : '不引用'}
                    </span>
                  )}
                  <button className="kd-icon-btn" title="删除" onClick={() => void removeMaterial(material)}>
                    ✕
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        <div className="kd-add-grid">
          <button className="kd-add-box" onClick={() => pickFile('file')}>
            <b>📄 上传文件</b>
            <small>PDF、Word、图片、文本都可以</small>
          </button>
          <button className="kd-add-box" onClick={() => openAdd('paste')}>
            <b>✏️ 粘贴文字</b>
            <small>一段知识点、一道例题</small>
          </button>
          <button className="kd-add-box" onClick={() => pickFile('media')}>
            <b>🎬 音视频</b>
            <small>课文朗读、讲解视频，只播放</small>
          </button>
        </div>

        <input
          ref={fileRef}
          type="file"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (!file) return;
            setPendingFile(file);
            setForm((prev) => ({ ...prev, title: prev.title || file.name.replace(/\.[^.]+$/, '') }));
          }}
        />
        <input
          ref={mediaRef}
          type="file"
          accept="audio/*,video/*"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (!file) return;
            setPendingFile(file);
            setForm((prev) => ({
              ...prev,
              title: prev.title || file.name.replace(/\.[^.]+$/, ''),
              materialType: file.type.startsWith('video/') ? '视频' : '音频',
              allowCitation: false,
            }));
          }}
        />
      </div>

      <Sheet
        open={addMode !== ''}
        title={addMode === 'paste' ? '粘贴资料' : addMode === 'media' ? '添加音视频' : '上传文件'}
        onClose={() => setAddMode('')}
        footer={
          <>
            <button className="kd-btn ghost" onClick={() => setAddMode('')}>
              取消
            </button>
            <button
              className="kd-btn primary"
              disabled={busy || (addMode === 'paste' ? !form.content.trim() : !pendingFile)}
              onClick={() => void submitAdd()}
            >
              {busy ? '处理中…' : '加入资料库'}
            </button>
          </>
        }
      >
        {addMode !== 'paste' && (
          <div className="kd-field">
            <label>选中的文件</label>
            <div className="kd-chip" style={{ width: '100%' }}>
              {pendingFile ? pendingFile.name : '还没有选择文件'}
            </div>
            {!pendingFile && (
              <button
                className="kd-btn soft small"
                style={{ marginTop: 8 }}
                onClick={() => (addMode === 'media' ? mediaRef : fileRef).current?.click()}
              >
                选择文件
              </button>
            )}
          </div>
        )}
        <div className="kd-field">
          <label>学科</label>
          <select
            className="kd-select"
            value={form.subject}
            onChange={(e) => {
              if (e.target.value === '__new__') {
                setSubjFromUpload(true);
                setSubjName('');
                setSubjMode('create');
                return;
              }
              setForm((prev) => ({ ...prev, subject: e.target.value, unitId: '' }));
              void loadUnits(e.target.value);
            }}
          >
            {(data.subjects.length ? data.subjects.map((item) => item.subject) : SUBJECT_OPTIONS).map((subject) => (
              <option key={subject}>{subject}</option>
            ))}
            <option value="__new__">＋ 新建学科…</option>
          </select>
        </div>
        <div className="kd-field">
          <label>教材单元（只有教材需要标，用来定出题范围）</label>
          <select
            className="kd-select"
            value={form.unitId}
            disabled={addMode === 'media'}
            onChange={(e) => setForm((prev) => ({ ...prev, unitId: e.target.value }))}
          >
            <option value="">不指定</option>
            {units.map((unit) => (
              <option key={unit.id} value={unit.id}>
                {unit.name}
                {unit.state === 'now' ? ' · 在学' : ''}
              </option>
            ))}
            {!units.length && <option value="">（{form.subject || '这个学科'}还没定单元）</option>}
          </select>
          <p className="kd-hint" style={{ textAlign: 'left', margin: '6px 0 0' }}>
            标了单元的材料会被拿去算这个单元的进度；不标也能出题，只是范围只能按年级常见顺序排。
          </p>
        </div>
        <div className="kd-field">
          <label>标题</label>
          <input
            className="kd-input"
            value={form.title}
            placeholder="比如：数学作业本（上）"
            onChange={(e) => setForm((prev) => ({ ...prev, title: e.target.value }))}
          />
        </div>
        <div className="kd-field">
          <label>材料类型</label>
          <select
            className="kd-select"
            value={form.materialType}
            onChange={(e) => {
              const materialType = e.target.value;
              setForm((prev) => ({
                ...prev,
                materialType,
                allowCitation: materialType === '答案' || materialType === '音频' || materialType === '视频' ? false : prev.allowCitation,
              }));
            }}
          >
            {MATERIAL_TYPES.map((type) => (
              <option key={type}>{type}</option>
            ))}
          </select>
        </div>
        {addMode === 'paste' && (
          <div className="kd-field">
            <label>内容</label>
            <textarea
              className="kd-textarea"
              value={form.content}
              placeholder="把题目、知识点或课文粘贴进来"
              onChange={(e) => setForm((prev) => ({ ...prev, content: e.target.value }))}
            />
          </div>
        )}
        <div className="kd-field">
          <label>家长备注（可选）</label>
          <input
            className="kd-input"
            value={form.note}
            placeholder="比如：P12-15 的应用题"
            onChange={(e) => setForm((prev) => ({ ...prev, note: e.target.value }))}
          />
        </div>
        <div className="kd-field" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <button
            className={`kd-switch ${form.allowCitation ? 'on' : ''}`}
            disabled={addMode === 'media'}
            onClick={() => setForm((prev) => ({ ...prev, allowCitation: !prev.allowCitation }))}
            aria-pressed={form.allowCitation}
          >
            <i />
          </button>
          <span style={{ fontSize: 13 }}>允许 AI 在讲解中引用这份材料</span>
        </div>
        <p className="kd-hint" style={{ textAlign: 'left', margin: 0 }}>
          答案类材料默认不引用，避免直接把答案给孩子；讲解只依据教材和练习正文。
        </p>
      </Sheet>

      <Sheet
        open={subjMode === 'create'}
        title="新建学科"
        onClose={() => {
          setSubjMode('');
          setSubjFromUpload(false);
        }}
        footer={
          <>
            <button
              className="kd-btn ghost"
              onClick={() => {
                setSubjMode('');
                setSubjFromUpload(false);
              }}
            >
              取消
            </button>
            <button
              className="kd-btn primary"
              disabled={busy || !subjName.trim() || data.subjects.some((item) => item.subject === subjName.trim())}
              onClick={() => void addSubject(subjName.trim())}
            >
              {busy ? '创建中…' : '创建'}
            </button>
          </>
        }
      >
        <div className="kd-field">
          <label>学科名称（1–10 字，随你写）</label>
          <input
            className="kd-input"
            value={subjName}
            maxLength={10}
            autoFocus
            placeholder="随便写，例如：科学 / 硬笔书法"
            onChange={(e) => setSubjName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void addSubject(subjName.trim());
            }}
          />
          {data.subjects.some((item) => item.subject === subjName.trim()) && (
            <p className="kd-hint" style={{ textAlign: 'left', margin: '6px 0 0', color: '#b4463e' }}>
              已经有这个学科了，换个名字或直接用它。
            </p>
          )}
        </div>
        {missingSubjects.length > 0 && (
          <div className="kd-field">
            <label>常用学科</label>
            <div className="kd-chips">
              {missingSubjects.map((subject) => (
                <button key={subject} onClick={() => setSubjName(subject)}>
                  {subject}
                </button>
              ))}
            </div>
          </div>
        )}
        <p className="kd-hint" style={{ textAlign: 'left', margin: 0 }}>
          建好马上能传资料，名字会同步出现在问作业的学科筛选、练习中心和报告里。<br />
          一个学科就是一本资料库，名字重复会合并到同一本。
        </p>
      </Sheet>

      <Sheet open={subjMode === 'manage'} title="管理学科" onClose={() => setSubjMode('')}>
        <p className="kd-hint" style={{ textAlign: 'left', marginTop: 0 }}>
          改名只换显示名和库名，材料、错题、练习、报告口径跟着走，记录不丢；删除会连带清掉这个学科的东西。
        </p>
        <div className="kd-subj-manage">
          {data.subjects.map((item) => (
            <div className="kd-subj-mrow" key={item.subject}>
              <div className="sm">
                {renaming === item.subject ? (
                  <div className="kd-unit-edit">
                    <input
                      className="kd-input"
                      value={renameValue}
                      maxLength={10}
                      autoFocus
                      onChange={(e) => setRenameValue(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void renameSubject(item.subject);
                        if (e.key === 'Escape') setRenaming('');
                      }}
                    />
                    <button
                      className="kd-btn primary small"
                      disabled={busy || !renameValue.trim()}
                      onClick={() => void renameSubject(item.subject)}
                    >
                      确定
                    </button>
                    <button className="kd-btn ghost small" onClick={() => setRenaming('')}>
                      取消
                    </button>
                  </div>
                ) : (
                  <>
                    <b>{item.subject}</b>
                    <small>
                      {item.count} 份材料（{item.citableCount} 份可引用）·{' '}
                      {item.unitCount ? `${item.unitCount} 个单元 · 已掌握 ${item.unitsDone}` : '没定单元'}
                      {item.currentUnit ? ` · 在学：${item.currentUnit}` : ''}
                      {item.unresolvedMistakes ? ` · ${item.unresolvedMistakes} 道待订正` : ''}
                      {item.practiceCount ? ` · 练过 ${item.practiceCount} 组` : ''}
                    </small>
                  </>
                )}
              </div>
              <div className="ops">
                <button
                  className="kd-btn ghost small"
                  onClick={() => {
                    setRenaming(item.subject);
                    setRenameValue(item.subject);
                  }}
                >
                  改名
                </button>
                <button
                  className="kd-btn ghost small"
                  onClick={() => {
                    setDelTarget(item);
                    setDelConfirm('');
                  }}
                >
                  删除
                </button>
              </div>
            </div>
          ))}
          {!data.subjects.length && <div className="kd-empty">还没有学科，点上面「＋ 新建学科」建一个。</div>}
        </div>
      </Sheet>

      <Sheet open={Boolean(delTarget)} title={`删除学科「${delTarget?.subject || ''}」`} onClose={() => setDelTarget(null)}>
        {delTarget && (
          <>
            <ul className="kd-impact">
              <li>删：{delTarget.count} 份材料与解析出的向量、{delTarget.unitCount} 个单元与它们的进度记录</li>
              <li>删：这个学科的 {delTarget.unresolvedMistakes} 道待订正错题与 {delTarget.practiceCount} 组练习</li>
              <li>不删：孩子档案、其他学科、讲题会话里已经写下的历史文字</li>
              {delTarget.citableCount > 0 && <li>注意：其中 {delTarget.citableCount} 份正在被讲解引用，删了讲解就找不到依据了</li>}
            </ul>
            <div className="kd-field" style={{ marginTop: 12 }}>
              <label>输入学科名「{delTarget.subject}」确认</label>
              <input
                className="kd-input"
                value={delConfirm}
                placeholder={delTarget.subject}
                onChange={(e) => setDelConfirm(e.target.value)}
              />
            </div>
            <div style={{ display: 'flex', gap: 10, marginTop: 12 }}>
              <button className="kd-btn ghost grow" onClick={() => setDelTarget(null)}>
                取消
              </button>
              <button
                className="kd-btn danger grow"
                disabled={busy || delConfirm.trim() !== delTarget.subject}
                onClick={() => void removeSubject()}
              >
                {busy ? '删除中…' : '删除学科'}
              </button>
            </div>
          </>
        )}
      </Sheet>

      <ChildForm
        open={editOpen}
        target={editTarget}
        onClose={() => setEditOpen(false)}
        onSaved={(message) => {
          flash(message);
          void load();
          window.dispatchEvent(new Event('aihub:children'));
        }}
      />

      <Sheet
        open={pinOpen}
        title="家长 PIN"
        onClose={() => setPinOpen(false)}
        footer={
          <>
            <button className="kd-btn ghost" onClick={() => setPinOpen(false)}>
              取消
            </button>
            <button className="kd-btn primary" disabled={busy} onClick={() => void savePin()}>
              保存
            </button>
          </>
        }
      >
        <p className="kd-hint" style={{ textAlign: 'left', marginTop: 0 }}>
          设置后，孩子点「返回家长界面」需要输入 4 位数字。留空保存即可关闭。
        </p>
        <div className="kd-field">
          <label>4 位数字 PIN</label>
          <input
            className="kd-input"
            inputMode="numeric"
            maxLength={4}
            value={pinValue}
            placeholder={data.child.hasPin ? '输入新的 PIN，或留空关闭' : '比如 1234'}
            onChange={(e) => setPinValue(e.target.value.replace(/\D/g, ''))}
          />
        </div>
      </Sheet>

      <Sheet
        open={deleteOpen}
        title={`删除 ${data.child.name}`}
        onClose={() => setDeleteOpen(false)}
        footer={
          <>
            <button className="kd-btn ghost" onClick={() => setDeleteOpen(false)}>
              取消
            </button>
            <button className="kd-btn danger" disabled={busy} onClick={() => void removeChild()}>
              确认删除
            </button>
          </>
        }
      >
        <p style={{ fontSize: 13, lineHeight: 1.7 }}>
          会同时删除这个孩子的全部资料库、材料和讲题记录，无法恢复。请输入孩子的名字「{data.child.name}」确认。
        </p>
        <div className="kd-field" style={{ marginTop: 10 }}>
          <input
            className="kd-input"
            value={confirmName}
            placeholder={data.child.name}
            onChange={(e) => setConfirmName(e.target.value)}
          />
        </div>
      </Sheet>

      <Toast text={toast} />
    </div>
  );
}
