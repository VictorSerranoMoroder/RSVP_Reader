import { useCallback, useRef, useState } from 'react';
import { ToastContext } from '../lib/context.jsx';

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const nextId = useRef(1);
  const show = useCallback((message, { type = 'info', timeout = 3500 } = {}) => {
    const id = nextId.current++;
    setToasts((ts) => [...ts, { id, message, type }]);
    setTimeout(() => setToasts((ts) => ts.filter((x) => x.id !== id)), timeout);
  }, []);
  return (
    <ToastContext.Provider value={show}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((x) => (
          <div key={x.id} className={`toast toast-${x.type}`}>
            {x.message}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
