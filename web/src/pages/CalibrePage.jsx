import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { api } from '../lib/api.js';
import { useAuth, useToast } from '../lib/context.jsx';
import { navigate, Link } from '../lib/router.jsx';
import { t, errorText, formatNumber } from '../i18n/index.js';
import Icon from '../components/Icon.jsx';
import Modal, { ConfirmDialog } from '../components/Modal.jsx';

const PAGE_SIZE = 48;
const HUES = [12, 32, 160, 200, 220, 260, 290, 340];

/** Calibre: connections, browsing and importing (FR-CAL-*). */
export default function CalibrePage() {
  const { user, me } = useAuth();
  const toast = useToast();
  const admin = user.role === 'admin';
  const allowPersonal = admin || me?.config?.allowUserCalibreConnections !== false;
  const [conns, setConns] = useState(null);
  const [connId, setConnId] = useState(null);
  const [error, setError] = useState(null);
  const [editing, setEditing] = useState(null);
  const [users, setUsers] = useState([]);
  const [target, setTarget] = useState(() => new URLSearchParams(location.search).get('for') || '');
  const [jobs, setJobs] = useState([]);

  const loadConns = useCallback(async () => {
    try {
      const list = await api('/api/calibre/connections');
      setConns(list);
      setConnId((cur) => (list.some((c) => c.id === cur) ? cur : list[0]?.id || null));
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, []);

  useEffect(() => {
    loadConns();
    if (admin) api('/api/admin/users').then(setUsers).catch(() => {});
  }, [loadConns, admin]);

  const conn = conns?.find((c) => c.id === connId) || null;
  const targetUser = target && target !== user.id ? users.find((x) => x.id === target) || { id: target, username: '…' } : null;

  return (
    <div className="page calibre-page">
      <div className="page-head">
        <div>
          <Link to={targetUser ? `/admin/users/${targetUser.id}` : '/'} className="back-link">
            <Icon name="back" size={18} /> {targetUser ? t('library.titleOf', { name: targetUser.username }) : t('nav.library')}
          </Link>
          <h1>{t('calibre.title')}</h1>
          <p className="muted">{t('calibre.intro')}</p>
        </div>
      </div>

      {error && (
        <div className="alert alert-error" role="alert">
          {errorText(error)}
        </div>
      )}
      {!conns && !error && <p className="muted">{t('app.loading')}</p>}

      {conns && (
        <div className="calibre-bar card">
          {conns.length > 0 ? (
            <label className="field inline-field">
              <span>{t('calibre.connection')}</span>
              <select value={connId || ''} onChange={(e) => setConnId(e.target.value)}>
                {conns.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} · {c.scope === 'shared' ? t('calibre.shared') : c.ownerUsername && c.ownerId !== user.id ? t('calibre.ownedBy', { name: c.ownerUsername }) : t('calibre.personal')}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <p className="muted">{allowPersonal ? t('calibre.noConnections') : t('calibre.noConnectionsUser')}</p>
          )}
          {admin && users.length > 0 && (
            <label className="field inline-field">
              <span>{t('calibre.importInto')}</span>
              <select value={target} onChange={(e) => setTarget(e.target.value)}>
                <option value="">{t('calibre.myLibrary')}</option>
                {users
                  .filter((x) => x.id !== user.id)
                  .map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.username}
                    </option>
                  ))}
              </select>
            </label>
          )}
          <div className="row gap calibre-bar-actions">
            {conn?.canEdit && (
              <button type="button" className="btn" onClick={() => setEditing(conn)}>
                <Icon name="settings" size={18} /> {t('calibre.manage')}
              </button>
            )}
            {allowPersonal && (
              <button type="button" className="btn" onClick={() => setEditing({})}>
                <Icon name="plus" size={18} /> {t('calibre.addConnection')}
              </button>
            )}
          </div>
          {conn?.lastError && conn.canEdit && <p className="small error-text">{t('calibre.lastError', { error: conn.lastError })}</p>}
        </div>
      )}

      <JobList jobs={jobs} setJobs={setJobs} />

      {conn && (
        <CalibreBrowser
          key={`${conn.id}:${target}`}
          conn={conn}
          targetUser={targetUser}
          jobs={jobs}
          onJob={(job) => setJobs((js) => [job, ...js])}
          toast={toast}
        />
      )}

      {editing && (
        <ConnectionDialog
          conn={editing.id ? editing : null}
          admin={admin}
          users={users.filter((x) => x.id !== user.id)}
          onClose={() => setEditing(null)}
          onSaved={(c) => {
            setEditing(null);
            loadConns().then(() => c && setConnId(c.id));
            toast(t('app.saved'));
          }}
          onDeleted={() => {
            setEditing(null);
            loadConns();
          }}
        />
      )}
    </div>
  );
}

