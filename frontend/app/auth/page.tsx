'use client';

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowUpRight, WashingMachine } from 'lucide-react';

const API = process.env.NEXT_PUBLIC_API_URL!;

export default function AuthPage() {
  const router = useRouter();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');

  async function submitAuth(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setNotice('');
    const fields = new FormData(event.currentTarget);
    const body = mode === 'register'
      ? { fullName: fields.get('name'), email: fields.get('email'), phone: fields.get('phone'), password: fields.get('password') }
      : { email: fields.get('email'), password: fields.get('password') };
    try {
      const response = await fetch(`${API}/api/auth/${mode === 'register' ? 'register' : 'login'}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? 'Unable to sign in');
      if (data.user.role !== 'CUSTOMER') throw new Error('This sign-in is for customer accounts. Use your partner workspace to continue.');
      localStorage.setItem('laundryMapToken', data.token);
      localStorage.setItem('laundryMapUser', JSON.stringify(data.user));
      router.replace('/');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Unable to sign in');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="auth-route">
      <a className="brand" href="/" aria-label="Laundry Map home"><span className="brand-mark"><WashingMachine size={19} /></span><span>laundry<span className="brand-light">map</span></span></a>
      <section className="auth-route-card">
        <span className="eyebrow">YOUR ACCOUNT</span>
        <h1>{mode === 'login' ? 'Welcome back.' : 'Let’s get started.'}</h1>
        <p>Book trusted neighborhood laundry care and follow every order.</p>
        {notice && <div className="auth-route-notice" role="alert">{notice}</div>}
        <form onSubmit={submitAuth} className="auth-form">
          {mode === 'register' && <label>Full name<input name="name" autoComplete="name" minLength={2} required /></label>}
          <label>Email address<input name="email" type="email" autoComplete="email" required /></label>
          {mode === 'register' && <label>Nigerian mobile<input name="phone" type="tel" placeholder="+2348012345678" pattern="\+234[0-9]{10}" required /></label>}
          <label>Password<input name="password" type="password" autoComplete={mode === 'login' ? 'current-password' : 'new-password'} minLength={mode === 'register' ? 12 : 1} required /></label>
          <button className="solid-button wide" disabled={busy}>{busy ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create customer account'}<ArrowUpRight size={15} /></button>
        </form>
        <button className="text-button" onClick={() => { setNotice(''); setMode((current) => current === 'login' ? 'register' : 'login'); }}>
          {mode === 'login' ? 'New to Laundry Map? Create an account' : 'Already registered? Sign in'}
        </button>
        <p className="auth-route-partner">Partner accounts are provisioned by Laundry Map operations.</p>
      </section>
      <a className="auth-route-back" href="/">Explore the Laundry Map demo</a>
    </main>
  );
}
