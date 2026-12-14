import { useEffect, useId, useRef, useState } from 'react';
import Modal from './Modal.jsx';
import Icon from './Icon.jsx';
import { api } from '../lib/api.js';
import { usePrefs, useToast } from '../lib/context.jsx';
import { navigate } from '../lib/router.jsx';
import { t, errorText, formatDuration, formatNumber, formatBytes, formatDate } from '../i18n/index.js';

async function waitUntilReady(id, timeoutMs = 60_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const b = await api(`/api/books/${id}`);
    if (b.status !== 'processing') return b;
    await new Promise((r) => setTimeout(r, 500));
  }
  return null;
}

/**
 * Add an article from a URL or pasted text (FR-ART-01, 04, 05, 06, 07, 13).
 * `request` is { url } or { paste: true }; `targetUser` is set when an admin
 * adds to another user's library.
 */
export default function ArticlePreviewDialog({ request, targetUser, onClose, onSaved }) {
  const id = useId();
  const { prefs } = usePrefs();
  const toast = useToast();
  const [state, setState] = useState({ mode: 'idle' });
  const [removed, setRemoved] = useState(() => new Set());
  const [title, setTitle] = useState('');
  const [replace, setReplace] = useState(false);
  const [busy, setBusy] = useState(false);
  const [paste, setPaste] = useState({ title: '', text: '' });
  const abort = useRef(null);

  const targetId = targetUser?.id;

  async function fetchPreview(body) {
    abort.current?.abort();
    const ctrl = new AbortController();
    abort.current = ctrl;
    setState({ mode: 'loading', url: body.url });
    setRemoved(new Set());
    setReplace(false);
    try {
      const p = await api('/api/articles/preview', { method: 'POST', body: { ...body, targetUserId: targetId }, signal: ctrl.signal });
      setTitle(p.title || '');
      if (p.existing) setState({ mode: 'exists', preview: p });
      else setState({ mode: p.kind === 'book' ? 'book' : 'preview', preview: p });
    } catch (err) {
      if (err.name === 'AbortError') return;
      setState({ mode: 'error', error: err, url: body.url });
    }
  }

  useEffect(() => {
    if (!request) return;
    if (request.paste) {
      setPaste({ title: '', text: '' });
      setState({ mode: 'paste' });
    } else if (request.url) fetchPreview({ url: request.url });
    return () => abort.current?.abort();
  }, [request]);

  if (!request) return null;

  const close = () => {
    abort.current?.abort();
    setState({ mode: 'idle' });
    onClose();
  };

  async function save(readNow) {
    const p = state.preview;
    setBusy(true);
    try {
      const book = await api('/api/articles', {
        method: 'POST',
        body: {
          previewId: p.previewId,
          removedBlocks: [...removed],
          replaceExisting: replace,
          title: title.trim() || undefined,
          targetUserId: targetId,
        },
      });
      toast(t('addUrl.saved'));
      onSaved?.(book);
      close();
      if (readNow) {
        const ready = await waitUntilReady(book.id);
        if (ready?.status === 'ready') navigate(`/read/${book.id}`);
      }
    } catch (err) {
      if (err.code === 'duplicate') setState({ mode: 'exists', preview: { ...p, existing: err.body.existing } });
      else toast(errorText(err), { type: 'error' });
    } finally {
      setBusy(false);
    }
  }

  const p = state.preview;
  const keptWords = p?.blocks ? p.blocks.filter((b) => !removed.has(b.i) && b.type !== 'code' && b.type !== 'table').reduce((n, b) => n + b.text.split(/\s+/).filter(Boolean).length, 0) : 0;
  const readingMs = (keptWords / (prefs.wpm || 300)) * 60_000;

  let titleText = t('addUrl.previewTitle');
  let body = null;
  let footer = null;

  if (state.mode === 'loading' || state.mode === 'idle') {
    body = (
      <div className="preview-loading" role="status" aria-live="polite">
        <span className="spinner" aria-hidden="true" />
        <p>{t('addUrl.fetching')}</p>
        {state.url && <p className="small muted break">{state.url}</p>}
      </div>
    );
    footer = (
      <button type="button" className="btn" onClick={close}>
        {t('app.cancel')}
      </button>
    );
  } else if (state.mode === 'error') {
    const err = state.error;
    const msg = err.code === 'unsupported_type' ? t('errors.unsupported_type_url') : errorText(err);
    body = (
      <>
        <div className="alert alert-error" role="alert">
          {msg}
          {err.body?.httpStatus ? ` (HTTP ${err.body.httpStatus})` : ''}
        </div>
        <p className="muted">{t('addUrl.pasteIntro')}</p>
      </>
    );
    footer = (
      <>
        <button type="button" className="btn" onClick={close}>
          {t('app.cancel')}
        </button>
        {state.url && (
          <button type="button" className="btn" onClick={() => fetchPreview({ url: state.url })}>
            {t('app.retry')}
          </button>
        )}
        <button type="button" className="btn btn-primary" onClick={() => setState({ mode: 'paste', url: state.url })}>
          <Icon name="clipboard" size={18} /> {t('addUrl.tryPaste')}
        </button>
      </>
    );
  } else if (state.mode === 'exists') {
    titleText = t('addUrl.existsTitle');
    body = <p>{t('addUrl.existsText', { title: p.existing.title })}</p>;
    footer = (
      <>
        <button type="button" className="btn" onClick={close}>
          {t('app.cancel')}
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => {
            setReplace(true);
            setState({ mode: p.kind === 'book' ? 'book' : 'preview', preview: p });
          }}
        >
          {t('addUrl.fetchAgain')}
        </button>
        <button
          type="button"
          className="btn btn-primary"
          data-autofocus
          onClick={() => {
            close();
            if (!targetId) navigate(`/read/${p.existing.id}`);
          }}
        >
          {t('addUrl.openExisting')}
        </button>
      </>
    );
  } else if (state.mode === 'book') {
    titleText = t('addUrl.bookTitle', { format: p.format.toUpperCase() });
    body = (
      <>
        <p>{t('addUrl.bookText', { name: p.filename, size: formatBytes(p.size) })}</p>
        {replace && <p className="small muted">{t('addUrl.replaceNote')}</p>}
      </>
    );
    footer = (
      <>
        <button type="button" className="btn" onClick={close}>
          {t('app.cancel')}
        </button>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => save(false)}>
          {t('addUrl.importBook')}
        </button>
      </>
    );
  } else if (state.mode === 'paste') {
    titleText = t('addUrl.pasteTitle');
    body = (
      <form
        id={`${id}-paste`}
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          fetchPreview({ title: paste.title, text: paste.text, urlHint: state.url });
        }}
      >
        <p className="muted small">{t('addUrl.pasteIntro')}</p>
        <div className="field">
          <label htmlFor={`${id}-pt`}>{t('addUrl.pasteTitleLabel')}</label>
          <input id={`${id}-pt`} value={paste.title} maxLength={300} onChange={(e) => setPaste((s) => ({ ...s, title: e.target.value }))} />
        </div>
        <div className="field">
          <label htmlFor={`${id}-px`}>{t('addUrl.pasteTextLabel')}</label>
          <textarea
            id={`${id}-px`}
            rows={12}
            value={paste.text}
            aria-describedby={`${id}-ph`}
            onChange={(e) => setPaste((s) => ({ ...s, text: e.target.value }))}
            required
          />
          <p className="hint" id={`${id}-ph`}>
            {t('addUrl.pasteHint')}
          </p>
        </div>
      </form>
    );
    footer = (
      <>
        <button type="button" className="btn" onClick={close}>
          {t('app.cancel')}
        </button>
        <button type="submit" form={`${id}-paste`} className="btn btn-primary" disabled={!paste.text.trim()}>
          {t('addUrl.pasteSubmit')}
        </button>
      </>
    );
  } else if (state.mode === 'preview') {
    body = (
      <div className="article-preview">
        {targetUser && <p className="small muted">{t('addUrl.intoLibrary', { name: targetUser.username })}</p>}
        {p.confidence === 'low' && (
          <div className="alert alert-warning" role="alert">
            <p>
              <strong>{t('addUrl.lowConfidence')}</strong>
            </p>
            <ul className="small">
              {p.lowReasons.map((r) => (
                <li key={r}>{t(`addUrl.lowReasons.${r}`)}</li>
              ))}
            </ul>
            <button type="button" className="btn btn-sm" onClick={() => setState({ mode: 'paste', url: p.url })}>
              <Icon name="clipboard" size={16} /> {t('addUrl.tryPaste')}
            </button>
          </div>
        )}
        <div className="field">
          <label htmlFor={`${id}-title`}>{t('addUrl.titleLabel')}</label>
          <input id={`${id}-title`} value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} />
        </div>
        <p className="preview-meta muted small">
          {[
            p.byline && t('addUrl.byline', { name: p.byline }),
            p.siteName,
            p.publishedAt && formatDate(p.publishedAt),
            t('addUrl.words', { count: formatNumber(keptWords) }),
            t('addUrl.readingTime', { time: formatDuration(readingMs), wpm: prefs.wpm }),
            p.pages > 1 && t('addUrl.pages', { count: p.pages }),
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
        {replace && <p className="small muted">{t('addUrl.replaceNote')}</p>}
        <p className="hint">{t('addUrl.removeHint')}</p>
        <ol className="preview-blocks">
          {p.blocks.map((b) => {
            const off = removed.has(b.i);
            const toggle = () =>
              setRemoved((s) => {
                const n = new Set(s);
                if (n.has(b.i)) n.delete(b.i);
                else n.add(b.i);
                return n;
              });
            return (
              <li key={b.i} className={`preview-block pb-${b.type} ${off ? 'removed' : ''}`}>
                <input type="checkbox" checked={!off} onChange={toggle} aria-label={t('addUrl.keepBlock')} title={t('addUrl.keepBlock')} />
                <div className="pb-text">
                  {b.type === 'code' ? (
                    <span className="muted small">{t('addUrl.codeBlock')}</span>
                  ) : b.type === 'table' ? (
                    <span className="muted small">{t('addUrl.table', { size: b.text })}</span>
                  ) : b.type === 'h' ? (
                    <strong>{b.text}</strong>
                  ) : b.type === 'li' ? (
                    <span>• {b.text}</span>
                  ) : (
                    <span className={b.type === 'quote' ? 'pb-quote' : ''}>{b.text}</span>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      </div>
    );
    footer = (
      <>
        <button type="button" className="btn" onClick={close}>
          {t('app.cancel')}
        </button>
        <button type="button" className="btn" disabled={busy || !keptWords} onClick={() => save(false)}>
          {t('addUrl.save')}
        </button>
        {!targetUser && (
          <button type="button" className="btn btn-primary" disabled={busy || !keptWords} onClick={() => save(true)}>
            <Icon name="play" size={16} /> {t('addUrl.saveRead')}
          </button>
        )}
      </>
    );
  }

  return (
    <Modal open title={titleText} onClose={close} footer={footer} size="lg">
      {body}
    </Modal>
  );
}

/** "Add from URL" box (FR-ART-01). */
export function AddFromUrl({ onSubmit, onPaste }) {
  const id = useId();
  const [url, setUrl] = useState('');
  return (
    <form
      className="add-url"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (url.trim()) {
          onSubmit(url.trim());
          setUrl('');
        }
      }}
    >
      <label htmlFor={`${id}-url`} className="add-url-label">
        <Icon name="link" size={18} /> {t('addUrl.label')}
      </label>
      <div className="add-url-row">
        <input
          id={`${id}-url`}
          type="url"
          inputMode="url"
          autoComplete="off"
          placeholder={t('addUrl.placeholder')}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
        />
        <button type="submit" className="btn btn-primary" disabled={!url.trim()}>
          {t('addUrl.submit')}
        </button>
        <button type="button" className="btn" onClick={onPaste} title={t('addUrl.pasteTitle')}>
          <Icon name="clipboard" size={18} />
          <span className="visually-hidden">{t('addUrl.pasteTitle')}</span>
        </button>
      </div>
    </form>
  );
}