function CalibreCover({ conn, book }) {
  const [failed, setFailed] = useState(false);
  if (book.hasCover && !failed) {
    return (
      <img
        className="cover"
        src={`/api/calibre/connections/${conn.id}/books/${book.calibreId}/cover`}
        alt=""
        loading="lazy"
        decoding="async"
        onError={() => setFailed(true)}
      />
    );
  }
  let h = 0;
  for (const c of book.title) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return (
    <div className="cover cover-generated" style={{ '--hue': HUES[h % HUES.length] }} aria-hidden="true">
      <span className="cover-title">{book.title}</span>
      {book.authors[0] && <span className="cover-author">{book.authors[0]}</span>}
    </div>
  );
}

function CalibreBrowser({ conn, targetUser, jobs, onJob, toast }) {
  const id = useId();
  const [input, setInput] = useState('');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState('added');
  const [order, setOrder] = useState('');
  const [books, setBooks] = useState([]);
  const [total, setTotal] = useState(null);
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [selected, setSelected] = useState(() => new Set());
  const [dup, setDup] = useState(null);
  const sentinel = useRef(null);
  const reqId = useRef(0);

  const load = useCallback(
    async (p, reset = false) => {
      const my = ++reqId.current;
      setLoading(true);
      try {
        const params = new URLSearchParams({ q: query, sort, page: String(p), pageSize: String(PAGE_SIZE) });
        if (order) params.set('order', order);
        if (targetUser) params.set('targetUserId', targetUser.id);
        const r = await api(`/api/calibre/connections/${conn.id}/books?${params}`);
        if (my !== reqId.current) return;
        setBooks((bs) => (reset ? r.books : [...bs, ...r.books.filter((b) => !bs.some((x) => x.calibreId === b.calibreId))]));
        setTotal(r.total);
        setPage(p);
        setError(null);
      } catch (err) {
        if (my === reqId.current) setError(err);
      } finally {
        if (my === reqId.current) setLoading(false);
      }
    },
    [conn.id, query, sort, order, targetUser],
  );

  useEffect(() => {
    setSelected(new Set());
    load(1, true);
  }, [load]);

  // Refresh "In library" marks when an import job finishes.
  const finishedJobs = jobs.filter((j) => j.status === 'done' || j.status === 'failed').length;
  useEffect(() => {
    if (!finishedJobs) return;
    setBooks((bs) => {
      const marks = new Map();
      for (const j of jobs) for (const it of j.items) if ((it.status === 'done' || it.status === 'duplicate') && it.bookId) marks.set(it.calibreId, it.bookId);
      return bs.map((b) => (marks.has(b.calibreId) ? { ...b, inLibrary: marks.get(b.calibreId) } : b));
    });
  }, [finishedJobs]);

  const more = total != null && books.length < total;
  // Infinite scroll (FR-CAL-10), with a "Load more" button as a fallback.
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !more || loading || error) return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) load(page + 1);
    }, { rootMargin: '600px' });
    io.observe(el);
    return () => io.disconnect();
  }, [more, loading, error, page, load]);

  async function startImport(ids, reimport = false) {
    try {
      const job = await api(`/api/calibre/connections/${conn.id}/import`, {
        method: 'POST',
        body: { calibreIds: ids, reimport, targetUserId: targetUser?.id },
      });
      onJob(job);
      setSelected(new Set());
    } catch (err) {
      toast(errorText(err), { type: 'error' });
    }
  }

  const importable = books.filter((b) => b.importFormat && !b.inLibrary);
  const allSelected = importable.length > 0 && importable.every((b) => selected.has(b.calibreId));
  const running = new Set(jobs.filter((j) => j.status === 'queued' || j.status === 'running').flatMap((j) => j.items.filter((i) => i.status === 'queued' || i.status === 'running').map((i) => i.calibreId)));

  return (
    <section aria-label={conn.name}>
      <form
        className="toolbar"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          setQuery(input.trim());
        }}
      >
        <div className="search grow">
          <Icon name="search" size={18} />
          <input type="search" value={input} onChange={(e) => setInput(e.target.value)} placeholder={t('calibre.search')} aria-label={t('calibre.search')} />
        </div>
        <select value={sort} onChange={(e) => setSort(e.target.value)} aria-label={t('calibre.sort')}>
          {['added', 'title', 'author', 'series', 'tags', 'modified'].map((s) => (
            <option key={s} value={s}>
              {t(`calibre.sorts.${s}`)}
            </option>
          ))}
        </select>
        <select value={order} onChange={(e) => setOrder(e.target.value)} aria-label={t('calibre.order')}>
          <option value="">—</option>
          <option value="asc">{t('calibre.asc')}</option>
          <option value="desc">{t('calibre.desc')}</option>
        </select>
      </form>

      <div className="row between calibre-selection">
        <div className="row gap">
          {total != null && <span className="muted small">{t('calibre.results', { count: formatNumber(total) })}</span>}
          {importable.length > 0 && (
            <label className="check inline-check small">
              <input
                type="checkbox"
                checked={allSelected}
                onChange={(e) => setSelected(e.target.checked ? new Set(importable.map((b) => b.calibreId)) : new Set())}
              />
              {t('calibre.selectAll')}
            </label>
          )}
        </div>
        {selected.size > 0 && (
          <button type="button" className="btn btn-primary" onClick={() => startImport([...selected])}>
            <Icon name="download" size={18} /> {t('calibre.importSelected')} ({selected.size})
          </button>
        )}
      </div>

      {error && (
        <div className="alert alert-error" role="alert">
          {errorText(error)}{' '}
          <button type="button" className="btn btn-sm" onClick={() => load(page ? page + 1 : 1, !page)}>
            {t('app.retry')}
          </button>
        </div>
      )}
      {total === 0 && <p className="muted">{t('calibre.noResults')}</p>}

      <ul className="calibre-grid" aria-busy={loading}>
        {books.map((b) => {
          const checkId = `${id}-${b.calibreId}`;
          const busy = running.has(b.calibreId);
          return (
            <li key={b.calibreId} className={`calibre-book ${b.inLibrary ? 'in-library' : ''}`}>
              <div className="calibre-cover-wrap">
                <CalibreCover conn={conn} book={b} />
                {b.inLibrary && <span className="badge badge-ok">{t('calibre.inLibrary')}</span>}
              </div>
              <div className="calibre-meta">
                <h3 className="book-title" title={b.title}>
                  {b.title}
                </h3>
                <p className="book-author muted small">{b.authors.join(', ')}</p>
                {b.series && <p className="small muted">{t('calibre.series', { series: b.series, index: b.seriesIndex ?? '' })}</p>}
                <p className="small">
                  {b.formats.length ? b.formats.map((f) => <span key={f} className={`fmt ${f === b.importFormat ? 'fmt-use' : ''}`}>{f}</span>) : <span className="muted">{t('calibre.noFiles')}</span>}
                </p>
                {!b.importFormat && b.formats.length > 0 && <p className="small error-text">{t('calibre.unsupported', { formats: b.formats.join(', ') })}</p>}
              </div>
              <div className="calibre-actions">
                {b.importFormat && !b.inLibrary && (
                  <label className="check small" htmlFor={checkId}>
                    <input
                      id={checkId}
                      type="checkbox"
                      checked={selected.has(b.calibreId)}
                      onChange={(e) =>
                        setSelected((s) => {
                          const n = new Set(s);
                          if (e.target.checked) n.add(b.calibreId);
                          else n.delete(b.calibreId);
                          return n;
                        })
                      }
                    />
                    <span className="visually-hidden">{t('calibre.select', { title: b.title })}</span>
                  </label>
                )}
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={!b.importFormat || busy}
                  onClick={() => (b.inLibrary ? setDup(b) : startImport([b.calibreId]))}
                >
                  {busy ? t('calibre.jobItem.running') : b.inLibrary ? t('calibre.inLibrary') : t('calibre.import')}
                </button>
              </div>
            </li>
          );
        })}
      </ul>
      <div ref={sentinel} className="sentinel" />
      {more && (
        <div className="center mt">
          <button type="button" className="btn" disabled={loading} onClick={() => load(page + 1)}>
            {loading ? t('app.loading') : t('calibre.loadMore')}
          </button>
        </div>
      )}
      {loading && !books.length && <p className="muted">{t('app.loading')}</p>}

      <Modal
        open={!!dup}
        title={t('calibre.dupTitle')}
        size="sm"
        onClose={() => setDup(null)}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setDup(null)}>
              {t('app.cancel')}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                startImport([dup.calibreId], true);
                setDup(null);
              }}
            >
              {t('calibre.reimport')}
            </button>
            {!targetUser && (
              <button type="button" className="btn btn-primary" data-autofocus onClick={() => navigate(`/read/${dup.inLibrary}`)}>
                {t('addUrl.openExisting')}
              </button>
            )}
          </>
        }
      >
        {dup && <p>{t('calibre.dupText', { title: dup.title })}</p>}
      </Modal>
    </section>
  );
}

