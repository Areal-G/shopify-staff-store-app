import type { LoaderFunctionArgs } from 'react-router';
import { csvDownload, toCsv } from '../lib/export';
import { actorLabel } from '../lib/format';
import { auditFilters, readAuditQuery } from '../lib/audit-query';
import { AUDIT_EXPORT_LIMIT, auditEventsForExport } from '../services/audit.server';
import { requireAdmin } from '../services/context.server';

// The audit log as a CSV, with the same filters as the page.
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { shop } = await requireAdmin(request);
  const query = readAuditQuery(new URL(request.url).searchParams);
  const { events, truncated } = await auditEventsForExport(shop.domain, auditFilters(query));
  const rows: (string | Date)[][] = events.map((event) => [
    event.createdAt,
    actorLabel(event.actor),
    event.action,
    event.summary,
    event.subjectType,
    event.subjectId ?? '',
  ]);
  // A file cut short says so in its last row, rather than leaving older events out unnoticed.
  if (truncated) {
    rows.push([
      '',
      '',
      '',
      `Only the newest ${AUDIT_EXPORT_LIMIT.toLocaleString('en-US')} events are here. Pick fewer days to export older ones.`,
      '',
      '',
    ]);
  }
  const body = toCsv(['time_utc', 'who', 'action', 'what_happened', 'subject_type', 'subject_id'], rows);
  return csvDownload(body, 'audit-log.csv');
};
