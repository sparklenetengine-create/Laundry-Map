import { NextRequest, NextResponse } from 'next/server';

const roleByPath = [
  ['/portal/customer', 'CUSTOMER'],
  ['/portal/vendor', 'VENDOR'],
  ['/portal/courier', 'COURIER'],
  ['/portal/admin', 'ADMIN'],
] as const;

export function proxy(request: NextRequest) {
  const match = roleByPath.find(([path]) => request.nextUrl.pathname === path || request.nextUrl.pathname.startsWith(`${path}/`));
  const hostname = request.nextUrl.hostname.toLowerCase();
  const productionDomain = hostname === 'laundrymap.ng' || hostname.endsWith('.laundrymap.ng');
  if (!match || !productionDomain || request.cookies.has('laundry_map_access')) return NextResponse.next();

  const [, role] = match;
  const returnTo = `${request.nextUrl.pathname}${request.nextUrl.search}`;
  const loginUrl = new URL(role === 'ADMIN' ? '/ops-admin/login' : '/login', request.url);
  if (role !== 'ADMIN') loginUrl.searchParams.set('role', role);
  loginUrl.searchParams.set('returnTo', returnTo);
  return NextResponse.redirect(loginUrl);
}

export const config = {
  matcher: ['/portal/:path*'],
};
