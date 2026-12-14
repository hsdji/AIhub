import { useEffect, useState } from 'react';
import {
  CHILD_COLORS,
  GRADE_OPTIONS,
  avatarInk,
  childInitial,
  kidsApi,
  type ChildProfileInput,
} from './api';
import { Sheet } from './ui';

export interface ChildFormTarget {
  id?: string;
  name?: string;
  grade?: string;
  avatar?: string;
  color?: string;
}

const EMPTY = { name: '', grade: '一年级', avatar: '', color: CHILD_COLORS[0] };

/**
 * 添加 / 编辑孩子档案共用一套字段：姓名、年级、头像字、颜色。
 * 学科不在这里改——资料库按「孩子 × 学科」分库，去资料库页增减；
 * 头像只有文字 + 颜色，不上传图片。
 */
export default function ChildForm({
  open,
  target,
  onClose,
  onSaved,
}: {
  open: boolean;
  target: ChildFormTarget | null;
  onClose: () => void;
  onSaved: (message: string, childId?: string) => void;
}) {
  const editing = Boolean(target?.id);
  const [form, setForm] = useState(EMPTY);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setError('');
    setForm({
      name: target?.name ?? '',
      grade: target?.grade || '一年级',
      avatar: target?.avatar ?? '',
      color: target?.color || CHILD_COLORS[0],
    });
  }, [open, target]);

  // 年级是自由文本，历史值（或手填的特殊值）不能在下拉里丢掉
  const grades = form.grade && !GRADE_OPTIONS.includes(form.grade) ? [form.grade, ...GRADE_OPTIONS] : GRADE_OPTIONS;
  const previewName = form.name.trim() || (editing ? target?.name || '' : '孩子');
  const previewAvatar = childInitial(previewName, form.avatar.trim() || undefined);

  const submit = async () => {
    const name = form.name.trim();
    if (!name) {
      setError('先填孩子的名字');
      return;
    }
    const payload: ChildProfileInput = {
      name,
      grade: form.grade,
      avatar: form.avatar.trim().slice(0, 2),
      color: form.color,
    };
    setSaving(true);
    setError('');
    try {
      if (editing && target?.id) {
        await kidsApi.updateChild(target.id, payload);
        onSaved(`已保存 · ${name} 的资料已更新`, target.id);
      } else {
        const created = await kidsApi.createChild(payload);
        onSaved(`已添加 ${name}`, created.id);
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Sheet
      open={open}
      title={editing ? '编辑孩子信息' : '添加孩子'}
      onClose={onClose}
      footer={
        <>
          <button className="kd-btn ghost" onClick={onClose}>
            取消
          </button>
          <button className="kd-btn primary" disabled={saving || !form.name.trim()} onClick={() => void submit()}>
            {saving ? '保存中…' : '保存'}
          </button>
        </>
      }
    >
      <div className="kd-form-2">
        <div className="kd-field">
          <label>姓名（最多 20 字）</label>
          <input
            className="kd-input"
            value={form.name}
            maxLength={20}
            placeholder="比如：小明"
            onChange={(e) => setForm((prev) => ({ ...prev, name: e.target.value }))}
          />
        </div>
        <div className="kd-field">
          <label>年级（影响讲题深度）</label>
          <select
            className="kd-select"
            value={form.grade}
            onChange={(e) => setForm((prev) => ({ ...prev, grade: e.target.value }))}
          >
            {grades.map((grade) => (
              <option key={grade} value={grade}>
                {grade}
              </option>
            ))}
          </select>
        </div>
        <div className="kd-field">
          <label>头像字（1–2 字，留空取名字首字）</label>
          <input
            className="kd-input"
            value={form.avatar}
            maxLength={2}
            placeholder="不填自动取"
            onChange={(e) => setForm((prev) => ({ ...prev, avatar: e.target.value }))}
          />
        </div>
        <div className="kd-field">
          <label>卡片颜色</label>
          <div className="kd-swatches">
            {CHILD_COLORS.map((color) => (
              <button
                key={color}
                type="button"
                className={`kd-sw${form.color === color ? ' on' : ''}`}
                style={{ background: color }}
                onClick={() => setForm((prev) => ({ ...prev, color }))}
                aria-label={`选择颜色 ${color}`}
              />
            ))}
          </div>
        </div>
      </div>

      <div className="kd-preview">
        <span className="kd-avatar" style={{ width: 44, height: 44, fontSize: 18, background: form.color, color: avatarInk(form.color) }}>
          {previewAvatar}
        </span>
        <div>
          <b>{previewName}</b>
          <small>{form.grade} · 学科在资料库里增减</small>
        </div>
      </div>

      {error && <div className="kd-error">{error}</div>}

      <p className="kd-hint" style={{ textAlign: 'left' }}>
        {editing
          ? '改名只动显示名和资料库的库名，已上传的材料、错题、讲题记录都跟着这个档案走，不会丢。'
          : '创建后直接进入这个孩子的资料库，接着就能传教材和词表。'}
        <br />
        一~六年级都有对应的讲题深度；年级之外的写法（例如「三年级二班」）会原样告诉模型。
      </p>
    </Sheet>
  );
}
