'use client';

import { useEffect, useState } from 'react';
import Brand from '../components/Brand';

const API = process.env.NEXT_PUBLIC_API_URL ?? '';
const serviceOptions = [
  { id: 'WASH_AND_FOLD', label: 'Wash & Fold' },
  { id: 'DRY_CLEANING', label: 'Dry Cleaning' },
  { id: 'IRONING', label: 'Ironing' },
] as const;
type AdminTab = 'overview' | 'users' | 'vendors' | 'couriers' | 'orders' | 'refunds' | 'ledger' | 'settings' | 'audit';

function formatKobo(value: string | number) {
  return new Intl.NumberFormat('en-NG', {
    style: 'currency',
    currency: 'NGN',
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(Number(value) / 100);
}

type Overview = {
  activeOrdersByStatus: { status: string; count: number }[];
  paymentVolume: { payment_status: string; count: number; kobo: string }[];
  vendorsByStatus: { approval_status: string; count: number }[];
  courierActivity: { availability_status: string; count: number }[];
  confirmedRefunds: number;
};

async function apiRequest<T>(path: string, token: string, init?: RequestInit): Promise<T> {
  if (!API) throw new Error('NEXT_PUBLIC_API_URL is not configured.');
  const response = await fetch(`${API}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...init?.headers },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error ?? 'Request failed');
  return payload as T;
}

export default function AdminPortal() {
  const [token, setToken] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [notice, setNotice] = useState('');
  const [tab, setTab] = useState<AdminTab>('overview');
  const [overview, setOverview] = useState<Overview | null>(null);
  const [rows, setRows] = useState<Record<string, unknown>[]>([]);
  const [priceValues, setPriceValues] = useState<Record<string, string>>({});
  const [settingValues, setSettingValues] = useState<Record<string, string>>({});
  const [refundValues, setRefundValues] = useState<Record<string, { reference: string; reason: string }>>({});

  useEffect(() => {
    const saved = localStorage.getItem('laundryMapAdminToken');
    if (saved) setToken(saved);
  }, []);

  useEffect(() => {
    if (!token) return;
    void loadTab(tab);
  }, [token, tab]);

  async function login(event: React.FormEvent) {
    event.preventDefault();
    try {
      if (!API) throw new Error('NEXT_PUBLIC_API_URL is not configured.');
      const response = await fetch(`${API}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error ?? 'Login failed');
      if (payload.user.role !== 'ADMIN') throw new Error('Administrator account required');
      localStorage.setItem('laundryMapAdminToken', payload.token);
      setToken(payload.token);
      setNotice('');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Login failed');
    }
  }

  async function loadTab(nextTab: typeof tab) {
    try {
      if (nextTab === 'overview') {
        setOverview(await apiRequest<Overview>('/api/admin/overview', token));
      } else if (nextTab === 'settings') {
        setRows(await apiRequest<Record<string, unknown>[]>('/api/admin/settings', token));
      } else if (nextTab === 'ledger') {
        const result = await apiRequest<{ entries: Record<string, unknown>[] }>('/api/admin/ledger?limit=100&offset=0', token);
        setRows(result.entries);
      } else if (nextTab === 'vendors') {
        const [vendorRows, catalog] = await Promise.all([
          apiRequest<Record<string, unknown>[]>('/api/admin/vendors', token),
          apiRequest<{ id: string; services: { service: string; priceKobo: number }[] }[]>('/api/vendors?latitude=8.9912&longitude=7.6031', token),
        ]);
        const prices = new Map(catalog.map((vendor) => [vendor.id, vendor.services]));
        setRows(vendorRows.map((vendor) => ({ ...vendor, services: prices.get(String(vendor.id)) ?? [] })));
      } else {
        const result = await apiRequest<unknown>(`/api/admin/${nextTab}`, token);
        const nextRows = Array.isArray(result)
          ? result as Record<string, unknown>[]
          : typeof result === 'object' && result !== null && 'entries' in result && Array.isArray(result.entries)
            ? result.entries as Record<string, unknown>[]
            : [];
        setRows(nextRows);
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Unable to load admin data');
    }
  }

  async function vendorStatus(id: string, approvalStatus: 'ACTIVE' | 'SUSPENDED') {
    try {
      await apiRequest(`/api/admin/vendors/${id}/status`, token, { method: 'PATCH', body: JSON.stringify({ approvalStatus }) });
      await loadTab(tab);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Unable to update vendor');
    }
  }

  async function courierStatus(id: string, verificationStatus: 'VERIFIED' | 'SUSPENDED') {
    try {
      await apiRequest(`/api/admin/couriers/${id}/status`, token, { method: 'PATCH', body: JSON.stringify({ verificationStatus }) });
      await loadTab(tab);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Unable to update courier');
    }
  }

  async function courierAvailability(id: string, availabilityStatus: 'OFFLINE' | 'AVAILABLE' | 'ON_DELIVERY') {
    try {
      await apiRequest(`/api/admin/couriers/${id}/status`, token, { method: 'PATCH', body: JSON.stringify({ availabilityStatus }) });
      await loadTab(tab);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Unable to update courier availability');
    }
  }

  async function userStatus(id: string, isActive: boolean) {
    try {
      await apiRequest(`/api/admin/users/${id}/status`, token, { method: 'PATCH', body: JSON.stringify({ isActive }) });
      await loadTab(tab);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Unable to update user');
    }
  }

  async function updatePrice(vendorId: string, service: string) {
    const value = Number(priceValues[`${vendorId}:${service}`]);
    if (!Number.isFinite(value) || value <= 0) {
      setNotice('Enter a valid price in naira.');
      return;
    }
    try {
      await apiRequest(`/api/admin/pricing/${vendorId}/${service}`, token, { method: 'PUT', body: JSON.stringify({ priceNaira: value }) });
      setNotice('Vendor catalog price updated.');
      await loadTab('vendors');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Unable to update vendor pricing');
    }
  }

  async function updateSetting(key: string) {
    try {
      const value: unknown = JSON.parse(settingValues[key] ?? '');
      if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('Setting value must be a JSON object.');
      await apiRequest(`/api/admin/settings/${encodeURIComponent(key)}`, token, { method: 'PUT', body: JSON.stringify({ value }) });
      setNotice(`Setting "${key}" updated.`);
      await loadTab('settings');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Unable to update setting');
    }
  }

  async function confirmRefund(orderId: string) {
    const values = refundValues[orderId];
    if (!values?.reference.trim() || values.reason.trim().length < 3) {
      setNotice('Enter the provider refund reference and reason.');
      return;
    }
    try {
      await apiRequest(`/api/operations/orders/${orderId}/refund`, token, {
        method: 'POST',
        body: JSON.stringify({ refundReference: values.reference.trim(), reason: values.reason.trim() }),
      });
      setNotice('Refund confirmation recorded.');
      await loadTab('refunds');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Unable to confirm refund');
    }
  }

  if (!token) {
    return (
      <main className="admin-login">
        <form onSubmit={login} className="admin-login-card">
          <span className="eyebrow">LAUNDRY MAP OPERATIONS</span>
          <h1>Admin Portal</h1>
          {notice && <p className="admin-error">{notice}</p>}
          <label>Email<input type="email" value={email} onChange={(event) => setEmail(event.target.value)} required /></label>
          <label>Password<input type="password" value={password} onChange={(event) => setPassword(event.target.value)} minLength={12} required /></label>
          <button className="solid-button wide" type="submit">Sign in securely</button>
        </form>
      </main>
    );
  }

  return (
    <main className="admin-shell">
      <aside className="admin-sidebar">
        <Brand className="admin-brand" />
        <nav>
          {(['overview', 'users', 'vendors', 'couriers', 'orders', 'refunds', 'ledger', 'settings', 'audit'] as const).map((item) => (
            <button key={item} className={tab === item ? 'active' : ''} onClick={() => setTab(item)}>{item}</button>
          ))}
        </nav>
        <button className="admin-signout" onClick={() => { localStorage.removeItem('laundryMapAdminToken'); setToken(''); }}>Sign out</button>
      </aside>
      <section className="admin-content">
        <header><span>OPERATIONS</span><h1>{tab}</h1></header>
        {notice && <p className="admin-error">{notice}</p>}
        {tab === 'overview' && overview && (
          <div className="admin-metrics">
            {overview.activeOrdersByStatus.map((item) => <article key={item.status}><small>{item.status}</small><strong>{item.count}</strong></article>)}
            {overview.paymentVolume.map((item) => <article key={item.payment_status}><small>{item.payment_status}</small><strong>{item.count}</strong><em>{formatKobo(item.kobo)}</em></article>)}
            {overview.vendorsByStatus.map((item) => <article key={item.approval_status}><small>Vendors · {item.approval_status}</small><strong>{item.count}</strong></article>)}
            {overview.courierActivity.map((item) => <article key={item.availability_status}><small>Couriers · {item.availability_status}</small><strong>{item.count}</strong></article>)}
            <article><small>Confirmed refunds</small><strong>{overview.confirmedRefunds}</strong></article>
          </div>
        )}
        {tab !== 'overview' && (
          <div className="admin-table">
            {rows.map((row, index) => (
              <article key={String(row.id ?? row.order_id ?? row.key ?? index)}>
                <div>
                  {Object.entries(row).slice(0, 7).map(([key, value]) => (
                    <span key={key}><small>{key}</small>{typeof value === 'object' ? JSON.stringify(value) : String(value ?? '—')}</span>
                  ))}
                </div>
                {tab === 'vendors' && typeof row.id === 'string' && (
                  <>
                    <div className="admin-actions">
                      <button onClick={() => vendorStatus(row.id as string, 'ACTIVE')}>Approve / activate</button>
                      <button onClick={() => vendorStatus(row.id as string, 'SUSPENDED')}>Suspend</button>
                    </div>
                    <div className="admin-pricing">
                      {serviceOptions.map((service) => {
                        const price = (row.services as { service: string; priceKobo: number }[] | undefined)?.find((item) => item.service === service.id)?.priceKobo;
                        const inputKey = `${row.id}:${service.id}`;
                        return <label key={service.id}>{service.label}<span>₦</span><input aria-label={`${service.label} price in naira`} inputMode="decimal" type="number" min="0.01" step="0.01" placeholder={price == null ? 'No catalog price' : String(price / 100)} value={priceValues[inputKey] ?? ''} onChange={(event) => setPriceValues((current) => ({ ...current, [inputKey]: event.target.value }))} /><button onClick={() => updatePrice(row.id as string, service.id)}>Save</button></label>;
                      })}
                    </div>
                  </>
                )}
                {tab === 'couriers' && typeof row.id === 'string' && (
                  <div className="admin-actions">
                    <button onClick={() => courierStatus(row.id as string, 'VERIFIED')}>Verify</button>
                    <button onClick={() => courierStatus(row.id as string, 'SUSPENDED')}>Suspend</button>
                    <button onClick={() => courierAvailability(row.id as string, row.availability_status === 'AVAILABLE' ? 'OFFLINE' : 'AVAILABLE')}>
                      {row.availability_status === 'AVAILABLE' ? 'Set offline' : 'Set available'}
                    </button>
                  </div>
                )}
                {tab === 'users' && typeof row.id === 'string' && typeof row.is_active === 'boolean' && (
                  <div className="admin-actions">
                    <button onClick={() => userStatus(row.id as string, !row.is_active)}>{row.is_active ? 'Suspend account' : 'Activate account'}</button>
                  </div>
                )}
                {tab === 'settings' && typeof row.key === 'string' && (
                  <div className="admin-setting-editor">
                    <label>JSON object value<textarea aria-label={`${row.key} setting value`} value={settingValues[row.key] ?? JSON.stringify(row.value ?? {}, null, 2)} onChange={(event) => setSettingValues((current) => ({ ...current, [row.key as string]: event.target.value }))} rows={5} /></label>
                    <button onClick={() => updateSetting(row.key as string)}>Save setting</button>
                  </div>
                )}
                {tab === 'refunds' && row.payment_reconciliation_required === true && typeof row.order_id === 'string' && (
                  <div className="admin-refund-editor">
                    <label>Provider refund reference<input value={refundValues[row.order_id]?.reference ?? ''} onChange={(event) => setRefundValues((current) => ({ ...current, [row.order_id as string]: { reference: event.target.value, reason: current[row.order_id as string]?.reason ?? '' } }))} /></label>
                    <label>Reason<input value={refundValues[row.order_id]?.reason ?? ''} onChange={(event) => setRefundValues((current) => ({ ...current, [row.order_id as string]: { reference: current[row.order_id as string]?.reference ?? '', reason: event.target.value } }))} /></label>
                    <button onClick={() => confirmRefund(row.order_id as string)}>Record completed refund</button>
                  </div>
                )}
              </article>
            ))}
            {rows.length === 0 && <p className="empty-note">No records found.</p>}
          </div>
        )}
      </section>
    </main>
  );
}
