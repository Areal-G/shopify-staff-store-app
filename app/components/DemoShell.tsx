// The frame around the app in demo mode, standing in for the Shopify admin: a side menu where the admin
// would show the app's navigation, a bar that says this is a demo, and toasts.

import { useEffect, useState, type ReactNode } from 'react';
import { NavLink, useNavigate } from 'react-router';
import { DEMO_TOAST_EVENT } from '../lib/toast';
import { NAV_ITEMS } from './nav';

interface Toast {
  id: number;
  message: string;
  isError: boolean;
}

export function DemoShell({ shopName, children }: { shopName: string; children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const navigate = useNavigate();

  // In the Shopify admin, App Bridge turns clicks on <s-link href> and <s-button href> into client-side
  // navigation. The demo does the same, so pages behave alike in both.
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
      const target = event
        .composedPath()
        .find(
          (node): node is HTMLElement =>
            node instanceof HTMLElement &&
            (node.tagName === 'S-LINK' || node.tagName === 'S-BUTTON') &&
            node.hasAttribute('href'),
        );
      const href = target?.getAttribute('href');
      if (!target || !href || target.getAttribute('target') === '_blank' || !href.startsWith('/')) return;
      if (target.hasAttribute('download')) return;
      event.preventDefault();
      void navigate(href);
    };
    document.addEventListener('click', onClick);
    return () => {
      document.removeEventListener('click', onClick);
    };
  }, [navigate]);

  useEffect(() => {
    let next = 0;
    const onToast = (event: Event) => {
      const { message, isError } = (event as CustomEvent<{ message: string; isError: boolean }>).detail;
      const id = ++next;
      setToasts((current) => [...current, { id, message, isError }]);
      window.setTimeout(() => {
        setToasts((current) => current.filter((toast) => toast.id !== id));
      }, 4000);
    };
    window.addEventListener(DEMO_TOAST_EVENT, onToast);
    return () => {
      window.removeEventListener(DEMO_TOAST_EVENT, onToast);
    };
  }, []);

  return (
    <div className="demo-shell">
      <header className="demo-bar">
        <span className="demo-bar__app">Staff Store Manager</span>
        <span className="demo-bar__shop">{shopName}</span>
        <span className="demo-bar__badge">
          Demo mode<span className="demo-bar__more">: fake Shopify, local data</span>
        </span>
      </header>
      <div className="demo-body">
        <nav className="demo-nav" aria-label="App">
          {NAV_ITEMS.map((item) => (
            <NavLink
              key={item.href}
              to={item.href}
              end={item.href === '/app' || item.href === '/app/employees'}
              className={({ isActive }) => (isActive ? 'demo-nav__link demo-nav__link--active' : 'demo-nav__link')}
            >
              {item.label}
            </NavLink>
          ))}
        </nav>
        <main className="demo-main">{children}</main>
      </div>
      <div className="demo-toasts" role="status" aria-live="polite">
        {toasts.map((toast) => (
          <div key={toast.id} className={toast.isError ? 'demo-toast demo-toast--error' : 'demo-toast'}>
            {toast.message}
          </div>
        ))}
      </div>
    </div>
  );
}
