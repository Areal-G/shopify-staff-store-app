import type { ReactNode } from 'react';
import { joinNames, moneyShort, plural } from '../../lib/format';
import type { OverviewData } from '../../services/overview-page.server';
import { Bar, Tile, type IconName, type TileTone } from '../ui';

function Stat({
  icon,
  tone,
  label,
  short,
  value,
  foot,
  bar,
}: {
  icon: IconName;
  tone: TileTone;
  label: string;
  /** The label on a phone, where the card is half the width. */
  short: string;
  value: string;
  foot: string;
  bar?: ReactNode;
}) {
  return (
    <div className="card pad16 stack g10">
      <div className="inline g8 mut">
        <Tile icon={icon} tone={tone} size={28} />
        <span className="medium hide-phone">{label}</span>
        <span className="medium only-phone">{short}</span>
      </div>
      <div className="figure num">{value}</div>
      {bar ? <div className="stat-bar">{bar}</div> : null}
      <div className="sm mut stat-foot">{foot}</div>
    </div>
  );
}

function creditFoot({ stats, period }: Pick<OverviewData, 'stats' | 'period'>): string {
  if (stats.creditPeople > 0) {
    const where = stats.creditGroup ? ` in ${stats.creditGroup}` : '';
    const expires = period.resetDay ? ` · expires ${period.end}` : '';
    return `to ${plural(stats.creditPeople, 'person', 'people')}${where}${expires}`;
  }
  return stats.creditGroupsExist ? 'None issued yet this period' : 'No group pays with store credit';
}

/** Groups on another period are left out of this period's sums, and the card says so. */
function notCounting(names: readonly string[]): string {
  return names.length ? ` · not counting ${joinNames(names)}` : '';
}

export function StatCards({ stats, period, currency }: Pick<OverviewData, 'stats' | 'period' | 'currency'>) {
  const leftCents = Math.max(0, stats.totalCents - stats.spentCents);
  const usedPercent = stats.totalCents > 0 ? Math.round((stats.spentCents / stats.totalCents) * 100) : 0;
  const leftPercent = stats.totalCents > 0 ? 100 - usedPercent : 0;
  return (
    <div className="grid-auto stats">
      <Stat
        icon="people"
        tone="teal"
        label="Active employees"
        short="Employees"
        value={stats.people.toLocaleString('en-US')}
        foot={`in ${plural(stats.groups, 'group')} · ${stats.withAllowance.toLocaleString('en-US')} with an allowance`}
      />
      <Stat
        icon="wallet"
        tone="indigo"
        label={`Spent ${period.this}`}
        short="Spent"
        value={moneyShort(stats.spentCents, currency)}
        foot={`of ${moneyShort(stats.totalCents, currency)} in allowances${notCounting(stats.otherPeriodGroups)}`}
        bar={<Bar percent={usedPercent} tone="info" label={`${String(usedPercent)}% of allowances used`} />}
      />
      <Stat
        icon="check"
        tone="ok"
        label="Left to spend"
        short="Left"
        value={moneyShort(leftCents, currency)}
        foot={
          period.never
            ? `${String(leftPercent)}% of all allowances`
            : `${String(leftPercent)}% of ${period.this}'s allowances`
        }
      />
      <Stat
        icon="gift"
        tone="credit"
        label="Store credit issued"
        short="Store credit"
        value={moneyShort(stats.creditCents, currency)}
        foot={creditFoot({ stats, period })}
      />
    </div>
  );
}
