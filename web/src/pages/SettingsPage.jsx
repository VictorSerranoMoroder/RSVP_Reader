import { useEffect, useState } from 'react';
import { api } from '../lib/api.js';
import { useAuth, usePrefs, useToast } from '../lib/context.jsx';
import { t, errorText, formatDate, formatDuration, formatNumber } from '../i18n/index.js';
import PasswordForm from '../components/PasswordForm.jsx';
import { ThemePicker, AccentPicker, ReadingOptions, TimingOptions, HapticOptions } from '../components/ReadingSettings.jsx';

export default function SettingsPage() {
  const { user } = useAuth();
  const { prefs, setPrefs } = usePrefs();
  return (
    <div className="page settings">
      <h1>{t('settings.title')}</h1>
      <div className="settings-grid">
        <section className="card" aria-labelledby="s-appearance">
          <h2 id="s-appearance">{t('settings.appearance')}</h2>
          <ThemePicker label={t('settings.theme')} value={prefs.theme} onChange={(v) => setPrefs({ theme: v })} />
          <ThemePicker label={t('settings.readerTheme')} includeSame value={prefs.readerTheme} onChange={(v) => setPrefs({ readerTheme: v })} />
          <AccentPicker />
        </section>
        <section className="card" aria-labelledby="s-reading">
          <h2 id="s-reading">{t('settings.reading')}</h2>
          <ReadingOptions />
        </section>
        <section className="card" aria-labelledby="s-timing">
          <h2 id="s-timing">{t('settings.timing')}</h2>
          <TimingOptions />
          <h2 className="mt" id="s-haptics">
            {t('settings.haptics')}
          </h2>
          <HapticOptions />
        </section>
        <section className="card" aria-labelledby="s-account">
          <h2 id="s-account">{t('settings.account')}</h2>
          <p className="muted">{t('settings.signedInAs', { username: user.username })}</p>
          <Stats />
          <h3 className="mt">{t('password.title')}</h3>
          <PasswordForm />
          <Sessions />
        </section>
      </div>
    </div>
  );
}

function Stats() {
  const [s, setS] = useState(null);
  useEffect(() => {
    api('/api/me/stats').then(setS).catch(() => {});
  }, []);
  if (!s || !s.timeReadMs) return null;
  return (
    <div className="mt">
      <h3>{t('settings.stats')}</h3>
      <p className="muted">
        {t('settings.statsLine', {
          time: formatDuration(s.timeReadMs),
          words: formatNumber(s.wordsRead),
          wpm: s.averageWpm,
          finished: s.booksFinished,
        })}
      </p>
    </div>
  );
}

function Sessions() {
  const [list, setList] = useState([]);
  const toast = useToast();
  const load = () => api('/api/me/sessions').then(setList).catch(() => {});
  useEffect(() => {
    load();
  }, []);
  return (
    <div className="mt">
      <h3>{t('settings.sessions')}</h3>
      <ul className="session-list">
        {list.map((s) => (
          <li key={s.id} className="row between">
            <div>
              <strong>{s.device}</strong>
              {s.current && <span className="badge badge-inline">{t('settings.thisDevice')}</span>}
              <div className="small muted">
                {t('settings.lastSeen', { date: formatDate(s.lastSeenAt) })}
                {s.ip ? ` · ${s.ip}` : ''}
              </div>
            </div>
            {!s.current && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={async () => {
                  await api(`/api/me/sessions/${s.id}`, { method: 'DELETE' }).catch((e) => toast(errorText(e), { type: 'error' }));
                  load();
                }}
              >
                {t('settings.endSession')}
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
