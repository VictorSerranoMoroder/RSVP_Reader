import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api.js';
import { useAuth, usePrefs, useToast } from '../lib/context.jsx';
import { navigate, Link } from '../lib/router.jsx';
import { t, errorText, formatDate, formatBytes, formatNumber, formatDuration } from '../i18n/index.js';
import Icon from '../components/Icon.jsx';
import Menu from '../components/Menu.jsx';
import BookCover from '../components/BookCover.jsx';
import EditBookDialog from '../components/EditBookDialog.jsx';
import { ConfirmDialog } from '../components/Modal.jsx';
import { useUploads, UploadList, DropZone } from '../components/Uploads.jsx';

const SORTS = {
  recent: (a, b) => (b.progress?.updatedAt ?? 0) - (a.progress?.updatedAt ?? 0) || b.createdAt - a.createdAt,
  added: (a, b) => b.createdAt - a.createdAt,
  title: (a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base', numeric: true }),
  author: (a, b) =>
    (a.author ? 0 : 1) - (b.author ? 0 : 1) ||
    (a.author || '').localeCompare(b.author || '', undefined, { sensitivity: 'base' }) ||
    a.title.localeCompare(b.title),
  progress: (a, b) => (b.progress?.percent ?? 0) - (a.progress?.percent ?? 0),
};

const readingState = (b) => (b.progress?.finished ? 'finished' : b.progress && b.progress.wordIndex > 0 ? 'reading' : 'unread');

/**
 * The library (FR-LIB-*). With `adminUserId`, an admin manages another user's
 * library (FR-ADM-06/07).
 */
export default function LibraryPage({ adminUserId }) {
  const { me } = useAuth();
  const { prefs, setPrefs } = usePrefs();
  const toast = useToast();
  const [books, setBooks] = useState(null);
  const [owner, setOwner] = useState(null);
  const [error, setError] = useState(null);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('all');
  const [tag, setTag] = useState('');
  const [editing, setEditing] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const [busy, setBusy] = useState(false);
  const admin = !!adminUserId;
  const view = prefs.libraryView;
  const sort = prefs.librarySort;

  const listUrl = admin ? `/api/admin/users/${adminUserId}/books` : '/api/books';
  const load = useCallback(async () => {
    try {
      const data = await api(listUrl);
      if (admin) {
        setOwner(data.user);
        setBooks(data.books);
      } else setBooks(data);
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, [listUrl, admin]);

  useEffect(() => {
    load();
  }, [load]);

  // Poll while books are processing (FR-LIB-04).
  const processing = books?.some((b) => b.status === 'processing');
  useEffect(() => {
    if (!processing) return;
    const id = setInterval(load, 2000);
    return () => clearInterval(id);
  }, [processing, load]);

  const uploads = useUploads({
    url: listUrl,
    maxUploadMb: me?.config?.maxUploadMb ?? 200,
    onUploaded: () => load(),
  });

  const allTags = useMemo(() => [...new Set((books || []).flatMap((b) => b.tags || []))].sort(), [books]);

  const shown = useMemo(() => {
    if (!books) return [];
    const q = query.trim().toLowerCase();
    return books
      .filter((b) => !q || b.title.toLowerCase().includes(q) || (b.author || '').toLowerCase().includes(q))
      .filter((b) => status === 'all' || readingState(b) === status)
      .filter((b) => !tag || (b.tags || []).includes(tag))
      .sort(SORTS[sort] || SORTS.recent);
  }, [books, query, status, tag, sort]);

  const replaceBook = (b) => setBooks((bs) => bs.map((x) => (x.id === b.id ? { ...x, ...b, progress: admin ? x.progress : b.progress } : x)));

  async function runConfirm() {
    if (!confirm) return;
    setBusy(true);
    try {
      await confirm.action();
      setConfirm(null);
    } catch (err) {
      toast(errorText(err), { type: 'error' });
    } finally {
      setBusy(false);
    }
  }

  const actions = (b) => {
    const open = b.status === 'ready' && !admin;
    return [
      open && { label: b.progress ? t('library.continue') : t('library.read'), icon: 'play', onSelect: () => navigate(`/read/${b.id}`) },
      { label: t('library.editDetails'), icon: 'edit', onSelect: () => setEditing(b) },
      { label: t('library.download'), icon: 'download', href: `/api/books/${b.id}/file`, download: b.originalFilename },
      !admin &&
        b.status === 'ready' &&
        !b.progress?.finished && {
          label: t('library.markFinished'),
          icon: 'check',
          onSelect: async () => {
            const p = await api(`/api/books/${b.id}/progress`, { method: 'PUT', body: { finished: true } }).catch((e) => toast(errorText(e), { type: 'error' }));
            if (p) replaceBook({ ...b, progress: p });
          },
        },
      !admin &&
        b.progress && {
          label: t('library.markUnread'),
          icon: 'refresh',
          onSelect: async () => {
            await api(`/api/books/${b.id}/progress`, { method: 'DELETE' }).catch((e) => toast(errorText(e), { type: 'error' }));
            replaceBook({ ...b, progress: null });
            setBooks((bs) => bs.map((x) => (x.id === b.id ? { ...x, progress: null } : x)));
          },
        },
      admin &&
        b.progress && {
          label: t('library.resetProgress'),
          icon: 'refresh',
          onSelect: () =>
            setConfirm({
              title: t('library.resetConfirmTitle'),
              text: t('library.resetConfirmText', { title: b.title }),
              label: t('library.resetProgress'),
              action: async () => {
                await api(`/api/admin/users/${adminUserId}/books/${b.id}/progress`, { method: 'DELETE' });
                setBooks((bs) => bs.map((x) => (x.id === b.id ? { ...x, progress: null } : x)));
              },
            }),
        },
      (b.status === 'failed' || b.status === 'no_text') && {
        label: t('library.retryProcessing'),
        icon: 'refresh',
        onSelect: async () => {
          await api(`/api/books/${b.id}/reprocess`, { method: 'POST' }).catch((e) => toast(errorText(e), { type: 'error' }));
          load();
        },
      },
      {
        label: t('library.deleteBook'),
        icon: 'trash',
        danger: true,
        onSelect: () =>
          setConfirm({
            title: t('library.deleteConfirmTitle'),
            text: t('library.deleteConfirmText', { title: b.title }),
            label: t('app.delete'),
            action: async () => {
              await api(admin ? `/api/admin/users/${adminUserId}/books/${b.id}` : `/api/books/${b.id}`, { method: 'DELETE' });
              setBooks((bs) => bs.filter((x) => x.id !== b.id));
              toast(t('library.deleted'));
            },
          }),
      },
    ];
  };

  const title = admin ? (owner ? t('library.titleOf', { name: owner.username }) : t('library.title')) : t('library.title');
  const used = admin ? null : me?.storageUsedBytes;

  return (
    <div className="page library">
      <div className="page-head">
        <div>
          {admin && (
            <Link to="/admin" className="back-link">
              <Icon name="back" size={18} /> {t('admin.users')}
            </Link>
          )}
          <h1>{title}</h1>
          {!admin && me?.user?.storageQuotaBytes != null && (
            <p className="muted small">
              {t('library.storageQuota', { used: formatBytes(used), quota: formatBytes(me.user.storageQuotaBytes) })}
            </p>
          )}
        </div>
      </div>

      <DropZone onFiles={uploads.add} />
      <UploadList items={uploads.items} onClear={uploads.clearFinished} />

      {books && books.length > 0 && (
        <div className="toolbar" role="search">
          <div className="search">
            <Icon name="search" size={18} />
            <input
              type="search"
              placeholder={t('library.search')}
              aria-label={t('library.search')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <label className="select-label">
            <span className="visually-hidden">{t('library.filter')}</span>
            <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label={t('library.filter')}>
              <option value="all">{t('library.filterAll')}</option>
              <option value="unread">{t('library.filterUnread')}</option>
              <option value="reading">{t('library.filterReading')}</option>
              <option value="finished">{t('library.filterFinished')}</option>
            </select>
          </label>
          {allTags.length > 0 && (
            <select value={tag} onChange={(e) => setTag(e.target.value)} aria-label={t('library.tag')}>
              <option value="">{t('library.allTags')}</option>
              {allTags.map((x) => (
                <option key={x} value={x}>
                  {x}
                </option>
              ))}
            </select>
          )}
          <select value={sort} onChange={(e) => setPrefs({ librarySort: e.target.value })} aria-label={t('library.sort')}>
            <option value="recent">{t('library.sortRecent')}</option>
            <option value="added">{t('library.sortAdded')}</option>
            <option value="title">{t('library.sortTitle')}</option>
            <option value="author">{t('library.sortAuthor')}</option>
            <option value="progress">{t('library.sortProgress')}</option>
          </select>
          <div className="segmented" role="group" aria-label={t('library.viewGrid') + ' / ' + t('library.viewList')}>
            <button
              type="button"
              className={view === 'grid' ? 'active' : ''}
              aria-pressed={view === 'grid'}
              onClick={() => setPrefs({ libraryView: 'grid' })}
              aria-label={t('library.viewGrid')}
              title={t('library.viewGrid')}
            >
              <Icon name="grid" size={18} />
            </button>
            <button
              type="button"
              className={view === 'list' ? 'active' : ''}
              aria-pressed={view === 'list'}
              onClick={() => setPrefs({ libraryView: 'list' })}
              aria-label={t('library.viewList')}
              title={t('library.viewList')}
            >
              <Icon name="list" size={18} />
            </button>
          </div>
        </div>
      )}

      {error && (
        <div className="alert alert-error" role="alert">
          {errorText(error)}{' '}
          <button className="btn btn-sm" onClick={load}>
            {t('app.retry')}
          </button>
        </div>
      )}
      {!books && !error && <p className="muted">{t('app.loading')}</p>}
      {books && books.length === 0 && (
        <div className="empty">
          <Icon name="book" size={40} />
          <h2>{t('library.empty')}</h2>
          <p className="muted">{t('library.emptyHint')}</p>
        </div>
      )}
      {books && books.length > 0 && shown.length === 0 && <p className="muted">{t('library.noMatches')}</p>}

      {shown.length > 0 && (
        <ul className={view === 'list' ? 'book-list' : 'book-grid'}>
          {shown.map((b) => (
            <BookItem key={b.id} book={b} view={view} admin={admin} actions={actions(b)} />
          ))}
        </ul>
      )}

      <EditBookDialog
        book={editing}
        onClose={() => setEditing(null)}
        onSaved={(b) => {
          replaceBook(b);
          setEditing(null);
          toast(t('app.saved'));
        }}
      />
      <ConfirmDialog
        open={!!confirm}
        title={confirm?.title}
        text={confirm?.text}
        confirmLabel={confirm?.label}
        busy={busy}
        onConfirm={runConfirm}
        onClose={() => setConfirm(null)}
      />
    </div>
  );
}

function BookItem({ book: b, view, admin, actions }) {
  const ready = b.status === 'ready';
  const pct = b.progress ? Math.round(b.progress.percent) : 0;
  const href = ready && !admin ? `/read/${b.id}` : null;
  const statusLabel = b.status !== 'ready' ? t(`library.status.${b.status}`) : null;
  const progressText = b.progress?.finished
    ? t('library.finished')
    : b.progress
      ? t('library.progress', { percent: pct })
      : t('library.notStarted');
  const Title = href ? (
    <Link to={href} className="book-title-link">
      {b.title}
    </Link>
  ) : (
    <span>{b.title}</span>
  );

  return (
    <li className={`book ${view} status-${b.status}`}>
      {view === 'grid' ? (
        <>
          <div className="book-cover-wrap">
            {href ? (
              <Link to={href} tabIndex={-1} aria-hidden="true">
                <BookCover book={b} />
              </Link>
            ) : (
              <BookCover book={b} />
            )}
            {statusLabel && <span className={`badge badge-${b.status}`}>{statusLabel}</span>}
          </div>
          <div className="book-meta">
            <h3 className="book-title">{Title}</h3>
            <p className="book-author muted">{b.author || t('library.unknownAuthor')}</p>
            {ready && <ProgressLine book={b} pct={pct} text={progressText} />}
            {b.status === 'no_text' && <p className="small muted">{t('library.noTextHelp')}</p>}
            {b.status === 'failed' && b.errorMessage && <p className="small error-text">{b.errorMessage}</p>}
          </div>
          <Menu label={t('library.actions', { title: b.title })} items={actions} className="book-menu" />
        </>
      ) : (
        <>
          <BookCover book={b} className="cover-sm" />
          <div className="book-meta">
            <h3 className="book-title">{Title}</h3>
            <p className="book-author muted">{b.author || t('library.unknownAuthor')}</p>
            {statusLabel && <span className={`badge badge-inline badge-${b.status}`}>{statusLabel}</span>}
            {b.status === 'failed' && b.errorMessage && <p className="small error-text">{b.errorMessage}</p>}
          </div>
          <div className="book-list-progress">{ready && <ProgressLine book={b} pct={pct} text={progressText} />}</div>
          <Menu label={t('library.actions', { title: b.title })} items={actions} className="book-menu" />
        </>
      )}
    </li>
  );
}

function ProgressLine({ book: b, pct, text }) {
  const p = b.progress;
  return (
    <div className="book-progress">
      <div className="bar" aria-hidden="true">
        <span style={{ width: `${p?.finished ? 100 : pct}%` }} />
      </div>
      <p className="small muted">
        {text}
        {p?.updatedAt ? ` · ${t('library.lastRead', { date: formatDate(p.updatedAt) })}` : ''}
      </p>
      {p?.timeReadMs > 60000 && (
        <p className="small muted">
          {t('library.stats', { time: formatDuration(p.timeReadMs), words: formatNumber(p.wordsRead), wpm: p.averageWpm })}
        </p>
      )}
    </div>
  );
}
