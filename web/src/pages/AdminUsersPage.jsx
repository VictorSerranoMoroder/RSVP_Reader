import { useCallback, useEffect, useId, useState } from 'react';
import { api } from '../lib/api.js';
import { useAuth, useToast } from '../lib/context.jsx';
import { Link, navigate } from '../lib/router.jsx';
import { t, errorText, formatDate, formatBytes } from '../i18n/index.js';
import Modal from '../components/Modal.jsx';
import Menu from '../components/Menu.jsx';
import Icon from '../components/Icon.jsx';

const MB = 1024 * 1024;

export function AdminTabs({ active }) {
  return (
    <nav className="tabs" aria-label={t('admin.title')}>
      <Link to="/admin" className={`tab ${active === 'users' ? 'active' : ''}`} aria-current={active === 'users' ? 'page' : undefined}>
        {t('admin.users')}
      </Link>
      <Link to="/admin/audit" className={`tab ${active === 'audit' ? 'active' : ''}`} aria-current={active === 'audit' ? 'page' : undefined}>
        {t('admin.audit')}
      </Link>
    </nav>
  );
}

export default function AdminUsersPage() {
  const { user: me } = useAuth();
  const toast = useToast();
  const [users, setUsers] = useState(null);
  const [error, setError] = useState(null);
  const [dialog, setDialog] = useState(null); // {type, user}

  const load = useCallback(async () => {
    try {
      setUsers(await api('/api/admin/users'));
      setError(null);
    } catch (err) {
      setError(errorText(err));
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const toggleStatus = async (u) => {
    try {
      await api(`/api/admin/users/${u.id}`, { method: 'PATCH', body: { status: u.status === 'active' ? 'disabled' : 'active' } });
      load();
    } catch (err) {
      toast(errorText(err), { type: 'error' });
    }
  };

  return (
    <div className="page admin">
      <div className="page-head">
        <h1>{t('admin.title')}</h1>
        <button type="button" className="btn btn-primary" onClick={() => setDialog({ type: 'create' })}>
          <Icon name="user" size={18} /> {t('admin.newUser')}
        </button>
      </div>
      <AdminTabs active="users" />
      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}
      {!users && !error && <p className="muted">{t('app.loading')}</p>}
      {users && (
        <div className="table-wrap card flush">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{t('admin.username')}</th>
                <th scope="col">{t('admin.role')}</th>
                <th scope="col">{t('admin.status')}</th>
                <th scope="col">{t('admin.created')}</th>
                <th scope="col">{t('admin.lastSignIn')}</th>
                <th scope="col" className="num">
                  {t('admin.books')}
                </th>
                <th scope="col" className="num">
                  {t('admin.storage')}
                </th>
                <th scope="col">
                  <span className="visually-hidden">{t('app.edit')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id}>
                  <th scope="row">
                    <Link to={`/admin/users/${u.id}`}>{u.username}</Link>
                    {u.id === me.id && <span className="muted small"> ({t('admin.you')})</span>}
                  </th>
                  <td>{t(`admin.roles.${u.role}`)}</td>
                  <td>
                    <span className={`badge badge-inline badge-${u.status}`}>{t(`admin.statuses.${u.status}`)}</span>
                  </td>
                  <td>{formatDate(u.createdAt)}</td>
                  <td>{u.lastLoginAt ? formatDate(u.lastLoginAt) : t('admin.never')}</td>
                  <td className="num">{u.bookCount}</td>
                  <td className="num">
                    {formatBytes(u.storageUsedBytes)}
                    {u.storageQuotaBytes != null && <span className="muted"> / {formatBytes(u.storageQuotaBytes)}</span>}
                  </td>
                  <td className="actions">
                    <Menu
                      label={t('admin.userActions', { username: u.username })}
                      items={[
                        { label: t('admin.openLibrary'), icon: 'book', onSelect: () => navigate(`/admin/users/${u.id}`) },
                        { label: t('admin.editUser'), icon: 'edit', onSelect: () => setDialog({ type: 'edit', user: u }) },
                        { label: t('admin.resetPassword'), icon: 'refresh', onSelect: () => setDialog({ type: 'reset', user: u }) },
                        u.id !== me.id && {
                          label: u.status === 'active' ? t('admin.disable') : t('admin.enable'),
                          icon: 'shield',
                          onSelect: () => toggleStatus(u),
                        },
                        u.id !== me.id && {
                          label: t('admin.deleteUser'),
                          icon: 'trash',
                          danger: true,
                          onSelect: () => setDialog({ type: 'delete', user: u }),
                        },
                      ]}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <UserDialog dialog={dialog} users={users || []} onClose={() => setDialog(null)} onDone={(msg) => { setDialog(null); load(); if (msg) toast(msg); }} />
    </div>
  );
}


function UserDialog({ dialog, users, onClose, onDone }) {
  const { me } = useAuth();
  const min = me?.config?.minPasswordLength ?? 10;
  const id = useId();
  const [form, setForm] = useState({});
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setError(null);
    setBusy(false);
    const u = dialog?.user;
    setForm({
      username: u?.username || '',
      password: '',
      role: u?.role || 'user',
      status: u?.status || 'active',
      quotaMb: u?.storageQuotaBytes != null ? String(Math.round(u.storageQuotaBytes / MB)) : '',
      mustChange: true,
      books: 'delete',
      transferTo: '',
      confirmName: '',
    });
  }, [dialog]);

  if (!dialog) return null;
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
  const quotaBytes = form.quotaMb === '' ? null : Math.round(Number(form.quotaMb) * MB);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (dialog.type === 'create') {
        await api('/api/admin/users', {
          method: 'POST',
          body: { username: form.username, password: form.password, role: form.role, storageQuotaBytes: quotaBytes, mustChangePassword: form.mustChange },
        });
        onDone(t('admin.created_ok'));
      } else if (dialog.type === 'edit') {
        await api(`/api/admin/users/${dialog.user.id}`, {
          method: 'PATCH',
          body: { username: form.username, role: form.role, status: form.status, storageQuotaBytes: quotaBytes },
        });
        onDone(t('app.saved'));
      } else if (dialog.type === 'reset') {
        await api(`/api/admin/users/${dialog.user.id}/reset-password`, { method: 'POST', body: { password: form.password } });
        onDone(t('admin.passwordReset'));
      } else if (dialog.type === 'delete') {
        await api(`/api/admin/users/${dialog.user.id}`, {
          method: 'DELETE',
          body: { books: form.books, transferTo: form.books === 'transfer' ? form.transferTo : undefined },
        });
        onDone(t('app.saved'));
      }
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  const titles = {
    create: t('admin.newUser'),
    edit: t('admin.editUser'),
    reset: t('admin.resetPassword'),
    delete: t('admin.deleteUserTitle', { username: dialog.user?.username }),
  };
  const submitLabel = {
    create: t('admin.create'),
    edit: t('app.save'),
    reset: t('admin.resetPassword'),
    delete: t('admin.deleteUser'),
  }[dialog.type];
  const deleteBlocked =
    dialog.type === 'delete' && (form.confirmName !== dialog.user.username || (form.books === 'transfer' && !form.transferTo));

  return (
    <Modal
      open
      title={titles[dialog.type]}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t('app.cancel')}
          </button>
          <button
            type="submit"
            form={`${id}-form`}
            className={`btn ${dialog.type === 'delete' ? 'btn-danger' : 'btn-primary'}`}
            disabled={busy || deleteBlocked}
          >
            {busy ? t('app.saving') : submitLabel}
          </button>
        </>
      }
    >
      <form id={`${id}-form`} onSubmit={submit} className="stack" noValidate>
        {error && (
          <div className="alert alert-error" role="alert">
            {error}
          </div>
        )}
        {(dialog.type === 'create' || dialog.type === 'edit') && (
          <>
            <div className="field">
              <label htmlFor={`${id}-u`}>{t('admin.username')}</label>
              <input id={`${id}-u`} value={form.username} onChange={set('username')} autoComplete="off" autoCapitalize="none" required />
            </div>
            {dialog.type === 'create' && (
              <div className="field">
                <label htmlFor={`${id}-p`}>{t('admin.initialPassword')}</label>
                <input id={`${id}-p`} type="text" value={form.password} onChange={set('password')} autoComplete="new-password" minLength={min} required />
                <p className="hint">{t('password.hint', { min })}</p>
              </div>
            )}
            <div className="field">
              <label htmlFor={`${id}-r`}>{t('admin.role')}</label>
              <select id={`${id}-r`} value={form.role} onChange={set('role')}>
                <option value="user">{t('admin.roles.user')}</option>
                <option value="admin">{t('admin.roles.admin')}</option>
              </select>
            </div>
            {dialog.type === 'edit' && (
              <div className="field">
                <label htmlFor={`${id}-s`}>{t('admin.status')}</label>
                <select id={`${id}-s`} value={form.status} onChange={set('status')}>
                  <option value="active">{t('admin.statuses.active')}</option>
                  <option value="disabled">{t('admin.statuses.disabled')}</option>
                </select>
              </div>
            )}
            <div className="field">
              <label htmlFor={`${id}-q`}>{t('admin.quota')}</label>
              <input id={`${id}-q`} type="number" min="0" inputMode="numeric" value={form.quotaMb} onChange={set('quotaMb')} placeholder={t('admin.unlimited')} />
              <p className="hint">{t('admin.quotaHint')}</p>
            </div>
            {dialog.type === 'create' && (
              <label className="check">
                <input type="checkbox" checked={form.mustChange} onChange={set('mustChange')} />
                <span>{t('admin.mustChange')}</span>
              </label>
            )}
          </>
        )}
        {dialog.type === 'reset' && (
          <>
            <p>{t('admin.resetPasswordText', { username: dialog.user.username })}</p>
            <div className="field">
              <label htmlFor={`${id}-np`}>{t('admin.newPassword')}</label>
              <input id={`${id}-np`} type="text" value={form.password} onChange={set('password')} autoComplete="new-password" minLength={min} required />
              <p className="hint">{t('password.hint', { min })}</p>
            </div>
          </>
        )}
        {dialog.type === 'delete' && (
          <>
            <p>{t('admin.deleteUserText', { count: dialog.user.bookCount })}</p>
            <fieldset className="stack">
              <legend className="visually-hidden">{t('admin.books')}</legend>
              <label className="check">
                <input type="radio" name="books" value="delete" checked={form.books === 'delete'} onChange={set('books')} />
                <span>{t('admin.deleteBooks')}</span>
              </label>
              <label className="check">
                <input type="radio" name="books" value="transfer" checked={form.books === 'transfer'} onChange={set('books')} />
                <span>{t('admin.transferBooks')}</span>
              </label>
              {form.books === 'transfer' && (
                <select value={form.transferTo} onChange={set('transferTo')} aria-label={t('admin.chooseUser')}>
                  <option value="">{t('admin.chooseUser')}</option>
                  {users
                    .filter((u) => u.id !== dialog.user.id)
                    .map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.username}
                      </option>
                    ))}
                </select>
              )}
            </fieldset>
            <div className="field">
              <label htmlFor={`${id}-c`}>{t('admin.typeToConfirm', { username: dialog.user.username })}</label>
              <input id={`${id}-c`} value={form.confirmName} onChange={set('confirmName')} autoComplete="off" autoCapitalize="none" />
            </div>
          </>
        )}
      </form>
    </Modal>
  );
}
