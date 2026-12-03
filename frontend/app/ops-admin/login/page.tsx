'use client';

import { useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import Brand from '../../components/Brand';
import { fetchApi } from '../../api-client';

export default function OperationsAdminLogin() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  async function login(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setNotice('');
    try {
      const response = await fetchApi('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error ?? 'Login failed');
      if (payload.user?.role !== 'ADMIN' || typeof payload.token !== 'string') {
        throw new Error('Administrator account required');
      }
      localStorage.removeItem('laundryMapToken');
      localStorage.removeItem('laundryMapUser');
      localStorage.setItem('laundryMapAdminToken', payload.token);
      window.location.replace('/portal/admin');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Login failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="auth-route ops-admin-login">
      <Brand />
      <section className="auth-route-card">
        <span className="eyebrow">LAUNDRY MAP OPERATIONS</span>
        <h1>Admin sign in</h1>
        <p>Restricted access for authorized operations staff.</p>
        {notice && <div className="auth-route-notice" role="alert">{notice}</div>}
        <form onSubmit={login} className="auth-form">
          <label>Email address<input type="email" autoComplete="username" value={email} onChange={(event) => setEmail(event.target.value)} required /></label>
          <label>Password<input type="password" autoComplete="current-password" minLength={12} value={password} onChange={(event) => setPassword(event.target.value)} required /></label>
          <button className="solid-button wide" disabled={busy}>{busy ? 'Please wait…' : 'Sign in securely'}<ArrowUpRight size={15} /></button>
        </form>
      </section>
    </main>
  );
}
