'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { fetchApi } from '../api-client';

type Role = 'CUSTOMER' | 'VENDOR' | 'COURIER' | 'ADMIN';
type SessionUser = {
  id: string;
  full_name: string;
  email: string;
  role: Role;
  approvalStatus?: string;
  verificationStatus?: string;
  serviceZone?: string | null;
};

const portalByRole: Record<Role, string> = {
  CUSTOMER: '/portal/customer',
  VENDOR: '/portal/vendor',
  COURIER: '/portal/courier',
  ADMIN: '/portal/admin',
};

export default function PortalGuard({ role, children }: { role: Role; children: ReactNode }) {
  const router = useRouter();
  const [authorized, setAuthorized] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    void fetchApi('/api/auth/me').then(async (response) => {
      if (response.status === 401 || response.status === 403) {
        localStorage.removeItem('laundryMapToken');
        localStorage.removeItem('laundryMapUser');
        localStorage.removeItem('laundryMapAdminToken');
        const loginPath = role === 'ADMIN'
          ? '/ops-admin/login'
          : `/login?role=${role}&returnTo=${encodeURIComponent(window.location.pathname + window.location.search)}`;
        router.replace(loginPath);
        return;
      }
      if (!response.ok) throw new Error(`Session verification failed (${response.status}).`);
      const result = await response.json() as { user: SessionUser };
      if (!active) return;
      if (result.user.role !== role) {
        router.replace(portalByRole[result.user.role]);
        return;
      }
      if (result.user.approvalStatus === 'SUSPENDED' || result.user.verificationStatus === 'SUSPENDED') {
        setError('This account is suspended. Contact Laundry Map operations for assistance.');
        return;
      }
      if (role !== 'ADMIN') localStorage.setItem('laundryMapUser', JSON.stringify(result.user));
      setAuthorized(true);
    }).catch((cause: unknown) => {
      if (active) setError(cause instanceof Error ? cause.message : 'Unable to verify your session.');
    });
    return () => { active = false; };
  }, [role, router]);

  if (error) return <main className="portal-guard-message" role="alert">{error}<a href="/">Return to Laundry Map</a></main>;
  if (!authorized) return <main className="portal-guard-message" role="status">Verifying portal access…</main>;
  return children;
}
