import { useEffect, useId, useRef } from 'react';
import { t } from '../i18n/index.js';
import Icon from './Icon.jsx';

/**
 * Accessible modal dialog using the native <dialog> element (focus trap,
 * Esc to close, inert background).
 */
export default function Modal({ open, title, onClose, children, footer, size = 'md', initialFocus }) {
  const ref = useRef(null);
  const titleId = useId();
  const returnFocus = useRef(null);

  useEffect(() => {
    const d = ref.current;
    if (!open || !d) return;
    returnFocus.current = document.activeElement;
    if (!d.open) d.showModal();
    const target =
      initialFocus?.current ||
      d.querySelector('[data-autofocus]') ||
      d.querySelector('.modal-body input, .modal-body select, .modal-body textarea, .modal-body button') ||
      d.querySelector('button');
    target?.focus();
    return () => {
      const el = returnFocus.current;
      if (el && document.contains(el)) el.focus?.();
    };
  }, [open]);

  if (!open) return null;
  return (
    <dialog
      ref={ref}
      className={`modal modal-${size}`}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        onClose?.();
      }}
      onClick={(e) => {
        if (e.target === ref.current) onClose?.();
      }}
    >
      <div className="modal-inner">
        <header className="modal-header">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={t('app.close')}>
            <Icon name="close" />
          </button>
        </header>
        <div className="modal-body">{children}</div>
        {footer && <footer className="modal-footer">{footer}</footer>}
      </div>
    </dialog>
  );
}

export function ConfirmDialog({ open, title, text, confirmLabel, danger = true, busy, onConfirm, onClose, children, disabled }) {
  return (
    <Modal
      open={open}
      title={title}
      onClose={onClose}
      size="sm"
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} data-autofocus>
            {t('app.cancel')}
          </button>
          <button
            type="button"
            className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`}
            onClick={onConfirm}
            disabled={busy || disabled}
          >
            {confirmLabel || t('app.confirm')}
          </button>
        </>
      }
    >
      {text && <p>{text}</p>}
      {children}
    </Modal>
  );
}
