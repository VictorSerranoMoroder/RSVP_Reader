import { useState } from 'react';
import { api } from '../lib/api.js';
import { t, errorText } from '../i18n/index.js';
import Logo from '../components/Logo.jsx';

export default function LoginPage({ onLogin }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('/api/auth/login', { method: 'POST', body: { username, password, remember } });
      await onLogin();
    } catch (err) {
      const key = `login.errors.${err.code}`;
      const msg = t(key, { seconds: err.body?.retryAfter ?? 60 });
      setError(msg === key ? errorText(err) : msg);
      setBusy(false);
    }
  }

  return (
    <main className="login-screen" id="main">
      <div className="login-card card">
        <div className="login-brand">
          <Logo size={48} />
          <h1>{t('app.name')}</h1>
          <p className="muted">{t('login.subtitle')}</p>
        </div>
        <form onSubmit={submit} noValidate>
          <h2 className="visually-hidden">{t('login.title')}</h2>
          {error && (
            <div className="alert alert-error" role="alert">
              {error}
            </div>
          )}
          <div className="field">
            <label htmlFor="login-username">{t('login.username')}</label>
            <input
              id="login-username"
              name="username"
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck="false"
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoFocus
            />
          </div>
          <div className="field">
            <label htmlFor="login-password">{t('login.password')}</label>
            <input
              id="login-password"
              name="password"
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          <label className="check">
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
            <span>{t('login.remember')}</span>
          </label>
          <button className="btn btn-primary btn-block" type="submit" disabled={busy}>
            {busy ? t('login.submitting') : t('login.submit')}
          </button>
          <p className="muted small center">{t('login.noAccount')}</p>
        </form>
      </div>
    </main>
  );
}
