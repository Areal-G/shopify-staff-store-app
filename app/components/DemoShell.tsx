// The frame around the app in demo mode, standing in for a store's admin: a dark top bar, the store's side
// menu with the app's pages under Apps, and toasts. On a phone the side menu folds behind a menu button and the
// app's pages become a row of tabs.

import { useEffect, useState, type ReactNode } from 'react';
import { Link, NavLink, useLocation } from 'react-router';
import { DEMO_TOAST_EVENT } from '../lib/toast';
import { NAV_ITEMS, isNavActive } from './nav';
import { Icon, type IconName } from './ui';

interface Toast {
  id: number;
  message: string;
  isError: boolean;
}

// The sample shop's storefront: the Fernhill theme's live demo, where staff spend the allowances set here.
export const STORE_URL = 'https://fernhill.arealjagema.com';

// The store's own menu. These are pictures of the admin around the app, so they go nowhere.
const STORE_LINKS: { icon: IconName; label: string; badge?: string }[] = [
  { icon: 'home', label: 'Home' },
  { icon: 'orders', label: 'Orders', badge: '14' },
  { icon: 'products', label: 'Products' },
  { icon: 'customers', label: 'Customers' },
  { icon: 'content', label: 'Content' },
  { icon: 'analytics', label: 'Analytics' },
  { icon: 'marketing', label: 'Marketing' },
  { icon: 'discounts', label: 'Discounts' },
];

export function DemoShell({ shopName, children }: { shopName: string; children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const location = useLocation();
  // The phone menu stays open only on the page it was opened on, so following a link closes it.
  const [menuOpenOn, setMenuOpenOn] = useState<string | null>(null);
  const menuOpen = menuOpenOn === location.pathname;

  useEffect(() => {
    let next = 0;
    const onToast = (event: Event) => {
      const { message, isError } = (event as CustomEvent<{ message: string; isError: boolean }>).detail;
      const id = ++next;
      setToasts((current) => [...current, { id, message, isError }]);
      // Errors stay until dismissed, so a slow reader or a magnifier user can still find them.
      if (!isError) {
        window.setTimeout(() => {
          setToasts((current) => current.filter((toast) => toast.id !== id));
        }, 4000);
      }
    };
    window.addEventListener(DEMO_TOAST_EVENT, onToast);
    return () => {
      window.removeEventListener(DEMO_TOAST_EVENT, onToast);
    };
  }, []);

  return (
    <div className="ss shell">
      <header className="topbar">
        <button
          type="button"
          className="topbar__icon topbar__menu"
          aria-label="Menu"
          aria-expanded={menuOpen}
          onClick={() => {
            setMenuOpenOn(menuOpen ? null : location.pathname);
          }}
        >
          <Icon name="list" size={20} />
        </button>
        <div className="topbar__brand">
          <span className="topbar__tile hide-phone" aria-hidden="true">
            FS
          </span>
          <span className="topbar__brand-name">{shopName}</span>
        </div>
        <span className="topbar__app">Staff Store</span>
        <label className="topbar__search">
          <Icon name="search" size={15} />
          <input aria-label="Search the store" placeholder="Search" />
          <kbd>Ctrl K</kbd>
        </label>
        <span className="demo-badge">
          <span className="hide-phone">Demo store</span>
          <span className="only-phone">Demo</span>
        </span>
        <a className="topbar__store" href={STORE_URL} target="_blank" rel="noreferrer" aria-label="View store">
          <Icon name="eye" size={16} />
          <span className="hide-phone">View store</span>
        </a>
        <button type="button" className="topbar__icon bell" aria-label="Notifications">
          <Icon name="bell" size={17} />
        </button>
        <div className="topbar__me hide-phone">
          <span className="avatar me">MO</span>
          <span>Mia Ortiz</span>
        </div>
      </header>
      <nav className="mobile-tabs" aria-label="Staff Store pages">
        {NAV_ITEMS.map((item) => (
          <Link key={item.href} to={item.href} className={isNavActive(item.href, location.pathname) ? 'tab on' : 'tab'}>
            {item.short}
          </Link>
        ))}
      </nav>
      <div className="shell__body">
        <nav className={menuOpen ? 'sidebar open' : 'sidebar'} aria-label="Store">
          {STORE_LINKS.map((link) => (
            <span key={link.label} className="side-link" aria-disabled="true">
              <Icon name={link.icon} size={16} className="c-text2" />
              {link.label}
              {link.badge ? <span className="side-badge num">{link.badge}</span> : null}
            </span>
          ))}
          <div className="side-apps">
            Apps
            <Icon name="chev" size={14} className="c-muted" />
          </div>
          <Link to="/app" className="side-link this-app">
            <span className="app-mark">
              <Icon name="bagcheck" size={12} className="c-white" stroke={2.4} />
            </span>
            Staff Store
          </Link>
          {NAV_ITEMS.map((item) => (
            <NavLink
              key={item.href}
              to={item.href}
              className={() => (isNavActive(item.href, location.pathname) ? 'side-sub on' : 'side-sub')}
              aria-current={isNavActive(item.href, location.pathname) ? 'page' : undefined}
            >
              {item.label}
            </NavLink>
          ))}
          <div style={{ marginTop: 'auto', paddingTop: 24 }}>
            <span className="side-link" aria-disabled="true">
              <Icon name="gear" size={16} className="c-text2" />
              Settings
            </span>
          </div>
        </nav>
        <main className="shell__main">{children}</main>
      </div>
      <div className="toasts">
        <div role="alert">
          {toasts
            .filter((toast) => toast.isError)
            .map((toast) => (
              <div key={toast.id} className="toast error">
                {toast.message}
                <button
                  type="button"
                  className="toast__close"
                  aria-label="Dismiss"
                  onClick={() => {
                    setToasts((current) => current.filter((item) => item.id !== toast.id));
                  }}
                >
                  ×
                </button>
              </div>
            ))}
        </div>
        <div role="status" aria-live="polite">
          {toasts
            .filter((toast) => !toast.isError)
            .map((toast) => (
              <div key={toast.id} className="toast">
                {toast.message}
              </div>
            ))}
        </div>
      </div>
    </div>
  );
}
