import type { LoaderFunctionArgs } from 'react-router';
import { useLoaderData, useNavigation, useSearchParams } from 'react-router';
import { CartCard } from '../components/preview/CartCard';
import { CheckoutMessages } from '../components/preview/CheckoutMessages';
import { ShopperCard } from '../components/preview/ShopperCard';
import { VerdictCard } from '../components/preview/VerdictCard';
import { Icon, PageHeader } from '../components/ui';
import { formatItems, withQuantity } from '../lib/preview-cart';
import { showToast } from '../lib/toast';
import { requireAdmin } from '../services/context.server';
import { buildPreview } from '../services/preview.server';

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { shop, admin, demo } = await requireAdmin(request);
  return buildPreview(shop, admin, demo, new URL(request.url).searchParams);
};

function copyLink() {
  navigator.clipboard.writeText(window.location.href).then(
    () => {
      showToast('Link to this cart copied');
    },
    () => {
      showToast('Copy the address from the browser bar instead', { isError: true });
    },
  );
}

export default function CheckoutPreview() {
  const view = useLoaderData<typeof loader>();
  const [params, setParams] = useSearchParams();
  const loading = useNavigation().state === 'loading';

  // The cart lives in the address, so every change is a new address and "Copy link" shares this exact cart.
  const go = (change: (next: URLSearchParams) => void) => {
    const next = new URLSearchParams(params);
    next.set('who', view.who);
    next.set('items', formatItems(view.items));
    next.delete('group');
    change(next);
    setParams(next, { replace: true, preventScrollReset: true });
  };
  const setQuantity = (number: string, quantity: number) => {
    go((next) => {
      next.set('items', formatItems(withQuantity(view.items, number, quantity)));
    });
  };

  return (
    <div className="page">
      <PageHeader
        title="Checkout preview"
        subtitle="Build a cart as any shopper and see exactly what checkout will say. Nothing is ordered."
        actions={
          <button type="button" className="btn" onClick={copyLink}>
            <Icon name="copy" size={15} />
            Copy link to this cart
          </button>
        }
      />
      <div className={loading ? 'cols is-loading' : 'cols'}>
        <div className="col-main">
          <ShopperCard
            view={view}
            onChoose={(who) => {
              go((next) => {
                next.set('who', who);
              });
            }}
          />
          <CartCard
            view={view}
            onQuantity={setQuantity}
            onSearch={(text) => {
              go((next) => {
                if (text) next.set('find', text);
                else next.delete('find');
              });
            }}
          />
        </div>
        <aside className="col-side">
          <VerdictCard view={view} onApply={setQuantity} />
          <CheckoutMessages view={view} />
        </aside>
      </div>
    </div>
  );
}
