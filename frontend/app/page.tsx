import { ArrowRight, Clock3, MapPin, ShieldCheck, Truck, WashingMachine } from 'lucide-react';
import Brand from './components/Brand';
import { corridorZones } from './corridor';

const portals = [
  { href: '/portal/customer', title: 'Customer', detail: 'Book pickup, choose care, and track every order.', icon: MapPin },
  { href: '/portal/vendor', title: 'Laundry partner', detail: 'Manage incoming orders, capacity, pricing, and payouts.', icon: WashingMachine },
  { href: '/portal/courier', title: 'Courier', detail: 'Go online, accept dispatches, and complete deliveries.', icon: Truck },
];

export default function LandingPage() {
  return (
    <main className="landing-page">
      <header className="landing-header">
        <Brand />
        <nav aria-label="Main navigation">
          <a href="#portals">Portals</a>
          <a href="/login">Sign in</a>
        </nav>
      </header>

      <section className="landing-hero">
        <div className="landing-copy">
          <span className="eyebrow">LAUNDRY, TAKEN CARE OF</span>
          <h1>Your week,<br /><em>lighter.</em></h1>
          <p>Book trusted neighborhood laundry pickup and delivery across the Abuja–Karu corridor.</p>
        </div>
        <form className="corridor-preview" action="/portal/customer" method="get">
          <span className="eyebrow">START WITH YOUR ADDRESS</span>
          <label htmlFor="pickup-preview">Pickup address</label>
          <input id="pickup-preview" name="pickup" placeholder="Street, estate, or landmark" autoComplete="street-address" />
          <label htmlFor="zone-preview">Service area</label>
          <select id="zone-preview" name="zone" defaultValue={corridorZones[0].name}>
            {corridorZones.map((zone) => <option key={zone.name} value={zone.name}>{zone.name}</option>)}
          </select>
          <button type="submit">Preview nearby care <ArrowRight size={17} /></button>
          <small><Clock3 size={13} /> Live partner availability and prices</small>
        </form>
      </section>

      <section className="landing-portals" id="portals">
        <div className="landing-section-title">
          <div><span className="eyebrow">ONE SERVICE, FOUR WORKSPACES</span><h2>Choose your portal</h2></div>
          <span>Secure, role-based access</span>
        </div>
        <div className="portal-card-grid">
          {portals.map(({ href, title, detail, icon: Icon }) => (
            <a className="portal-entry-card" href={href} key={href}>
              <span className="portal-card-icon"><Icon size={20} /></span>
              <strong>{title}</strong>
              <span>{detail}</span>
              <ArrowRight size={17} className="portal-card-arrow" />
            </a>
          ))}
          <a className="portal-entry-card ops-entry-card" href="/portal/admin">
            <span className="portal-card-icon"><ShieldCheck size={20} /></span>
            <strong>Operations admin</strong>
            <span>Approvals, reconciliation, payouts, disputes, and audit tools.</span>
            <ArrowRight size={17} className="portal-card-arrow" />
          </a>
        </div>
      </section>
      <footer className="landing-footer"><Brand /><span>Clean clothes. Lighter days.</span><span>NASARAWA · NIGERIA</span></footer>
    </main>
  );
}
