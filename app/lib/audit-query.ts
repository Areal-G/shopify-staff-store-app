// The audit log's filters as they appear in the address, shared by the page and its CSV export.

import { oneOf } from './params';

/** The filter tabs; each maps to a set of event actions in the audit service. */
export const AUDIT_CATEGORIES = ['balances', 'setup', 'imports', 'store'] as const;
export type AuditCategory = (typeof AUDIT_CATEGORIES)[number];

export interface AuditFilters {
  subjectType?: string | null;
  subjectId?: string | null;
  category?: AuditCategory | null;
  actor?: string | null;
  /** Only events from the last N days. */
  sinceDays?: number | null;
  before?: string | null;
}

export const AUDIT_RANGES = ['7', '30', '90', '365', 'all'] as const;
export type AuditRange = (typeof AUDIT_RANGES)[number];
export const DEFAULT_AUDIT_RANGE: AuditRange = '30';

export interface AuditQuery {
  tab: AuditCategory | 'all';
  who: string;
  range: AuditRange;
}

/** The filters in the address, checked: anything unknown falls back to showing everything. */
export function readAuditQuery(params: URLSearchParams): AuditQuery {
  return {
    tab: oneOf(params.get('tab'), AUDIT_CATEGORIES) ?? 'all',
    who: params.get('who')?.slice(0, 200) ?? '',
    range: oneOf(params.get('range'), AUDIT_RANGES) ?? DEFAULT_AUDIT_RANGE,
  };
}

export function auditFilters(query: AuditQuery): AuditFilters {
  return {
    category: query.tab === 'all' ? null : query.tab,
    actor: query.who || null,
    sinceDays: query.range === 'all' ? null : Number(query.range),
  };
}
