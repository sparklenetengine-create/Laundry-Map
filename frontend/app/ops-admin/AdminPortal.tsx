'use client';

import React, { useEffect, useState } from 'react';
import Brand from '../components/Brand';
import { fetchApi } from '../api-client';

const serviceOptions = [
  { id: 'WASH_AND_FOLD', label: 'Wash & Fold' },
  { id: 'EXPRESS_6H', label: 'Express 6h' },
  { id: 'DRY_CLEANING', label: 'Dry Cleaning' },
  { id: 'DUVET_BEDDING', label: 'Duvet & Bedding' },
  { id: 'IRONING', label: 'Ironing' },
  { id: 'IRONING_ONLY', label: 'Ironing Only' },
] as const;
type AdminTab = 'overview' | 'users' | 'vendors' | 'couriers' | 'orders' | 'refunds' | 'payments' | 'disputes' | 'ledger' | 'settings' | 'audit';

class AdminApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'AdminApiError';
  }
}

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
type CourierChoice = { user_id: string; full_name: string; verification_status: string; availability_status: string; is_active: boolean };

async function apiRequest<T>(path: string, token: string, init?: RequestInit): Promise<T> {
  const response = await fetchApi(path, {
    ...init,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...init?.headers },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new AdminApiError(payload.error ?? 'Request failed', response.status);
  return payload as T;
}

export default function AdminPortal() {
  const [token, setToken] = useState('');
  const [authorized, setAuthorized] = useState(false);
  const [notice, setNotice] = useState('');
  const [tab, setTab] = useState<AdminTab>('overview');
  const [loadingTab, setLoadingTab] = useState<AdminTab | null>(null);
  const [userSearch, setUserSearch] = useState('');
  const [overview, setOverview] = useState<Overview | null>(null);
  const [rows, setRows] = useState<Record<string, unknown>[]>([]);
  const [priceValues, setPriceValues] = useState<Record<string, string>>({});
  const [operatingHoursValues, setOperatingHoursValues] = useState<Record<string, string>>({});
  const [settingValues, setSettingValues] = useState<Record<string, string>>({});
  const [refundValues, setRefundValues] = useState<Record<string, { reference: string; reason: string }>>({});
  const [courierAssignments, setCourierAssignments] = useState<Record<string, string>>({});
  const [couriers, setCouriers] = useState<CourierChoice[]>([]);

  useEffect(() => {
    const saved = localStorage.getItem('laundryMapAdminToken');
    if (saved) setToken(saved);
    else window.location.replace('/ops-admin/login');
  }, []);

  useEffect(() => {
    if (!token) return;
    let active = true;
    apiRequest<Overview>('/api/admin/overview', token)
      .then((result) => {
        if (!active) return;
        setOverview(result);
        setAuthorized(true);
      })
      .catch(() => {
        if (!active) return;
        localStorage.removeItem('laundryMapAdminToken');
        setToken('');
        setAuthorized(false);
        window.location.replace('/ops-admin/login');
      });
    return () => { active = false; };
  }, [token]);

  useEffect(() => {
    if (!token || !authorized) return;
    void loadTab(tab);
  }, [token, authorized, tab, userSearch]);

  function handleRequestError(error: unknown, fallback: string) {
    if (error instanceof AdminApiError && (error.status === 401 || error.status === 403)) {
      localStorage.removeItem('laundryMapAdminToken');
      setToken('');
      setAuthorized(false);
      window.location.replace('/ops-admin/login');
      return;
    }
    setNotice(error instanceof Error ? error.message : fallback);
  }

  async function loadTab(nextTab: typeof tab) {
    setLoadingTab(nextTab);
    try {
      if (nextTab === 'overview') {
        setOverview(await apiRequest<Overview>('/api/admin/overview', token));
      } else if (nextTab === 'settings') {
        setRows(await apiRequest<Record<string, unknown>[]>('/api/admin/settings', token));
      } else if (nextTab === 'ledger') {
        const result = await apiRequest<{ entries: Record<string, unknown>[] }>('/api/admin/ledger?limit=100&offset=0', token);
        setRows(result.entries);
      } else if (nextTab === 'payments') {
        const result = await apiRequest<{ webhooks: Record<string, unknown>[]; reconciliations: Record<string, unknown>[] }>('/api/admin/payments', token);
        setRows([
          ...result.webhooks.map((row) => ({ log_type: 'WEBHOOK', ...row })),
          ...result.reconciliations.map((row) => ({ log_type: 'RECONCILIATION', ...row })),
        ]);
      } else if (nextTab === 'disputes') {
        setRows(await apiRequest<Record<string, unknown>[]>('/api/admin/disputes', token));
      } else if (nextTab === 'orders') {
        const [orders, courierRows] = await Promise.all([
          apiRequest<Record<string, unknown>[]>('/api/admin/orders', token),
          apiRequest<CourierChoice[]>('/api/admin/couriers', token),
        ]);
        setRows(orders);
        setCouriers(courierRows.filter((courier) => courier.verification_status === 'VERIFIED' && courier.is_active));
      } else if (nextTab === 'vendors') {
        setRows(await apiRequest<Record<string, unknown>[]>('/api/admin/vendors', token));
      } else {
        const path = nextTab === 'users'
          ? `/api/admin/users${userSearch.trim() ? `?search=${encodeURIComponent(userSearch.trim())}` : ''}`
          : `/api/admin/${nextTab}`;
        const result = await apiRequest<unknown>(path, token);
        const nextRows = Array.isArray(result)
          ? result as Record<string, unknown>[]
          : typeof result === 'object' && result !== null && 'entries' in result && Array.isArray(result.entries)
            ? result.entries as Record<string, unknown>[]
            : [];
        setRows(nextRows);
      }
    } catch (error) {
      handleRequestError(error, 'Unable to load admin data');
    } finally {
      setLoadingTab((current) => current === nextTab ? null : current);
    }
  }

  async function vendorStatus(id: string, approvalStatus: 'ACTIVE' | 'SUSPENDED') {
    try {
      await apiRequest(`/api/admin/vendors/${id}/status`, token, { method: 'PATCH', body: JSON.stringify({ approvalStatus }) });
      await loadTab(tab);
    } catch (error) {
      handleRequestError(error, 'Unable to update vendor');
    }
  }

  async function courierStatus(id: string, verificationStatus: 'VERIFIED' | 'SUSPENDED') {
    try {
      await apiRequest(`/api/admin/couriers/${id}/status`, token, { method: 'PATCH', body: JSON.stringify({ verificationStatus }) });
      await loadTab(tab);
    } catch (error) {
      handleRequestError(error, 'Unable to update courier');
    }
  }

  async function courierAvailability(id: string, availabilityStatus: 'OFFLINE' | 'AVAILABLE' | 'ON_DELIVERY') {
    try {
      await apiRequest(`/api/admin/couriers/${id}/status`, token, { method: 'PATCH', body: JSON.stringify({ availabilityStatus }) });
      await loadTab(tab);
    } catch (error) {
      handleRequestError(error, 'Unable to update courier availability');
    }
  }

  async function vendorCapacity(id: string, capacityStatus: 'OPEN' | 'BUSY' | 'CLOSED') {
    try {
      await apiRequest(`/api/admin/vendors/${id}/status`, token, {
        method: 'PATCH',
        body: JSON.stringify({ approvalStatus: 'ACTIVE', capacityStatus }),
      });
      await loadTab(tab);
    } catch (error) {
      handleRequestError(error, 'Unable to update vendor capacity');
    }
  }

  async function assignOrder(orderId: string) {
    const courierId = courierAssignments[orderId]?.trim();
    if (!courierId) return setNotice('Enter the courier account UUID.');
    try {
      await apiRequest(`/api/admin/orders/${orderId}/assign`, token, {
        method: 'POST',
        body: JSON.stringify({ courierId }),
      });
      setNotice('Courier assignment saved.');
      await loadTab('orders');
    } catch (error) {
      handleRequestError(error, 'Unable to assign courier');
    }
  }

  async function resolveDispute(id: string) {
    const resolution = window.prompt('Enter the resolution for this dispute:')?.trim();
    if (!resolution) return;
    try {
      await apiRequest(`/api/admin/disputes/${id}`, token, { method: 'PATCH', body: JSON.stringify({ resolution }) });
      setNotice('Dispute resolved.');
      await loadTab('disputes');
    } catch (error) {
      handleRequestError(error, 'Unable to resolve dispute');
    }
  }

  async function updateOperatingHours(id: string, approvalStatus: string) {
    try {
      const operatingHours: unknown = JSON.parse(operatingHoursValues[id] ?? '');
      if (typeof operatingHours !== 'object' || operatingHours === null || Array.isArray(operatingHours)) {
        throw new Error('Operating hours must be a JSON object.');
      }
      if (!['PENDING_APPROVAL', 'ACTIVE', 'SUSPENDED'].includes(approvalStatus)) {
        throw new Error('Vendor approval status is invalid.');
      }
      await apiRequest(`/api/admin/vendors/${id}/status`, token, {
        method: 'PATCH',
        body: JSON.stringify({ approvalStatus, operatingHours }),
      });
      setNotice('Vendor operating hours updated.');
      await loadTab('vendors');
    } catch (error) {
      handleRequestError(error, 'Unable to update vendor operating hours');
    }
  }

  async function userStatus(id: string, isActive: boolean) {
    try {
      await apiRequest(`/api/admin/users/${id}/status`, token, { method: 'PATCH', body: JSON.stringify({ isActive }) });
      await loadTab(tab);
    } catch (error) {
      handleRequestError(error, 'Unable to update user');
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
      handleRequestError(error, 'Unable to update vendor pricing');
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
      handleRequestError(error, 'Unable to update setting');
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
      handleRequestError(error, 'Unable to confirm refund');
    }
  }

  if (!authorized) return <main className="admin-login" role="status">Verifying administrator access…</main>;

  return (
    <main className="admin-shell">
      <aside className="admin-sidebar">
        <Brand className="admin-brand" />
        <nav>
          {(['overview', 'users', 'vendors', 'couriers', 'orders', 'refunds', 'payments', 'disputes', 'ledger', 'settings', 'audit'] as const).map((item) => (
            <button key={item} className={tab === item ? 'active' : ''} onClick={() => setTab(item)}>{item}</button>
          ))}
        </nav>
        <button className="admin-signout" onClick={() => { void fetchApi('/api/auth/logout', { method: 'POST' }); localStorage.removeItem('laundryMapAdminToken'); localStorage.removeItem('laundryMapToken'); localStorage.removeItem('laundryMapUser'); setAuthorized(false); setToken(''); window.location.replace('/ops-admin/login'); }}>Sign out</button>
      </aside>
      <section className="admin-content">
        <header><span>OPERATIONS</span><h1>{tab}</h1></header>
        {notice && <p className="admin-error">{notice}</p>}
        {tab === 'users' && <label className="admin-user-search">Search accounts<input type="search" value={userSearch} onChange={(event) => setUserSearch(event.target.value)} placeholder="Name, email, or phone" /></label>}
        {tab === 'overview' && overview && (
          <div className="admin-metrics">
            {overview.activeOrdersByStatus.map((item) => <article key={item.status}><small>{item.status}</small><strong>{item.count}</strong></article>)}
            {overview.paymentVolume.map((item) => <article key={item.payment_status}><small>{item.payment_status}</small><strong>{item.count}</strong><em>{formatKobo(item.kobo)}</em></article>)}
            {overview.vendorsByStatus.map((item) => <article key={item.approval_status}><small>Vendors · {item.approval_status}</small><strong>{item.count}</strong></article>)}
            {overview.courierActivity.map((item) => <article key={item.availability_status}><small>Couriers · {item.availability_status}</small><strong>{item.count}</strong></article>)}
            <article><small>Confirmed refunds</small><strong>{overview.confirmedRefunds}</strong></article>
          </div>
        )}
        {tab === 'overview' && !overview && loadingTab === 'overview' && <p className="empty-note" role="status">Loading platform overview…</p>}
        {tab !== 'overview' && (
          <div className="admin-table">
            {rows.map((row, index) => (
              <article key={String(row.id ?? row.order_id ?? row.key ?? index)}>
                <div>
                  {Object.entries(row).slice(0, 7).map(([key, value]) => (
                    <span key={key}><small>{key}</small>{/(?:_kobo|Kobo)$/i.test(key) && (typeof value === 'string' || typeof value === 'number')
                      ? formatKobo(value)
                      : typeof value === 'object' ? JSON.stringify(value) : String(value ?? '—')}</span>
                  ))}
                </div>
                {tab === 'vendors' && typeof row.id === 'string' && (
                  <>
                    <p className="payout-status">Payout status: <strong>{String(row.payout_status ?? 'UNKNOWN')}</strong> · Paystack subaccount {row.subaccount_configured === true ? 'configured' : 'not configured'}</p>
                    <div className="admin-actions">
                      <button onClick={() => vendorStatus(row.id as string, 'ACTIVE')}>Approve / activate</button>
                      <button onClick={() => vendorStatus(row.id as string, 'SUSPENDED')}>Suspend</button>
                      <button onClick={() => vendorCapacity(row.id as string, 'OPEN')}>Open storefront</button>
                      <button onClick={() => vendorCapacity(row.id as string, 'BUSY')}>Mark busy</button>
                      <button onClick={() => vendorCapacity(row.id as string, 'CLOSED')}>Close storefront</button>
                    </div>
                    <div className="admin-pricing">
                      {serviceOptions.map((service) => {
                        const price = (row.services as { service: string; priceKobo: number }[] | undefined)?.find((item) => item.service === service.id)?.priceKobo;
                        const inputKey = `${row.id}:${service.id}`;
                        return <label key={service.id}>{service.label}<span>₦</span><input aria-label={`${service.label} price in naira`} inputMode="decimal" type="number" min="0.01" step="0.01" placeholder={price == null ? 'No catalog price' : String(price / 100)} value={priceValues[inputKey] ?? ''} onChange={(event) => setPriceValues((current) => ({ ...current, [inputKey]: event.target.value }))} /><button onClick={() => updatePrice(row.id as string, service.id)}>Save</button></label>;
                      })}
                    </div>
                    <div className="admin-setting-editor">
                      <label>Operating hours JSON<textarea
                        aria-label={`${String(row.business_name ?? 'Vendor')} operating hours`}
                        value={operatingHoursValues[row.id] ?? JSON.stringify(row.operating_hours ?? {}, null, 2)}
                        onChange={(event) => setOperatingHoursValues((current) => ({ ...current, [row.id as string]: event.target.value }))}
                        rows={4}
                      /></label>
                      <button onClick={() => updateOperatingHours(row.id as string, String(row.approval_status))}>Save operating hours</button>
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
                {tab === 'orders' && typeof row.id === 'string' && row.payment_status === 'PAID' && Boolean(row.vendor_accepted_at) && !row.courier_id && (
                  <div className="admin-actions">
                    <label>Verified courier<select value={courierAssignments[row.id] ?? ''} onChange={(event) => setCourierAssignments((current) => ({ ...current, [row.id as string]: event.target.value }))}>
                      <option value="">Select courier</option>
                      {couriers.map((courier) => <option key={courier.user_id} value={courier.user_id}>{courier.full_name} · {courier.availability_status}</option>)}
                    </select></label>
                    <button onClick={() => void assignOrder(row.id as string)}>Assign courier</button>
                  </div>
                )}
                {tab === 'disputes' && row.status === 'OPEN' && typeof row.id === 'string' && (
                  <div className="admin-actions"><button onClick={() => void resolveDispute(row.id as string)}>Resolve dispute</button></div>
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
            {rows.length === 0 && <p className="empty-note" role="status">{loadingTab === tab ? 'Loading records…' : 'No records found.'}</p>}
          </div>
        )}
      </section>
    </main>
  );
}
