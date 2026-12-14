import { useEffect, useId, useState } from 'react';
import Modal from './Modal.jsx';
import BookCover from './BookCover.jsx';
import { api } from '../lib/api.js';
import { t, errorText } from '../i18n/index.js';

export default function EditBookDialog({ book, onClose, onSaved }) {
  const id = useId();
  const [title, setTitle] = useState('');
  const [author, setAuthor] = useState('');
  const [tags, setTags] = useState('');
  const [cover, setCover] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (book) {
      setTitle(book.title || '');
      setAuthor(book.author || '');
      setTags((book.tags || []).join(', '));
      setCover(null);
      setError(null);
    }
  }, [book]);

  async function save(e) {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    try {
      let updated = await api(`/api/books/${book.id}`, {
        method: 'PATCH',
        body: {
          title,
          author,
          tags: tags
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
        },
      });
      if (cover) {
        const fd = new FormData();
        fd.append('cover', cover, cover.name);
        updated = await api(`/api/books/${book.id}/cover`, { method: 'PUT', body: fd });
      }
      onSaved(updated);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={!!book}
      title={t('edit.title')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t('app.cancel')}
          </button>
          <button type="submit" form={`${id}-form`} className="btn btn-primary" disabled={busy || !title.trim()}>
            {busy ? t('app.saving') : t('app.save')}
          </button>
        </>
      }
    >
      {book && (
        <form id={`${id}-form`} onSubmit={save} className="edit-book">
          {error && (
            <div className="alert alert-error" role="alert">
              {error}
            </div>
          )}
          <div className="edit-book-grid">
            <div className="edit-book-cover">
              {cover ? <img className="cover" src={URL.createObjectURL(cover)} alt="" /> : <BookCover book={book} />}
              <label className="btn btn-sm file-btn">
                {t('edit.replaceCover')}
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/gif"
                  className="visually-hidden"
                  onChange={(e) => setCover(e.target.files?.[0] || null)}
                />
              </label>
              <p className="hint">{t('edit.coverHint')}</p>
            </div>
            <div className="stack">
              <div className="field">
                <label htmlFor={`${id}-title`}>{t('edit.bookTitle')}</label>
                <input id={`${id}-title`} value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={300} />
              </div>
              <div className="field">
                <label htmlFor={`${id}-author`}>{t('edit.author')}</label>
                <input id={`${id}-author`} value={author} onChange={(e) => setAuthor(e.target.value)} maxLength={300} />
              </div>
              <div className="field">
                <label htmlFor={`${id}-tags`}>{t('edit.tags')}</label>
                <input id={`${id}-tags`} value={tags} onChange={(e) => setTags(e.target.value)} aria-describedby={`${id}-tags-hint`} />
                <p className="hint" id={`${id}-tags-hint`}>
                  {t('edit.tagsHint')}
                </p>
              </div>
            </div>
          </div>
        </form>
      )}
    </Modal>
  );
}
