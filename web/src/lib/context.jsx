import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api.js';
import { applyAppTheme } from './theme.js';

export const AuthContext = createContext(null);
export const PrefsContext = createContext(null);
export const ToastContext = createContext(() => {});

export const useAuth = () => useContext(AuthContext);
export const usePrefs = () => useContext(PrefsContext);
export const useToast = () => useContext(ToastContext);

function deepMerge(a, b) {
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && a[k] && typeof a[k] === 'object' ? { ...a[k], ...v } : v;
  }
  return out;
}

/**
 * Preferences are saved to the account (FR-PRG-06). Changes apply at once and
 * are sent to the server shortly after (debounced).
 */
export function PrefsProvider({ initial, children }) {
  const [prefs, setPrefsState] = useState(initial);
  const pending = useRef({});
  const timer = useRef(null);

  useEffect(() => {
    applyAppTheme(prefs);
  }, [prefs.theme, prefs.accentOverride]);

  const flush = useCallback(async () => {
    clearTimeout(timer.current);
    timer.current = null;
    const body = pending.current;
    pending.current = {};
    if (!Object.keys(body).length) return;
    try {
      await api('/api/me/preferences', { method: 'PUT', body });
    } catch {
      pending.current = deepMerge(body, pending.current);
    }
  }, []);

  const setPrefs = useCallback(
    (partial, { immediate = false } = {}) => {
      setPrefsState((p) => deepMerge(p, partial));
      pending.current = deepMerge(pending.current, partial);
      clearTimeout(timer.current);
      if (immediate) flush();
      else timer.current = setTimeout(flush, 500);
    },
    [flush],
  );

  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === 'hidden' && Object.keys(pending.current).length) {
        api('/api/me/preferences', { method: 'PUT', body: pending.current, keepalive: true }).catch(() => {});
        pending.current = {};
      }
    };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onHide);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onHide);
      flush();
    };
  }, [flush]);

  const value = useMemo(() => ({ prefs, setPrefs, flushPrefs: flush }), [prefs, setPrefs, flush]);
  return <PrefsContext.Provider value={value}>{children}</PrefsContext.Provider>;
}
