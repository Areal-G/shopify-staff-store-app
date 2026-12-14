import { useEffect } from 'react';
import type { HeadersFunction, LinksFunction, LoaderFunctionArgs } from 'react-router';
import { Outlet, useLoaderData, useLocation, useNavigate, useRouteError } from 'react-router';
import { boundary } from '@shopify/shopify-app-react-router/server';
import { AppProvider } from '@shopify/shopify-app-react-router/react';

import { DemoShell } from '../components/DemoShell';
import { NAV_ITEMS } from '../components/nav';
import { useCloseMenusOnOutsideClick } from '../components/ui';
import { redirectToastMessage, showToast } from '../lib/toast';
import { requireAdmin } from '../services/context.server';
import appStyles from '../styles/app.css?url';

export const links: LinksFunction = () => [{ rel: 'stylesheet', href: appStyles }];

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { demo, shop } = await requireAdmin(request);
  return { demo, apiKey: process.env.SHOPIFY_API_KEY ?? '', shopName: shop.name || shop.domain };
};

/** A "toast" search parameter (set by a redirect after a save) is shown once, then dropped from the URL. */
function useToastFromUrl() {
  const location = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (!params.has('toast')) return;
    const message = redirectToastMessage(params.get('toast'));
    if (message) showToast(message);
    params.delete('toast');
    const search = params.toString();
    void navigate({ pathname: location.pathname, search: search ? `?${search}` : '' }, { replace: true });
  }, [location.pathname, location.search, navigate]);
}

export default function App() {
  const { demo, apiKey, shopName } = useLoaderData<typeof loader>();
  useToastFromUrl();
  useCloseMenusOnOutsideClick();

  if (demo) {
    return (
      <DemoShell shopName={shopName}>
        <Outlet />
      </DemoShell>
    );
  }

  return (
    <AppProvider apiKey={apiKey}>
      <s-app-nav>
        {NAV_ITEMS.map((item) => (
          // rel="home" marks the app's landing page; App Bridge leaves it out of the menu.
          <s-link key={item.href} href={item.href} {...(item.href === '/app' ? { rel: 'home' } : {})}>
            {item.label}
          </s-link>
        ))}
      </s-app-nav>
      <div className="ss embedded">
        <Outlet />
      </div>
    </AppProvider>
  );
}

// Shopify needs React Router to catch some thrown responses, so that their headers are included in the response.
export function ErrorBoundary() {
  return boundary.error(useRouteError());
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
