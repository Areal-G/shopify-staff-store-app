import type { PreviewView } from '../../services/preview.server';
import { closeMenus, Icon } from '../ui';

/** The preview cart: lines with steppers and the notes checkout raises, then the totals. */
export function CartCard({
  view,
  onQuantity,
  onSearch,
}: {
  view: PreviewView;
  onQuantity: (number: string, quantity: number) => void;
  onSearch: (text: string) => void;
}) {
  const inCart = new Map(view.cart.map((line) => [line.number, line.quantity]));
  return (
    <section className="card clip">
      <div className="card-head">
        <h2 className="h2">Cart</h2>
        <details className="menu">
          <summary className="btn g">
            <Icon name="plus" size={14} />
            Add product
          </summary>
          <div className="menu__list wide">
            <input
              className="input"
              placeholder="Search products, then Enter"
              aria-label="Search products"
              defaultValue={view.find}
              onKeyDown={(event) => {
                if (event.key !== 'Enter') return;
                event.preventDefault();
                onSearch(event.currentTarget.value.trim());
              }}
            />
            {view.products.length === 0 ? <div className="menu__heading">No products found</div> : null}
            {view.products.map((product) => (
              <button
                key={product.number}
                type="button"
                className="menu__product"
                onClick={() => {
                  closeMenus();
                  onQuantity(product.number, (inCart.get(product.number) ?? 0) + 1);
                }}
              >
                <span className="grow">
                  {product.title}
                  <span className="sm mut"> · {product.collection || 'No collection'}</span>
                </span>
                <span className="num sm">{product.price}</span>
              </button>
            ))}
          </div>
        </details>
      </div>

      {view.cart.length === 0 ? (
        <div className="row mut">The cart is empty. Add a product to see what checkout says.</div>
      ) : null}
      {view.cart.map((line) => (
        <div key={line.number} className="row top">
          <span className="thumb">
            <Icon name="products" size={18} className="c-faint" />
          </span>
          <div className="grow" style={{ minWidth: 0 }}>
            <div className="strong ink">{line.title}</div>
            <div className="sm mut">{line.collection}</div>
            {line.notes.map((note) => (
              <div key={note} className="sm bad-text inline g6" style={{ marginTop: 4 }}>
                <Icon name="alert" size={13} className="c-bad" />
                {note}
              </div>
            ))}
          </div>
          <div className="qty" role="group" aria-label={`Quantity of ${line.title}`}>
            <button
              type="button"
              className="btn g"
              aria-label={line.quantity === 1 ? `Remove ${line.title}` : 'Less'}
              onClick={() => {
                onQuantity(line.number, line.quantity - 1);
              }}
            >
              <Icon name={line.quantity === 1 ? 'x' : 'minus'} size={13} />
            </button>
            <span className="num">{line.quantity}</span>
            <button
              type="button"
              className="btn g"
              aria-label="More"
              onClick={() => {
                onQuantity(line.number, line.quantity + 1);
              }}
            >
              <Icon name="plus" size={13} />
            </button>
          </div>
          <span className="num strong ink line-total">{line.total}</span>
        </div>
      ))}

      <div className="totals num">
        <div>
          <span className="mut">Subtotal</span>
          <span className="strong ink">{view.subtotal}</span>
        </div>
        {view.cap ? (
          <div>
            <span className="mut">{view.cap.label}</span>
            <span className={view.cap.over ? 'bad-text strong' : undefined}>{view.cap.text}</span>
          </div>
        ) : null}
        {view.leftAfter ? (
          <div>
            <span className="mut">Allowance left after</span>
            <span className={view.leftAfter.over ? 'bad-text strong' : 'strong ink'}>{view.leftAfter.text}</span>
          </div>
        ) : null}
      </div>
    </section>
  );
}
