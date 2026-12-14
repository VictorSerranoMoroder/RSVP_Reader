import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, setUnauthorizedHandler } from './lib/api.js';
import { AuthContext, PrefsProvider } from './lib/context.jsx';
import { applyAppTheme } from './lib/theme.js';
import { usePath, match, navigate, Link } from './lib/router.jsx';
import { t } from './i18n/index.js';
import { ToastProvider } from './components/Toasts.jsx';
import Header from './components/Header.jsx';
import LoginPage from './pages/LoginPage.jsx';
import ChangePasswordPage from './pages/ChangePasswordPage.jsx';
import LibraryPage from './pages/LibraryPage.jsx';
import SettingsPage from './pages/SettingsPage.jsx';
import AdminUsersPage from './pages/AdminUsersPage.jsx';
import AdminAuditPage from './pages/AdminAuditPage.jsx';
import ReaderPage from './reader/ReaderPage.jsx';
import ArticlePage from './pages/ArticlePage.jsx';
import CalibrePage from './pages/CalibrePage.jsx';
import { ProgressSync } from './reader/progress.js';

export default function App() {
  const [state, setState] = useState({ status: 'loading' });
  const path = usePath();

  const loadSession = useCallback(async () => {
    try {
      const me = await api('/api/me');
      const prefs = await api('/api/me/preferences');
      applyAppTheme(prefs);
      setState({ status: 'auth', user: me.user, me, prefs });
      ProgressSync.flushPending().catch(() => {});
    } catch (err) {
      if (err.status === 401) setState({ status: 'anon' });
      else setState({ status: 'error', error: err });
    }
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => setState({ status: 'anon' }));
    loadSession();
    ProgressSync.watchOnline();
  }, [loadSession]);

  const logout = useCallback(async () => {
    try {
      await api('/api/auth/logout', { method: 'POST' });
    } catch {}
    setState({ status: 'anon' });
    navigate('/', { replace: true });
  }, []);

  const auth = useMemo(
    () => ({
      user: state.user,
      me: state.me,
      refresh: loadSession,
      logout,
      setUser: (user) => setState((s) => ({ ...s, user, me: { ...s.me, user } })),
    }),
    [state.user, state.me, loadSession, logout],
  );

  if (state.status === 'loading') {
    return (
      <div className="center-screen" aria-busy="true">
        <p className="muted">{t('app.loading')}</p>
      </div>
    );
  }
  if (state.status === 'error') {
    return (
      <div className="center-screen">
        <div className="card narrow">
          <p>{state.error?.code === 'network' ? t('errors.network') : t('app.error')}</p>
          <button className="btn btn-primary" onClick={loadSession}>
            {t('app.retry')}
          </button>
        </div>
      </div>
    );
  }
  if (state.status === 'anon') {
    return (
      <ToastProvider>
        <LoginPage onLogin={loadSession} />
      </ToastProvider>
    );
  }

  return (
    <AuthContext.Provider value={auth}>
      <PrefsProvider key={state.user.id} initial={state.prefs}>
        <ToastProvider>
          {state.user.mustChangePassword ? (
            <ChangePasswordPage forced onDone={loadSession} />
          ) : (
            <Routes path={path} user={state.user} />
          )}
        </ToastProvider>
      </PrefsProvider>
    </AuthContext.Provider>
  );
}

function Routes({ path, user }) {
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [path]);
  let m;
  if ((m = match('/read/:id', path))) return <ReaderPage key={m.id} bookId={m.id} />;
  let page;
  if (path === '/' || path === '/library') page = <LibraryPage />;
  else if (path === '/add') page = <LibraryPage key={location.search} initialUrl={new URLSearchParams(location.search).get('url') || null} />;
  else if (path === '/calibre') page = <CalibrePage key={location.search} />;
  else if ((m = match('/article/:id', path))) page = <ArticlePage key={m.id} bookId={m.id} />;
  else if (path === '/settings') page = <SettingsPage />;
  else if (user.role === 'admin' && path === '/admin') page = <AdminUsersPage />;
  else if (user.role === 'admin' && path === '/admin/audit') page = <AdminAuditPage />;
  else if (user.role === 'admin' && (m = match('/admin/users/:id', path))) page = <LibraryPage key={m.id} adminUserId={m.id} />;
  else
    page = (
      <div className="page">
        <h1>{t('app.notFound')}</h1>
        <Link to="/" className="btn">
          {t('app.goHome')}
        </Link>
      </div>
    );
  return (
    <div className="app-shell">
      <a className="skip-link" href="#main">
        {t('app.skipToContent')}
      </a>
      <Header path={path} />
      <main id="main" tabIndex={-1}>
        {page}
      </main>
    </div>
  );
}
