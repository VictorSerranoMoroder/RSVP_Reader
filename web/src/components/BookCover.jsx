import { useState } from 'react';

// Pleasant generated cover when a book has none.
const HUES = [12, 32, 160, 200, 220, 260, 290, 340];
function hueFor(s) {
  let h = 0;
  for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return HUES[h % HUES.length];
}

export default function BookCover({ book, className = '' }) {
  const [failed, setFailed] = useState(false);
  if (book.hasCover && !failed) {
    return (
      <img
        className={`cover ${className}`}
        src={`/api/books/${book.id}/cover?v=${book.updatedAt}`}
        alt=""
        loading="lazy"
        decoding="async"
        onError={() => setFailed(true)}
      />
    );
  }
  const hue = hueFor(book.title || book.id);
  return (
    <div className={`cover cover-generated ${className}`} style={{ '--hue': hue }} aria-hidden="true">
      <span className="cover-title">{book.title}</span>
      {book.author && <span className="cover-author">{book.author}</span>}
    </div>
  );
}
