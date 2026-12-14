import { Form, Link } from 'react-router';
import type { AuditLogView } from '../../services/audit-log.server';
import { Chip, Icon, Tile, WithAmounts } from '../ui';

type Day = AuditLogView['days'][number];

/** One day of the audit log: a heading, then each event with who did it and when. */
export function AuditDay({ day, busy }: { day: Day; busy: boolean }) {
  return (
    <>
      <h3 className="day-heading">{day.heading}</h3>
      {day.events.map((event) => (
        <div key={event.id} className="row top">
          <Tile icon={event.icon} tone={event.tone} size={30} />
          <div className="grow" style={{ minWidth: 0 }}>
            <div>
              <WithAmounts text={event.summary} />
            </div>
            <div className="sm mut">{event.who}</div>
          </div>
          {event.chip ? <Chip tone={event.chip.tone}>{event.chip.text}</Chip> : null}
          {event.link ? (
            <Link to={event.link.to} className="sm">
              {event.link.label}
            </Link>
          ) : null}
          {event.undoEntryId ? (
            <Form method="post" preventScrollReset>
              <input type="hidden" name="entryId" value={event.undoEntryId} />
              <button type="submit" name="intent" value="undo" className="btn g xs" disabled={busy}>
                <Icon name="undo" size={13} />
                Undo
              </button>
            </Form>
          ) : null}
          <span className="sm mut num nowrap">{event.time}</span>
        </div>
      ))}
    </>
  );
}
