import type { LoaderFunctionArgs } from 'react-router';
import { csvDownload, toCsv } from '../lib/export';
import { actorLabel } from '../lib/format';
import { auditFilters, readAuditQuery } from '../lib/audit-query';
import { auditEventsForExport } from '../services/audit.server';
import { requireAdmin } from '../services/context.server';

// The audit log as a CSV, with the same filters as the page.
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { shop } = await requireAdmin(request);
  const query = readAuditQuery(new URL(request.url).searchParams);
  const events = await auditEventsForExport(shop.domain, auditFilters(query));
  const body = toCsv(
    ['time_utc', 'who', 'action', 'what_happened', 'subject_type', 'subject_id'],
    events.map((event) => [
      event.createdAt,
      actorLabel(event.actor),
      event.action,
      event.summary,
      event.subjectType,
      event.subjectId ?? '',
    ]),
  );
  return csvDownload(body, 'audit-log.csv');
};
