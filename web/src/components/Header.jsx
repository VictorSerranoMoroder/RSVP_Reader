import { useEffect, useState } from 'react';
import { Link } from '../lib/router.jsx';
import { useAuth } from '../lib/context.jsx';
import { t } from '../i18n/index.js';
import Icon from './Icon.jsx';
import Logo from './Logo.jsx';

export default function Header({ path }) {
  const { user, logout } = useAuth();
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);

  const links = [
    { to: '/', label: t('nav.library'), icon: 'book', active: path === '/' || path === '/library' || path === '/add' || path.startsWith('/article/') },
    { to: '/calibre', label: t('nav.calibre'), icon: 'server', active: path === '/calibre' },
    { to: '/settings', label: t('nav.settings'), icon: 'settings', active: path === '/settings' },
  ];
  if (user.role === 'admin') {
    links.push({ to: '/admin', label: t('nav.admin'), icon: 'shield', active: path.startsWith('/admin') });
  }

  return (
    <>
      <header className="topbar">
        <Link to="/" className="brand">
          <Logo />
          <span>{t('app.name')}</span>
        </Link>
        <nav aria-label={t('nav.mainNav')} className="topnav">
          {links.map((l) => (
            <Link key={l.to} to={l.to} className={`nav-link ${l.active ? 'active' : ''}`} aria-current={l.active ? 'page' : undefined}>
              <Icon name={l.icon} size={20} />
              <span className="nav-label">{l.label}</span>
            </Link>
          ))}
          <button type="button" className="nav-link" onClick={logout}>
            <Icon name="logout" size={20} />
            <span className="nav-label">{t('nav.signOut')}</span>
          </button>
        </nav>
      </header>
      {!online && (
        <div className="offline-banner" role="status">
          {t('app.offline')}
        </div>
      )}
    </>
  );
}
