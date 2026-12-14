import { useCallback, useEffect, useRef, useState } from 'react';
import { uploadFile } from '../lib/api.js';
import { t, errorText, formatBytes } from '../i18n/index.js';
import Icon from './Icon.jsx';

const PARALLEL = 3;
const OK_EXT = /\.(pdf|epub)$/i;

/** Upload queue with per-file progress (FR-LIB-01). */
export function useUploads({ url, maxUploadMb, onUploaded }) {
  const [items, setItems] = useState([]);
  const queue = useRef([]);
  const active = useRef(0);
  const nextId = useRef(1);
  const onUploadedRef = useRef(onUploaded);
  onUploadedRef.current = onUploaded;

  const update = (id, patch) => setItems((xs) => xs.map((x) => (x.id === id ? { ...x, ...patch } : x)));

  const pump = useCallback(() => {
    while (active.current < PARALLEL && queue.current.length) {
      const { id, file } = queue.current.shift();
      active.current++;
      update(id, { status: 'uploading' });
      const { promise } = uploadFile(url, file, (p) => update(id, { progress: p }));
      promise
        .then((res) => {
          update(id, { status: 'done', progress: 1 });
          onUploadedRef.current?.(res);
        })
        .catch((err) => {
          let msg = errorText(err);
          if (err.code === 'file_too_large') msg = t('upload.tooLarge', { max: maxUploadMb });
          else if (err.code === 'unsupported_type') msg = t('upload.wrongType');
          update(id, { status: 'error', error: msg });
        })
        .finally(() => {
          active.current--;
          pump();
        });
    }
  }, [url, maxUploadMb]);

  const add = useCallback(
    (files) => {
      const list = Array.from(files || []);
      const created = list.map((file) => {
        const id = nextId.current++;
        let error = null;
        if (!OK_EXT.test(file.name)) error = t('upload.wrongType');
        else if (file.size > maxUploadMb * 1024 * 1024) error = t('upload.tooLarge', { max: maxUploadMb });
        if (!error) queue.current.push({ id, file });
        return { id, name: file.name, size: file.size, progress: 0, status: error ? 'error' : 'queued', error };
      });
      setItems((xs) => [...xs, ...created]);
      pump();
    },
    [pump, maxUploadMb],
  );

  const clearFinished = () => setItems((xs) => xs.filter((x) => x.status === 'uploading' || x.status === 'queued'));
  return { items, add, clearFinished };
}

export function UploadList({ items, onClear }) {
  if (!items.length) return null;
  const finished = items.some((x) => x.status === 'done' || x.status === 'error');
  return (
    <section className="upload-list card" aria-label={t('upload.title')}>
      <div className="row between">
        <h2 className="h3">{t('upload.title')}</h2>
        {finished && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClear}>
            {t('upload.clear')}
          </button>
        )}
      </div>
      <ul>
        {items.map((x) => (
          <li key={x.id} className={`upload-item upload-${x.status}`}>
            <div className="row between">
              <span className="upload-name" title={x.name}>
                {x.name}
              </span>
              <span className="muted small">
                {x.status === 'error'
                  ? t('upload.failed')
                  : x.status === 'done'
                    ? t('upload.done')
                    : `${Math.round(x.progress * 100)}% · ${formatBytes(x.size)}`}
              </span>
            </div>
            {x.status !== 'error' && (
              <progress
                max="1"
                value={x.progress}
                aria-label={t('upload.progress', { name: x.name })}
                className="progress"
              />
            )}
            {x.error && (
              <p className="error-text small" role="alert">
                {x.error}
              </p>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Drop zone + file picker. Also accepts files dropped anywhere on the page. */
export function DropZone({ onFiles }) {
  const input = useRef(null);
  const [over, setOver] = useState(false);
  const [pageDrag, setPageDrag] = useState(false);

  useEffect(() => {
    let depth = 0;
    const hasFiles = (e) => Array.from(e.dataTransfer?.types || []).includes('Files');
    const enter = (e) => {
      if (!hasFiles(e)) return;
      depth++;
      setPageDrag(true);
    };
    const leave = (e) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (!depth) setPageDrag(false);
    };
    const overFn = (e) => {
      if (hasFiles(e)) e.preventDefault();
    };
    const drop = (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setPageDrag(false);
      setOver(false);
      onFiles(e.dataTransfer.files);
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragleave', leave);
    window.addEventListener('dragover', overFn);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('dragover', overFn);
      window.removeEventListener('drop', drop);
    };
  }, [onFiles]);

  return (
    <>
      <button
        type="button"
        className={`dropzone ${over ? 'over' : ''}`}
        onClick={() => input.current?.click()}
        onDragEnter={() => setOver(true)}
        onDragLeave={() => setOver(false)}
      >
        <Icon name="upload" size={28} />
        <span className="dropzone-title">{t('library.dropHere')}</span>
        <span className="muted small">{t('library.dropHint')}</span>
      </button>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        accept=".pdf,.epub,application/pdf,application/epub+zip"
        onChange={(e) => {
          onFiles(e.target.files);
          e.target.value = '';
        }}
      />
      {pageDrag && (
        <div className="page-drop-overlay" aria-hidden="true">
          <div>
            <Icon name="upload" size={40} />
            <p>{t('library.dropHere')}</p>
          </div>
        </div>
      )}
    </>
  );
}
