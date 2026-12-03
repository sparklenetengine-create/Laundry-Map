import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextRequest } from 'next/server';
import LandingPage from './page.js';
import Workspace from './components/Workspace.js';
import AdminPortal from './ops-admin/AdminPortal.js';
import { metadata as operationsAdminMetadata } from './portal/admin/layout.js';
import { resolveApiBaseUrl } from './api-client.js';
import { proxy } from '../proxy.js';

test('frontpage is a portal-entry page with address and corridor preview', () => {
  const markup = renderToStaticMarkup(createElement(LandingPage));

  assert.match(markup, /Choose your portal/);
  assert.match(markup, /action="\/portal\/customer"/);
  assert.match(markup, /Pickup address/);
  assert.match(markup, /Service area/);
  assert.match(markup, /Operations admin/);
  assert.doesNotMatch(markup, /Choose your care|ORDER PREVIEW|LIVE SERVICE AREA/);
});

test('customer portal workspace retains live booking and tracking features', () => {
  const markup = renderToStaticMarkup(createElement(Workspace, { initialPersona: 'customer' }));

  assert.match(markup, /Choose your care/);
  assert.match(markup, /Wash &amp; fold/);
  assert.match(markup, /Dry cleaning/);
  assert.match(markup, /Ironing/);
  assert.match(markup, /Express 6h/);
  assert.match(markup, /Duvet &amp; bedding/);
  assert.match(markup, /Ironing only/);
  assert.match(markup, /Laundry partner/);
  assert.match(markup, /Courier/);
  assert.match(markup, /Karu/);
  assert.match(markup, /Mararaba/);
  assert.match(markup, /LIVE SERVICE AREA/);
  assert.match(markup, /Nasarawa/);
  assert.match(markup, /Abuja/);
  assert.match(markup, /Use my location/);
  assert.match(markup, /Search by name or area/);
  assert.match(markup, /Filter by service/);
  assert.match(markup, /ORDER PREVIEW/);
  assert.match(markup, /Pickup \+ delivery · NGN/);
  assert.match(markup, /href="\/register"/);
  assert.doesNotMatch(markup, /Explore the demo|Karu Fresh Fold|DEMO DIRECTORY/);
  assert.match(markup, /Customer Portal/);
  assert.match(markup, /Vendor Partner Portal/);
  assert.match(markup, /Courier Portal/);
});

test('unauthenticated portal requests redirect to the selected role login and preserve preview data', () => {
  const request = new NextRequest('https://laundrymap.ng/portal/customer?pickup=Main%20Street&zone=Karu');
  const response = proxy(request);

  assert.equal(response?.status, 307);
  assert.match(response?.headers.get('location') ?? '', /\/login\?/);
  assert.match(response?.headers.get('location') ?? '', /role=CUSTOMER/);
  assert.match(response?.headers.get('location') ?? '', /returnTo=%2Fportal%2Fcustomer/);
});

test('non-production portal requests reach the server-verified client guard', () => {
  const response = proxy(new NextRequest('https://laundry-map-preview.vercel.app/portal/vendor'));

  assert.equal(response?.headers.get('x-middleware-next'), '1');
});

test('vendor and courier routes expose their respective sign-in workspaces', () => {
  const vendorMarkup = renderToStaticMarkup(createElement(Workspace, { initialPersona: 'vendor' }));
  const courierMarkup = renderToStaticMarkup(createElement(Workspace, { initialPersona: 'courier' }));

  assert.match(vendorMarkup, /Incoming orders/);
  assert.match(vendorMarkup, /Continue to vendor sign in/);
  assert.match(courierMarkup, /Routes ready to run/);
  assert.match(courierMarkup, /Continue to courier sign in/);
});

test('admin controls stay hidden until an administrator token is verified', () => {
  const markup = renderToStaticMarkup(createElement(AdminPortal));

  assert.match(markup, /Verifying administrator access/);
  assert.doesNotMatch(markup, /<button|<input|\/api\/admin\//);
});

test('operations admin portal is excluded from search indexing', () => {
  assert.deepEqual(operationsAdminMetadata.robots, { index: false, follow: false });
});

test('API origin resolution trims trailing slashes and rejects unsafe production origins', () => {
  assert.equal(resolveApiBaseUrl(' https://api.laundrymap.ng/// ', true), 'https://api.laundrymap.ng');
  assert.equal(resolveApiBaseUrl('http://localhost:4000/', false), 'http://localhost:4000');
  assert.throws(() => resolveApiBaseUrl('http://api.laundrymap.ng', true), /HTTPS API origin/);
  assert.throws(() => resolveApiBaseUrl('https://api.laundrymap.ng/v1', true), /HTTPS API origin/);
});
