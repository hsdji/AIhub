import { useEffect, useState } from 'react';

/** Per-conversation text drafts survive refresh within this browser session. */
export function useDraft(key: string) {
  const storageKey = `aihub:draft:${key}`;
  const read = () => { try { return sessionStorage.getItem(storageKey) || ''; } catch { return ''; } };
  const [value, setValue] = useState(read);
  const [loadedKey, setLoadedKey] = useState(storageKey);
  useEffect(() => { setValue(read()); setLoadedKey(storageKey); }, [storageKey]);
  useEffect(() => {
    if (loadedKey !== storageKey) return;
    try { if (value) sessionStorage.setItem(storageKey, value); else sessionStorage.removeItem(storageKey); } catch { /* storage unavailable */ }
  }, [storageKey, loadedKey, value]);
  return [value, setValue] as const;
}