/** Import jobs with per-book progress (FR-CAL-20). */
function JobList({ jobs, setJobs }) {
  const active = jobs.some((j) => j.status === 'queued' || j.status === 'running');
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(async () => {
      const updated = await Promise.all(
        jobs.map((j) => (j.status === 'queued' || j.status === 'running' ? api(`/api/import-jobs/${j.id}`).catch(() => j) : j)),
      );
      setJobs(updated);
    }, 1000);
    return () => clearInterval(timer);
  }, [active, jobs, setJobs]);
  if (!jobs.length) return null;
  return (
    <section className="card job-list" aria-label={t('calibre.jobs')} aria-live="polite">
      <div className="row between">
        <h2 className="h3">{t('calibre.jobs')}</h2>
        {!active && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setJobs([])}>
            {t('upload.clear')}
          </button>
        )}
      </div>
      {jobs.map((j) => (
        <div key={j.id} className="job">
          <p className="small muted">{t('calibre.jobProgress', { done: j.done + j.duplicates, total: j.total })}</p>
          <progress className="progress" max={j.total} value={j.items.filter((i) => i.status !== 'queued' && i.status !== 'running').length} />
          <ul className="job-items">
            {j.items.map((it) => (
              <li key={it.calibreId} className={`job-item job-${it.status}`}>
                <span className="upload-name">{it.title || `#${it.calibreId}`}</span>
                <span className="small">
                  {t(`calibre.jobItem.${it.status}`)}
                  {it.error ? ` – ${it.error}` : ''}
                  {it.bookId && (it.status === 'done' || it.status === 'duplicate') && j.targetUserId === j.userId && (
                    <>
                      {' · '}
                      <Link to={`/read/${it.bookId}`}>{t('library.read')}</Link>
                    </>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

/** Create / edit / test / delete a connection (FR-CAL-01..05, FR-CAL-14). */
function ConnectionDialog({ conn, admin, users, onClose, onSaved, onDeleted }) {
  const id = useId();
  const toast = useToast();
  const [f, setF] = useState(() => ({
    name: conn?.name || '',
    baseUrl: conn?.baseUrl || '',
    libraryId: conn?.libraryId || '',
    username: conn?.username || '',
    password: '',
    clearPassword: false,
    authType: conn?.authType || 'auto',
    verifyTls: conn?.verifyTls ?? true,
    scope: conn?.scope || (admin ? 'shared' : 'personal'),
    restrict: !!conn?.allowedUserIds?.length,
    allowedUserIds: conn?.allowedUserIds || [],
    progressSyncColumn: conn?.progressSyncColumn || '',
  }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [test, setTest] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const set = (k) => (e) => setF((s) => ({ ...s, [k]: e?.target ? (e.target.type === 'checkbox' ? e.target.checked : e.target.value) : e }));

  const payload = () => {
    const body = {
      name: f.name,
      baseUrl: f.baseUrl,
      libraryId: f.libraryId || null,
      username: f.username || null,
      authType: f.authType,
      verifyTls: f.verifyTls,
    };
    if (f.password) body.password = f.password;
    else if (f.clearPassword) body.password = null;
    if (!conn) body.scope = f.scope;
    if (admin && f.scope === 'shared') body.allowedUserIds = f.restrict ? f.allowedUserIds : [];
    if (admin) body.progressSyncColumn = f.progressSyncColumn || null;
    return body;
  };

  async function runTest() {
    setTest({ busy: true });
    try {
      const body = payload();
      if (conn) body.id = conn.id;
      delete body.allowedUserIds;
      delete body.progressSyncColumn;
      const r = await api('/api/calibre/connections/test', { method: 'POST', body });
      setTest({ ok: true, text: t('calibre.testOk', { count: formatNumber(r.bookCount), library: r.libraryId }) });
    } catch (err) {
      setTest({ ok: false, text: errorText(err) });
    }
  }

  async function save(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const c = await api(conn ? `/api/calibre/connections/${conn.id}` : '/api/calibre/connections', { method: conn ? 'PATCH' : 'POST', body: payload() });
      onSaved(c);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Modal
        open
        title={conn ? t('calibre.editConnection') : t('calibre.addConnection')}
        onClose={onClose}
        footer={
          <>
            {conn && (
              <button type="button" className="btn btn-danger mr-auto" onClick={() => setConfirmDelete(true)}>
                {t('calibre.deleteConnection')}
              </button>
            )}
            <button type="button" className="btn" onClick={runTest} disabled={test?.busy || !f.baseUrl}>
              {test?.busy ? t('calibre.testing') : t('calibre.test')}
            </button>
            <button type="submit" form={`${id}-form`} className="btn btn-primary" disabled={busy || !f.name.trim() || !f.baseUrl.trim()}>
              {busy ? t('app.saving') : t('app.save')}
            </button>
          </>
        }
      >
        <form id={`${id}-form`} className="stack" onSubmit={save} autoComplete="off">
          {error && (
            <div className="alert alert-error" role="alert">
              {error}
            </div>
          )}
          {test && !test.busy && (
            <div className={`alert ${test.ok ? 'alert-success' : 'alert-error'}`} role="status">
              {test.text}
            </div>
          )}
          <div className="field">
            <label htmlFor={`${id}-name`}>{t('calibre.name')}</label>
            <input id={`${id}-name`} value={f.name} onChange={set('name')} required maxLength={100} />
          </div>
          <div className="field">
            <label htmlFor={`${id}-url`}>{t('calibre.baseUrl')}</label>
            <input id={`${id}-url`} value={f.baseUrl} onChange={set('baseUrl')} required inputMode="url" aria-describedby={`${id}-url-h`} placeholder="http://calibre:8080" />
            <p className="hint" id={`${id}-url-h`}>
              {t('calibre.baseUrlHint')}
            </p>
          </div>
          <div className="field">
            <label htmlFor={`${id}-lib`}>{t('calibre.libraryId')}</label>
            <input id={`${id}-lib`} value={f.libraryId} onChange={set('libraryId')} aria-describedby={`${id}-lib-h`} />
            <p className="hint" id={`${id}-lib-h`}>
              {t('calibre.libraryIdHint')}
            </p>
          </div>
          <div className="grid-2">
            <div className="field">
              <label htmlFor={`${id}-user`}>{t('calibre.username')}</label>
              <input id={`${id}-user`} value={f.username} onChange={set('username')} autoComplete="off" />
            </div>
            <div className="field">
              <label htmlFor={`${id}-pw`}>{t('calibre.password')}</label>
              <input
                id={`${id}-pw`}
                type="password"
                value={f.password}
                onChange={set('password')}
                autoComplete="new-password"
                placeholder={conn?.hasPassword ? t('calibre.passwordKeep') : ''}
              />
            </div>
          </div>
          {conn?.hasPassword && !f.password && (
            <label className="check small">
              <input type="checkbox" checked={f.clearPassword} onChange={set('clearPassword')} /> {t('calibre.clearPassword')}
            </label>
          )}
          <div className="grid-2">
            <div className="field">
              <label htmlFor={`${id}-auth`}>{t('calibre.authType')}</label>
              <select id={`${id}-auth`} value={f.authType} onChange={set('authType')}>
                {['auto', 'basic', 'digest'].map((a) => (
                  <option key={a} value={a}>
                    {t(`calibre.authTypes.${a}`)}
                  </option>
                ))}
              </select>
            </div>
            <div className="toggle-row">
              <label htmlFor={`${id}-tls`}>{t('calibre.verifyTls')}</label>
              <input id={`${id}-tls`} type="checkbox" role="switch" className="switch" checked={f.verifyTls} onChange={set('verifyTls')} />
            </div>
          </div>
          {admin && !conn && (
            <fieldset className="field">
              <legend>{t('calibre.scope')}</legend>
              <label className="check">
                <input type="radio" name={`${id}-scope`} checked={f.scope === 'shared'} onChange={() => setF((s) => ({ ...s, scope: 'shared' }))} /> {t('calibre.scopeShared')}
              </label>
              <label className="check">
                <input type="radio" name={`${id}-scope`} checked={f.scope === 'personal'} onChange={() => setF((s) => ({ ...s, scope: 'personal' }))} /> {t('calibre.scopePersonal')}
              </label>
            </fieldset>
          )}
          {admin && f.scope === 'shared' && (
            <fieldset className="field">
              <legend>{t('calibre.scopeShared')}</legend>
              <label className="check">
                <input type="radio" name={`${id}-who`} checked={!f.restrict} onChange={() => setF((s) => ({ ...s, restrict: false }))} /> {t('calibre.allUsers')}
              </label>
              <label className="check">
                <input type="radio" name={`${id}-who`} checked={f.restrict} onChange={() => setF((s) => ({ ...s, restrict: true }))} /> {t('calibre.selectedUsers')}
              </label>
              {f.restrict && (
                <div className="user-picks">
                  {users.map((x) => (
                    <label key={x.id} className="check small">
                      <input
                        type="checkbox"
                        checked={f.allowedUserIds.includes(x.id)}
                        onChange={(e) =>
                          setF((s) => ({
                            ...s,
                            allowedUserIds: e.target.checked ? [...s.allowedUserIds, x.id] : s.allowedUserIds.filter((y) => y !== x.id),
                          }))
                        }
                      />{' '}
                      {x.username}
                    </label>
                  ))}
                </div>
              )}
            </fieldset>
          )}
          {admin && (
            <div className="field">
              <label htmlFor={`${id}-sync`}>{t('calibre.progressSync')}</label>
              <input id={`${id}-sync`} value={f.progressSyncColumn} onChange={set('progressSyncColumn')} placeholder="#read_progress" aria-describedby={`${id}-sync-h`} />
              <p className="hint" id={`${id}-sync-h`}>
                {t('calibre.progressSyncHint')}
              </p>
            </div>
          )}
        </form>
      </Modal>
      <ConfirmDialog
        open={confirmDelete}
        title={t('calibre.deleteTitle')}
        text={t('calibre.deleteText', { name: conn?.name })}
        confirmLabel={t('app.delete')}
        onClose={() => setConfirmDelete(false)}
        onConfirm={async () => {
          try {
            await api(`/api/calibre/connections/${conn.id}`, { method: 'DELETE' });
            setConfirmDelete(false);
            onDeleted();
          } catch (err) {
            toast(errorText(err), { type: 'error' });
          }
        }}
      />
    </>
  );
}
