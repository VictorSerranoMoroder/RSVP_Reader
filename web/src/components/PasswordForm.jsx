import { useId, useState } from 'react';
import { api } from '../lib/api.js';
import { useAuth } from '../lib/context.jsx';
import { t, errorText } from '../i18n/index.js';

export default function PasswordForm({ onDone }) {
  const { me } = useAuth();
  const min = me?.config?.minPasswordLength ?? 10;
  const id = useId();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [done, setDone] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setError(null);
    setDone(false);
    if ([...next].length < min) return setError(t('password.tooShort', { min }));
    if (next !== confirm) return setError(t('password.mismatch'));
    setBusy(true);
    try {
      await api('/api/me/password', { method: 'PATCH', body: { currentPassword: current, newPassword: next } });
      setCurrent('');
      setNext('');
      setConfirm('');
      setDone(true);
      onDone?.();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} noValidate className="stack">
      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}
      {done && (
        <div className="alert alert-success" role="status">
          {t('password.changed')}
        </div>
      )}
      <div className="field">
        <label htmlFor={`${id}-cur`}>{t('password.current')}</label>
        <input id={`${id}-cur`} type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required />
      </div>
      <div className="field">
        <label htmlFor={`${id}-new`}>{t('password.new')}</label>
        <input
          id={`${id}-new`}
          type="password"
          autoComplete="new-password"
          value={next}
          onChange={(e) => setNext(e.target.value)}
          aria-describedby={`${id}-hint`}
          required
          minLength={min}
        />
        <p id={`${id}-hint`} className="hint">
          {t('password.hint', { min })}
        </p>
      </div>
      <div className="field">
        <label htmlFor={`${id}-confirm`}>{t('password.confirm')}</label>
        <input id={`${id}-confirm`} type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required />
      </div>
      <div>
        <button className="btn btn-primary" type="submit" disabled={busy}>
          {busy ? t('app.saving') : t('password.submit')}
        </button>
      </div>
    </form>
  );
}
