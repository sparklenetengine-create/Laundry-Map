'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowUpRight } from 'lucide-react';
import Brand from '../components/Brand';
import { apiJson } from '../api-client';
import { corridorZones } from '../corridor';

type Persona = 'CUSTOMER' | 'VENDOR' | 'COURIER';
type AuthResponse = {
  token: string;
  user: {
    id: string;
    full_name: string;
    email: string;
    role: Persona | 'ADMIN';
    approvalStatus?: string;
    verificationStatus?: string;
  };
};
const personaLabels: Record<Persona, string> = {
  CUSTOMER: 'Customer',
  VENDOR: 'Vendor Partner',
  COURIER: 'Courier',
};
const workspacePaths: Record<Persona, string> = {
  CUSTOMER: '/portal/customer',
  VENDOR: '/portal/vendor',
  COURIER: '/portal/courier',
};

export default function AuthPage({ initialMode = 'login' }: { initialMode?: 'login' | 'register' }) {
  const router = useRouter();
  const [role, setRole] = useState<Persona>('CUSTOMER');
  const [mode, setMode] = useState<'login' | 'register'>(initialMode);
  const [zoneName, setZoneName] = useState(corridorZones[0].name);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    const requestedRole = new URLSearchParams(window.location.search).get('role')?.toUpperCase();
    if (requestedRole === 'CUSTOMER' || requestedRole === 'VENDOR' || requestedRole === 'COURIER') setRole(requestedRole);
  }, []);

  async function submitAuth(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setNotice('');
    const fields = new FormData(event.currentTarget);
    const selectedZone = corridorZones.find((zone) => zone.name === zoneName);
    if (!selectedZone) {
      setNotice('Choose a service zone from the corridor list.');
      setBusy(false);
      return;
    }

    const common = {
      fullName: fields.get('name'),
      email: fields.get('email'),
      phone: fields.get('phone'),
      password: fields.get('password'),
    };
    const registration = role === 'CUSTOMER'
      ? { ...common, role }
      : role === 'VENDOR'
        ? {
          ...common,
          role,
          businessName: fields.get('businessName'),
          businessAddress: fields.get('businessAddress'),
          latitude: selectedZone.point.latitude,
          longitude: selectedZone.point.longitude,
        }
        : {
          ...common,
          role,
          vehicleType: fields.get('vehicleType'),
          serviceZone: zoneName,
        };
    const login = { email: fields.get('email'), password: fields.get('password') };

    try {
      const result = await apiJson<AuthResponse>(`/api/auth/${mode === 'register' ? 'register' : 'login'}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(mode === 'register' ? registration : login),
      });
      if (mode === 'register' && result.user.role !== role) {
        const accountType = result.user.role === 'ADMIN' ? 'operations administrator' : personaLabels[result.user.role];
        throw new Error(`This account belongs to the ${accountType} workspace. Select that role to sign in.`);
      }
      if (result.user.role === 'ADMIN') {
        localStorage.removeItem('laundryMapToken');
        localStorage.removeItem('laundryMapUser');
        localStorage.setItem('laundryMapAdminToken', result.token);
        router.replace('/portal/admin');
        return;
      }
      localStorage.removeItem('laundryMapAdminToken');
      localStorage.setItem('laundryMapToken', result.token);
      localStorage.setItem('laundryMapUser', JSON.stringify(result.user));
      const portalPath = workspacePaths[result.user.role];
      const returnTo = new URLSearchParams(window.location.search).get('returnTo');
      const destination = returnTo === portalPath || returnTo?.startsWith(`${portalPath}?`) ? returnTo : portalPath;
      router.replace(destination);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Unable to authenticate. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="auth-route">
      <Brand />
      <section className="auth-route-card">
        <span className="eyebrow">YOUR ACCOUNT</span>
        <h1>{mode === 'login' ? 'Welcome back.' : 'Join Laundry Map.'}</h1>
        <p>{role === 'CUSTOMER' ? 'Book trusted neighborhood laundry care and follow every order.' : `Register or sign in to your ${personaLabels[role].toLowerCase()} workspace.`}</p>
        <div className="auth-role-tabs" role="tablist" aria-label="Choose account type">
          {(['CUSTOMER', 'VENDOR', 'COURIER'] as const).map((item) => <button
            key={item}
            id={`auth-role-${item.toLowerCase()}`}
            type="button"
            role="tab"
            aria-selected={role === item}
            className={role === item ? 'active' : ''}
            onClick={() => { setRole(item); setNotice(''); }}
          >{personaLabels[item]}</button>)}
        </div>
        {notice && <div className="auth-route-notice" role="alert">{notice}</div>}
        <form onSubmit={submitAuth} className="auth-form">
          {mode === 'register' && <>
            <label>Full name<input name="name" autoComplete="name" minLength={2} required /></label>
            <label>Nigerian mobile<input name="phone" type="tel" placeholder="+2348012345678" pattern="\+234[0-9]{10}" required /></label>
            {role === 'VENDOR' && <>
              <label>Business name<input name="businessName" minLength={2} maxLength={160} required /></label>
              <label>Business address<input name="businessAddress" minLength={5} maxLength={500} required /></label>
            </>}
            {role === 'COURIER' && <label>Vehicle type<input name="vehicleType" minLength={2} maxLength={60} placeholder="Bicycle, motorcycle, car" required /></label>}
            {role !== 'CUSTOMER' && <label>Service zone<select value={zoneName} onChange={(event) => setZoneName(event.target.value)}>{corridorZones.map((zone) => <option key={zone.name} value={zone.name}>{zone.name}</option>)}</select></label>}
          </>}
          <label>Email address<input name="email" type="email" autoComplete="email" required /></label>
          <label>Password<input name="password" type="password" autoComplete={mode === 'login' ? 'current-password' : 'new-password'} minLength={mode === 'register' ? 12 : 1} required /></label>
          <button className="solid-button wide" disabled={busy}>{busy ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create account'}<ArrowUpRight size={15} /></button>
        </form>
        <button className="text-button" onClick={() => { setNotice(''); setMode((current) => current === 'login' ? 'register' : 'login'); }}>
          {mode === 'login' ? 'New here? Create an account' : 'Already registered? Sign in'}
        </button>
        {mode === 'register' && role !== 'CUSTOMER' && <p className="auth-route-partner">Partner accounts require operations approval before protected workspace features are available.</p>}
      </section>
      <a className="auth-route-back" href="/">Back to Laundry Map</a>
    </main>
  );
}
