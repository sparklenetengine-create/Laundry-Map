import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Home from './page.js';
import VendorPortal from './vendor/page.js';
import CourierPortal from './courier/page.js';
import AdminPortal from './ops-admin/AdminPortal.js';
import { metadata as operationsAdminMetadata } from './ops-admin/layout.js';
import { resolveApiBaseUrl } from './api-client.js';

test('customer home renders the pilot service catalog and persona navigation', () => {
  const markup = renderToStaticMarkup(createElement(Home));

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
  assert.match(markup, /Menu \/ Account/);
  assert.match(markup, /Customer Portal/);
  assert.match(markup, /Vendor Partner Portal/);
  assert.match(markup, /Courier Portal/);
  assert.doesNotMatch(markup, /href="\/(?:ops-admin|admin)(?:\/|")|>Admin</);
});

test('vendor and courier routes open their role-gated workspaces', () => {
  const vendorMarkup = renderToStaticMarkup(createElement(VendorPortal));
  const courierMarkup = renderToStaticMarkup(createElement(CourierPortal));

  assert.match(vendorMarkup, /Incoming orders/);
  assert.match(vendorMarkup, /Partner accounts are provisioned/);
  assert.match(vendorMarkup, /Continue to vendor sign in/);
  assert.doesNotMatch(vendorMarkup, /New to Laundry Map\? Create an account/);
  assert.match(courierMarkup, /Routes ready to run/);
  assert.match(courierMarkup, /Partner and courier accounts are verified/);
  assert.doesNotMatch(vendorMarkup + courierMarkup, /href="\/(?:ops-admin|admin)(?:\/|")|>Admin</);
});

test('admin controls stay hidden until an administrator token is verified', () => {
  const markup = renderToStaticMarkup(createElement(AdminPortal));

  assert.match(markup, /Verifying administrator access/);
  assert.doesNotMatch(markup, /<button|<input|\/api\/admin\//);
});

test('operations admin routes are excluded from search indexing', () => {
  assert.deepEqual(operationsAdminMetadata.robots, { index: false, follow: false });
});

test('API origin resolution trims trailing slashes and rejects unsafe production origins', () => {
  assert.equal(resolveApiBaseUrl(' https://api.laundrymap.ng/// ', true), 'https://api.laundrymap.ng');
  assert.equal(resolveApiBaseUrl('http://localhost:4000/', false), 'http://localhost:4000');
  assert.throws(() => resolveApiBaseUrl('http://api.laundrymap.ng', true), /HTTPS API origin/);
  assert.throws(() => resolveApiBaseUrl('https://api.laundrymap.ng/v1', true), /HTTPS API origin/);
});
