import React from 'react';

export default function Brand({ href = '/', className = 'brand' }: { href?: string; className?: string }) {
  return <a className={className} href={href} aria-label="Laundry Map home">
    <span className="brand-mark"><svg aria-hidden="true" viewBox="0 0 32 32" width="21" height="21">
      <path d="M16 2.5a11 11 0 0 0-11 11c0 7.2 11 17 11 17s11-9.8 11-17a11 11 0 0 0-11-11Z" fill="#1d4ed8" />
      <rect x="9.5" y="7.5" width="13" height="16" rx="2" fill="#fff" />
      <path d="M12 10h1m2 0h5" stroke="#1d4ed8" strokeWidth="1.5" strokeLinecap="round" />
      <circle cx="16" cy="17" r="4.25" fill="none" stroke="#1d4ed8" strokeWidth="1.7" />
      <path d="M13.5 17a2.5 2.5 0 0 0 4.7 1.2" fill="none" stroke="#93c5fd" strokeWidth="1.3" strokeLinecap="round" />
    </svg></span>
    <span>Laundry Map</span>
  </a>;
}
