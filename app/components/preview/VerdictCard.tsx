import type { PreviewView } from '../../services/preview.server';
import { plural } from '../../lib/format';
import { Tile } from '../ui';

function heading(view: PreviewView): string {
  switch (view.mode) {
    case 'BLOCK':
      return 'Checkout would stop this cart';
    case 'WARN':
      return 'Warn only: checkout lets it through and logs it';
    case 'OFF':
      return 'Checkout rules are off, so this cart goes through';
  }
}

/** Whether checkout would take the cart, and each problem with its fix. */
export function VerdictCard({
  view,
  onApply,
}: {
  view: PreviewView;
  onApply: (number: string, quantity: number) => void;
}) {
  if (view.problems.length === 0) {
    return (
      <section className="card pad verdict ok">
        <div className="inline g10">
          <Tile icon="check" background="#1a7f4f" color="#fff" size={32} />
          <div>
            <h2 className="verdict__title">Checkout would let this cart through</h2>
            <div className="sm mut">
              {view.mode === 'OFF' ? 'Checkout rules are off · ' : ''}checked in {view.checked}
            </div>
          </div>
        </div>
      </section>
    );
  }
  const blocked = view.mode === 'BLOCK';
  return (
    <section className={blocked ? 'card pad verdict bad' : 'card pad verdict warn'}>
      <div className="inline g10">
        <Tile icon={blocked ? 'x' : 'alert'} background={blocked ? '#d72c0d' : '#d99a00'} color="#fff" size={32} />
        <div>
          <h2 className="verdict__title">{heading(view)}</h2>
          <div className="sm mut">
            {plural(view.problems.length, 'problem')} · checked in {view.checked}
          </div>
        </div>
      </div>
      <ol className="problems">
        {view.problems.map((problem) => (
          <li key={problem.key}>
            <div className="ink">{problem.summary}</div>
            <div className="sm mut" style={{ marginTop: 2 }}>
              Fix: {problem.fix}
              {problem.apply ? (
                <>
                  {' · '}
                  <button
                    type="button"
                    className="link-btn"
                    onClick={() => {
                      if (problem.apply) onApply(problem.apply.number, problem.apply.quantity);
                    }}
                  >
                    Do it
                  </button>
                </>
              ) : null}
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
