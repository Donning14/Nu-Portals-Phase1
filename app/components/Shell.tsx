import { Link } from 'react-router';
import type { ReactNode } from 'react';
import { HeaderAuth } from './HeaderAuth';
import { AdminMenu } from './AdminMenu';

export function Shell({ children }: { children: ReactNode }) {
  return (
    <>
      <header className="header">
        <div className="header-top">
          <div className="container header-top-inner">
            <Link to="/" aria-label="Nu-Portals home">
              <img className="logo" src="/logo.svg" alt="Nu-Portals" />
            </Link>
            <div className="header-actions">
              <Link className="btn nav-cta" to="/contact">
                Start a conversation
              </Link>
              <HeaderAuth />
            </div>
          </div>
        </div>
        <nav className="header-nav" aria-label="Site">
          <div className="container navlinks">
            <Link to="/">Home</Link>
            <Link to="/about">About</Link>
            <Link to="/services">Services</Link>
            <Link to="/ai-simulation">AI Simulation</Link>
            <Link to="/contact">Contact</Link>
            <Link to="/communication-preferences">Preferences</Link>
            <AdminMenu />
          </div>
        </nav>
      </header>
      <main>{children}</main>
      <footer>
        <div className="container">
          <b>Nu-Portals</b>
          <p>AI solutions from ideation through ongoing support.</p>
          <div className="navlinks">
            <Link to="/ai-simulation">AI Simulation</Link>
            <a href="/policies/sms-terms.html">SMS Terms</a>
            <a href="/policies/sms-consent.html">SMS Consent</a>
            <a href="/policies/sms-privacy.html">SMS Privacy</a>
          </div>
          <small>Legal documents refer to AnuPortal.com; confirm entity naming before publication.</small>
        </div>
      </footer>
    </>
  );
}

export function Page({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Shell>
      <section className="page">
        <div className="container">
          <h1>{title}</h1>
          {children}
        </div>
      </section>
    </Shell>
  );
}
