import { moneyShort } from '../../lib/format';
import type { OverviewData } from '../../services/overview-page.server';

/** Pixel height of the tallest month's stack. */
const CHART_HEIGHT = 178;
/** A month with any spending still shows a sliver. */
const MIN_PART = 2;

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const monthTotal = (month: OverviewData['months'][number]) => month.parts.reduce((sum, part) => sum + part.cents, 0);

export function SpendingChart({
  months,
  series,
  untracked,
  period,
  currency,
}: Pick<OverviewData, 'months' | 'series' | 'untracked' | 'period' | 'currency'>) {
  const chartMax = Math.max(1, ...months.map(monthTotal));
  return (
    <section className="card pad16 stack g12 chart-card">
      <div className="spread">
        <h2 className="h2">Allowance spending by month</h2>
        <span className="sm mut">{period.never ? 'Last 3 months' : capitalise(period.this)}</span>
      </div>
      {series.length === 0 ? (
        <p className="mut">No group has an allowance yet, so there is nothing to chart.</p>
      ) : (
        <>
          <div
            className="chart"
            role="img"
            aria-label={months.map((month) => `${month.label}: ${moneyShort(monthTotal(month), currency)}`).join(', ')}
          >
            {months.map((month) => (
              <div key={month.label} className="chart__month">
                <span className="sm num strong">{moneyShort(monthTotal(month), currency)}</span>
                <div className="chart__stack">
                  {month.parts
                    .filter((part) => part.cents > 0)
                    .map((part) => (
                      <div
                        key={part.shade}
                        className={`chart__part shade-${String(part.shade)}`}
                        style={{ height: Math.max(MIN_PART, Math.round((part.cents / chartMax) * CHART_HEIGHT)) }}
                      />
                    ))}
                </div>
                <span className="sm mut">{month.label}</span>
              </div>
            ))}
          </div>
          <div className="inline g16 sm">
            {series.map((item) => (
              <span key={item.id} className="inline g6">
                <span className={`legend-dot shade-${String(item.shade)}`} />
                {item.name} <span className="num mut">{moneyShort(item.cents, currency)}</span>
              </span>
            ))}
          </div>
        </>
      )}
      {untracked.map((group) => (
        <p key={group.name} className="hint">
          {group.name} has no allowance, so its {moneyShort(group.cents, currency)} in orders isn&apos;t counted here.
        </p>
      ))}
    </section>
  );
}
