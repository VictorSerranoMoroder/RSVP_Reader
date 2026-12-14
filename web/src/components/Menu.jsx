import { useEffect, useId, useRef, useState } from 'react';
import Icon from './Icon.jsx';

/** Small accessible actions menu (button + popup list of actions). */
export default function Menu({ label, items, icon = 'more', className = '' }) {
  const [open, setOpen] = useState(false);
  const btn = useRef(null);
  const list = useRef(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    const first = list.current?.querySelector('[role="menuitem"]');
    first?.focus();
    const onDoc = (e) => {
      if (!list.current?.contains(e.target) && !btn.current?.contains(e.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', onDoc);
    return () => document.removeEventListener('pointerdown', onDoc);
  }, [open]);

  const onKey = (e) => {
    const els = Array.from(list.current?.querySelectorAll('[role="menuitem"]') || []);
    const i = els.indexOf(document.activeElement);
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      btn.current?.focus();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      els[(i + 1) % els.length]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      els[(i - 1 + els.length) % els.length]?.focus();
    } else if (e.key === 'Tab') {
      setOpen(false);
    }
  };

  const visible = items.filter(Boolean);
  return (
    <div className={`menu ${className}`}>
      <button
        ref={btn}
        type="button"
        className="icon-btn"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((o) => !o);
        }}
      >
        <Icon name={icon} />
      </button>
      {open && (
        <ul ref={list} id={id} role="menu" className="menu-list" onKeyDown={onKey}>
          {visible.map((it) => (
            <li key={it.label} role="none">
              {it.href ? (
                <a
                  role="menuitem"
                  href={it.href}
                  download={it.download}
                  target={it.external ? '_blank' : undefined}
                  rel={it.external ? 'noopener noreferrer' : undefined}
                  className="menu-item"
                  onClick={() => setOpen(false)}
                >
                  {it.icon && <Icon name={it.icon} size={18} />}
                  {it.label}
                </a>
              ) : (
                <button
                  type="button"
                  role="menuitem"
                  className={`menu-item ${it.danger ? 'danger' : ''}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    setOpen(false);
                    it.onSelect();
                  }}
                >
                  {it.icon && <Icon name={it.icon} size={18} />}
                  {it.label}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
