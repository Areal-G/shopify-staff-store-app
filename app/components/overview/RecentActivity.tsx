import { Link } from 'react-router';
import type { OverviewData } from '../../services/overview-page.server';
import { WithAmounts } from '../ui';

export function RecentActivity({ recent }: Pick<OverviewData, 'recent'>) {
  return (
    <section className="card pad16 stack g12">
      <div className="spread">
        <h2 className="h2">Recent activity</h2>
        <Link to="/app/audit">Open the audit log</Link>
      </div>
      {recent.length === 0 ? (
        <p className="mut">Nothing yet. Changes and orders show up here.</p>
      ) : (
        <ol className="grid-2 bare-list">
          {recent.map((event) => (
            <li key={event.id} className="inline g10 top nowrap-row">
              <span className={`feed-dot ${event.kind}`} />
              <div>
                <WithAmounts text={event.summary} />
                <div className="sm mut">
                  {event.who} · {event.when}
                </div>
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
