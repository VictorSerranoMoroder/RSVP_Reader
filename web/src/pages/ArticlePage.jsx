import { useEffect, useState } from 'react';
import { api } from '../lib/api.js';
import { Link } from '../lib/router.jsx';
import { usePrefs } from '../lib/context.jsx';
import { t, errorText, formatDate, formatDuration } from '../i18n/index.js';
import Icon from '../components/Icon.jsx';

/**
 * Full article view (FR-ART-32): a calm, typeset page in the current theme.
 * The HTML was sanitised on the server to a small set of tags (FR-ART-29).
 */
export default function ArticlePage({ bookId }) {
  const { prefs } = usePrefs();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    api(`/api/books/${bookId}/article`)
      .then((d) => {
        setData(d);
        document.title = `${d.book.title} – RSVP Reader`;
      })
      .catch(setError);
    return () => {
      document.title = 'RSVP Reader';
    };
  }, [bookId]);

  if (error) {
    return (
      <div className="page">
        <div className="alert alert-error" role="alert">
          {error.status === 404 ? t('article.notArticle') : errorText(error)}
        </div>
        <Link to="/" className="btn">
          {t('article.back')}
        </Link>
      </div>
    );
  }
  if (!data) return <p className="page muted">{t('article.loading')}</p>;
  const b = data.book;
  const url = b.source?.canonicalUrl || b.source?.originalUrl;
  const minutes = formatDuration((b.wordCount / (prefs.wpm || 300)) * 60_000);
  return (
    <article className={`page article-view font-${prefs.fontFamily}`} lang={b.language || undefined}>
      <Link to="/" className="back-link">
        <Icon name="back" size={18} /> {t('article.back')}
      </Link>
      <header className="article-view-head">
        {b.source?.siteName && <p className="article-site muted">{b.source.siteName}</p>}
        <h1>{b.title}</h1>
        <p className="muted small">
          {[b.author, b.publishedAt && t('article.published', { date: formatDate(b.publishedAt) }), minutes].filter(Boolean).join(' · ')}
        </p>
        <div className="row gap">
          {b.status === 'ready' && (
            <Link to={`/read/${b.id}`} className="btn btn-primary">
              <Icon name="play" size={18} /> {t('article.readRsvp')}
            </Link>
          )}
          {url && (
            <a className="btn" href={url} target="_blank" rel="noopener noreferrer">
              <Icon name="external" size={18} /> {t('article.openOriginal')}
            </a>
          )}
        </div>
      </header>
      <div className="article-body" dangerouslySetInnerHTML={{ __html: data.html }} />
    </article>
  );
}
