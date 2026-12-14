import PasswordForm from '../components/PasswordForm.jsx';
import Logo from '../components/Logo.jsx';
import { useAuth } from '../lib/context.jsx';
import { t } from '../i18n/index.js';

/** Shown instead of the app while the user must choose a new password (FR-AUTH-08). */
export default function ChangePasswordPage({ onDone }) {
  const { logout } = useAuth();
  return (
    <main className="login-screen" id="main">
      <div className="login-card card">
        <div className="login-brand">
          <Logo size={40} />
          <h1>{t('password.forcedTitle')}</h1>
          <p className="muted">{t('password.forcedText')}</p>
        </div>
        <PasswordForm onDone={onDone} />
        <p className="center">
          <button type="button" className="btn btn-ghost" onClick={logout}>
            {t('nav.signOut')}
          </button>
        </p>
      </div>
    </main>
  );
}
