import { useEffect, useState } from 'react';
import { api } from '../lib/api.js';
import { t, errorText, formatDateTime } from '../i18n/index.js';
import { AdminTabs } from './AdminUsersPage.jsx';

const PAGE = 100;

function describe(details) {
  if (!details) return '';
  return Object.entries(details)
    .filter(([k]) => k !== 'ownerId')
    .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : v === null ? '—' : v}`)
    .join(' · ');
}

export default function AdminAuditPage() {
  const [rows, setRows] = useState(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState(null);

  const load = async (before) => {
    try {
      const data = await api(`/api/admin/audit?limit=${PAGE}${before ? `&before=${before}` : ''}`);
      setRows((r) => (before ? [...(r || []), ...data] : data));
      setMore(data.length === PAGE);
    } catch (err) {
      setError(errorText(err));
    }
  };
  useEffect(() => {
    load();
  }, []);

  return (
    <div className="page admin">
      <div className="page-head">
        <h1>{t('admin.title')}</h1>
      </div>
      <AdminTabs active="audit" />
      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}
      {rows && rows.length === 0 && <p className="muted">{t('admin.auditEmpty')}</p>}
      {rows && rows.length > 0 && (
        <div className="table-wrap card flush">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{t('admin.auditWhen')}</th>
                <th scope="col">{t('admin.auditWho')}</th>
                <th scope="col">{t('admin.auditAction')}</th>
                <th scope="col">{t('admin.auditTarget')}</th>
                <th scope="col">{t('admin.auditDetails')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const key = `admin.actions.${r.action}`;
                const label = t(key) === key ? r.action : t(key);
                return (
                  <tr key={r.id}>
                    <td className="nowrap">{formatDateTime(r.createdAt)}</td>
                    <td>{r.actorUsername || '—'}</td>
                    <td>{label}</td>
                    <td>{r.targetLabel || r.targetId}</td>
                    <td className="small muted">{describe(r.details)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {more && (
        <p className="center">
          <button type="button" className="btn" onClick={() => load(rows[rows.length - 1].createdAt)}>
            {t('admin.loadMore')}
          </button>
        </p>
      )}
    </div>
  );
}
