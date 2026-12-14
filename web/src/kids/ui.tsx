import { useEffect, useState, type ReactNode } from 'react';
import { childInitial } from './api';

export function Avatar({
  name,
  avatar,
  color,
  size = 44,
}: {
  name: string;
  avatar?: string;
  color?: string;
  size?: number;
}) {
  return (
    <span
      className="kd-avatar"
      style={{
        width: size,
        height: size,
        fontSize: Math.round(size * 0.4),
        background: color || '#FFC94A',
      }}
      aria-hidden
    >
      {childInitial(name, avatar)}
    </span>
  );
}

/** 给孩子页面套上专属底色，离开时自动恢复 */
export function useKidsBody(wide = false) {
  useEffect(() => {
    document.body.classList.add('kids-app');
    if (wide) document.body.classList.add('kids-wide');
    document.title = 'AIHub 儿童学习';
    return () => {
      document.body.classList.remove('kids-app');
      document.body.classList.remove('kids-wide');
    };
  }, [wide]);
}

export function Sheet({
  open,
  title,
  onClose,
  children,
  footer,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="kd-mask" onClick={onClose}>
      <div className="kd-sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={title}>
        <header className="kd-sheet-head">
          <h3>{title}</h3>
          <button className="kd-icon-btn" onClick={onClose} aria-label="关闭">
            ✕
          </button>
        </header>
        <div className="kd-sheet-body">{children}</div>
        {footer && <footer className="kd-sheet-foot">{footer}</footer>}
      </div>
    </div>
  );
}

export function Toast({ text }: { text: string }) {
  if (!text) return null;
  return <div className="kd-toast">{text}</div>;
}

/**
 * 家长锁：4 位数字键盘。孩子端点“返回家长界面”时使用；
 * 没有设置 PIN 的孩子直接放行（由调用方决定是否打开）。
 */
export function PinPad({
  open,
  childId,
  onCancel,
  onSuccess,
  verify,
}: {
  open: boolean;
  childId: string;
  onCancel: () => void;
  onSuccess: () => void;
  verify: (childId: string, pin: string) => Promise<{ ok: boolean; required?: boolean }>;
}) {
  const [digits, setDigits] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (open) {
      setDigits('');
      setError('');
      setBusy(false);
    }
  }, [open]);

  const submit = async (pin: string) => {
    setBusy(true);
    setError('');
    try {
      const result = await verify(childId, pin);
      if (result.ok) {
        onSuccess();
      } else {
        setError('PIN 不对，再试一次');
        setDigits('');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '验证失败，请重试');
      setDigits('');
    } finally {
      setBusy(false);
    }
  };

  const push = (value: string) => {
    if (busy || digits.length >= 4) return;
    const next = digits + value;
    setDigits(next);
    if (next.length === 4) void submit(next);
  };

  if (!open) return null;
  return (
    <div className="kd-mask kd-pin-mask">
      <div className="kd-pin-card">
        <h4>请输入家长 PIN</h4>
        <p>4 位数字</p>
        <div className={`kd-pin-dots ${error ? 'err' : ''}`}>
          {[0, 1, 2, 3].map((i) => (
            <i key={i} className={i < digits.length ? 'f' : ''} />
          ))}
        </div>
        <div className={`kd-keypad ${busy ? 'busy' : ''}`}>
          {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((key) => (
            <button key={key} onClick={() => push(key)}>
              {key}
            </button>
          ))}
          <button onClick={() => setDigits((prev) => prev.slice(0, -1))} aria-label="删除">
            删
          </button>
          <button onClick={() => push('0')}>0</button>
          <button onClick={() => digits && void submit(digits)} aria-label="确认">
            进
          </button>
        </div>
        {error && <div className="kd-pin-error">{error}</div>}
        <button className="kd-pin-cancel" onClick={onCancel}>
          取消，回到孩子界面
        </button>
      </div>
    </div>
  );
}

/** 顶部返回 + 标题的小页头 */
export function KidsHead({
  title,
  onBack,
  right,
}: {
  title: ReactNode;
  onBack?: () => void;
  right?: ReactNode;
}) {
  return (
    <div className="kd-head">
      {onBack ? (
        <button className="kd-round-btn" onClick={onBack} aria-label="返回">
          ‹
        </button>
      ) : (
        <span className="kd-round-btn ghost" aria-hidden>
          AI
        </span>
      )}
      <h3>{title}</h3>
      <div className="kd-head-right">{right}</div>
    </div>
  );
}
