import { Link } from 'react-router';
import type { PreviewView } from '../../services/preview.server';
import { Chip } from '../ui';

/** The messages the shopper would read at checkout, drawn as a small checkout. */
export function CheckoutMessages({ view }: { view: PreviewView }) {
  const blocked = view.mode === 'BLOCK' && view.problems.length > 0;
  return (
    <section className="card pad stack g10">
      <div className="spread">
        <h2 className="h2">What {view.shopper?.firstName ?? 'the shopper'} sees at checkout</h2>
        <Chip>Store checkout</Chip>
      </div>
      <div className="checkout-mock">
        {blocked ? (
          view.problems.map((problem) => (
            <div key={problem.key} className="checkout-mock__error sm">
              {problem.message}
            </div>
          ))
        ) : (
          <div className="sm mut">
            {view.problems.length
              ? 'No message: the order goes through and the problems are logged.'
              : 'No message. The order can be paid.'}
          </div>
        )}
        <div className={blocked ? 'checkout-mock__pay off' : 'checkout-mock__pay'}>Pay now</div>
      </div>
      <Link to="/app/settings#messages" className="sm">
        Edit these messages in Settings
      </Link>
    </section>
  );
}
