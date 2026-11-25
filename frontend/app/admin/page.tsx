'use client';

import { useEffect, useState } from 'react';

const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

type Overview = {
  activeOrdersByStatus: { status: string; count: number }[];
  paymentVolume: { payment_status: string; count: number; kobo: string }[];
  vendorsByStatus: { approval_status: string; count: number }[];
  courierActivity: { availability_status: string; count: number }[];
  confirmedRefunds: number;
};

async function apiRequest<T>(path: string, token: string, init?: RequestInit): Promise<T> {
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
  const [tab, setTab] = useState<'overview' | 'users' | 'vendors' | 'couriers' | 'orders' | 'refunds' | 'ledger' | 'settings'>('overview');
  const [overview, setOverview] = useState<Overview | null>(null);
  const [rows, setRows] = useState<Record<string, unknown>[]>([]);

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
      } else {
        setRows(await apiRequest<Record<string, unknown>[]>(`/api/admin/${nextTab}`, token));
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
        <strong>laundry<span>map</span></strong>
        <nav>
          {(['overview', 'users', 'vendors', 'couriers', 'orders', 'refunds', 'ledger', 'settings'] as const).map((item) => (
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
            {overview.paymentVolume.map((item) => <article key={item.payment_status}><small>{item.payment_status}</small><strong>{item.count}</strong><em>₦{(Number(item.kobo) / 100).toLocaleString('en-NG')}</em></article>)}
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
                  <div className="admin-actions">
                    <button onClick={() => vendorStatus(row.id as string, 'ACTIVE')}>Approve</button>
                    <button onClick={() => vendorStatus(row.id as string, 'SUSPENDED')}>Suspend</button>
                  </div>
                )}
                {tab === 'couriers' && typeof row.id === 'string' && (
                  <div className="admin-actions">
                    <button onClick={() => courierStatus(row.id as string, 'VERIFIED')}>Verify</button>
                    <button onClick={() => courierStatus(row.id as string, 'SUSPENDED')}>Suspend</button>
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
