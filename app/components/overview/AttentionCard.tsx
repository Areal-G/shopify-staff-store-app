import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { plural } from '../../lib/format';
import type { OverviewData } from '../../services/overview-page.server';
import { Icon, type IconName } from '../ui';

interface AttentionRow {
  icon: IconName;
  /** A colour class from app.css (c-bad, c-warn, ...). */
  tone: string;
  text: ReactNode;
  to: string;
  link: string;
}

function attentionRows({ attention, mode }: Pick<OverviewData, 'attention' | 'mode'>): AttentionRow[] {
  const rows: AttentionRow[] = [];
  if (attention.rulesNotSynced) {
    rows.push({
      icon: 'sync',
      tone: 'c-bad',
      text: 'The latest rules did not reach your store, so checkout still uses the previous ones',
      to: '/app/settings#checkout',
      link: 'Sync now',
    });
  }
  if (attention.snapshotsFailed) {
    rows.push({
      icon: 'wallet',
      tone: 'c-bad',
      text: 'Some balances did not reach your store, so checkout may use an older balance',
      to: '/app/settings#checkout',
      link: 'Sync now',
    });
  }
  if (attention.lowBalance > 0) {
    rows.push({
      icon: 'wallet',
      tone: 'c-warn',
      text: (
        <>
          <strong className="num">{plural(attention.lowBalance, 'employee')}</strong>{' '}
          {attention.lowBalance === 1 ? 'has' : 'have'} less than 10% of their allowance left
        </>
      ),
      to: '/app/employees?tab=low',
      link: 'See them',
    });
  }
  if (attention.noAccount > 0) {
    rows.push({
      icon: 'people',
      tone: 'c-muted',
      text: (
        <>
          <strong className="num">{plural(attention.noAccount, 'imported employee')}</strong>{' '}
          {attention.noAccount === 1 ? 'has' : 'have'} no store account yet, so checkout can&apos;t see their group
        </>
      ),
      to: '/app/employees?tab=noaccount',
      link: 'See them',
    });
  }
  if (attention.unconfirmedCredit > 0) {
    const one = attention.unconfirmedCredit === 1;
    rows.push({
      icon: 'gift',
      tone: 'c-credit',
      text: (
        <>
          <strong className="num">
            {plural(attention.unconfirmedCredit, 'store credit entry', 'store credit entries')}
          </strong>{' '}
          {one ? 'was' : 'were'} sent but your store hasn&apos;t confirmed {one ? 'it' : 'them'}
        </>
      ),
      to: attention.unconfirmedEmployeeId ? `/app/employees/${attention.unconfirmedEmployeeId}` : '/app/employees',
      link: 'Review',
    });
  }
  if (mode === 'OFF') {
    rows.push({
      icon: 'shield',
      tone: 'c-muted',
      text: 'Checkout rules are off: limits and access rules are saved but not checked',
      to: '/app/settings#checkout',
      link: 'Turn on',
    });
  }
  return rows;
}

export function AttentionCard({ attention, mode }: Pick<OverviewData, 'attention' | 'mode'>) {
  const rows = attentionRows({ attention, mode });
  if (rows.length === 0) return null;
  return (
    <section className="card clip" aria-labelledby="attention-heading">
      <div className="inline g10 attention-head">
        <Icon name="alert" size={16} className="c-warn" />
        <h2 className="h2" id="attention-heading">
          Needs your attention
        </h2>
        <span className="sm mut">{plural(rows.length, 'thing')}</span>
      </div>
      {rows.map((row) => (
        <div key={row.to + row.link + row.icon} className="row attention-row">
          <Icon name={row.icon} size={16} className={row.tone} />
          <span className="grow">{row.text}</span>
          <Link to={row.to}>{row.link}</Link>
        </div>
      ))}
    </section>
  );
}
