import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Home from './page.js';
import VendorPortal from './vendor/page.js';
import CourierPortal from './courier/page.js';
import AdminPortal from './ops-admin/AdminPortal.js';
import { metadata as operationsAdminMetadata } from './ops-admin/layout.js';

test('customer home renders the pilot service catalog and persona navigation', () => {
  const markup = renderToStaticMarkup(createElement(Home));

  assert.match(markup, /Choose your care/);
  assert.match(markup, /Wash &amp; fold/);
  assert.match(markup, /Dry cleaning/);
  assert.match(markup, /Ironing/);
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
  assert.match(markup, /href="\/auth"/);
  assert.doesNotMatch(markup, /Explore the demo|Karu Fresh Fold|DEMO DIRECTORY/);
  assert.doesNotMatch(markup, /href="\/(?:ops-admin|admin)(?:\/|")/);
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
  assert.doesNotMatch(vendorMarkup + courierMarkup, /href="\/(?:ops-admin|admin)(?:\/|")/);
});

test('admin controls stay hidden until an administrator token is verified', () => {
  const markup = renderToStaticMarkup(createElement(AdminPortal));

  assert.match(markup, /Verifying administrator access/);
  assert.doesNotMatch(markup, /<button|<input|\/api\/admin\//);
});

test('operations admin routes are excluded from search indexing', () => {
  assert.deepEqual(operationsAdminMetadata.robots, { index: false, follow: false });
});
