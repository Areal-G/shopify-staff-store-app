// Formatting for the admin pages. Dates show in the shop's time zone, since that is where periods start.

import { formatMinorPlain } from '../../shared/money';
import { periodLabel, type Period } from '../../shared/periods';

export const money = formatMinorPlain;

export function dateTime(value: Date | string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone,
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value));
}

export function date(value: Date | string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone, dateStyle: 'medium' }).format(new Date(value));
}

export function period(key: string, value: Period): string {
  return periodLabel(key, value);
}

export const PERIOD_LABEL: Record<Period, string> = {
  MONTH: 'Month',
  QUARTER: 'Quarter',
  YEAR: 'Year',
  NEVER: 'Never',
};

export function allowanceLabel(allowanceCents: number | null, value: Period, currency: string): string {
  if (allowanceCents === null) return 'No allowance';
  return value === 'NEVER'
    ? `${money(allowanceCents, currency)} in total`
    : `${money(allowanceCents, currency)} / ${value.toLowerCase()}`;
}

export function personName(person: {
  firstName: string | null;
  lastName: string | null;
  email: string | null;
}): string {
  const name = [person.firstName, person.lastName].filter(Boolean).join(' ');
  return name || person.email || 'Removed customer';
}

/** The person signed in to the demo store. */
export const DEMO_ADMIN_NAME = 'Mia Ortiz';

/** "admin:user-42" -> "Staff user 42", "webhook:orders/create" -> "Your store". */
export function actorLabel(actor: string): string {
  if (actor === 'admin:demo') return DEMO_ADMIN_NAME;
  if (actor.startsWith('admin:user-')) return `Staff user ${actor.slice('admin:user-'.length)}`;
  if (actor.startsWith('admin:')) return 'Staff';
  if (actor.startsWith('webhook:')) return 'From your store';
  if (actor === 'checkout') return 'Checkout';
  if (actor === 'system:email') return 'Emails';
  if (actor === 'system:demo-seed') return 'Demo data';
  return actor;
}

/** "Staff", "Staff and Managers", "Staff, Managers and Trade". */
export function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1] ?? ''}`;
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`;
}

/** Whole dollars when there are no cents ("$1,000"), otherwise "$96.50". For big figures and chips. */
export function moneyShort(cents: number, currency: string): string {
  const full = money(cents, currency);
  return cents % 100 === 0 ? full.replace(/\.00(?=\D*$)/, '') : full;
}

/** "Jane Doe" -> "JD", for avatars. */
export function initials(person: { firstName: string | null; lastName: string | null; email: string | null }): string {
  const letters = [person.firstName, person.lastName]
    .filter((part): part is string => Boolean(part))
    .map((part) => part.charAt(0).toUpperCase())
    .join('');
  return letters || (person.email ?? '?').charAt(0).toUpperCase();
}

/** "2 h ago", "3 d ago", "just now". */
export function timeAgo(value: Date | string, now = new Date()): string {
  const seconds = Math.max(0, Math.round((now.getTime() - new Date(value).getTime()) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${String(minutes)} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${String(hours)} h ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? 'yesterday' : `${String(days)} d ago`;
}

export function time(value: Date | string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit' }).format(new Date(value));
}

/** "Dec 14" */
export function shortDate(value: Date | string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone, month: 'short', day: 'numeric' }).format(new Date(value));
}

/** "Dec 14, 10:02" */
export function shortDateTime(value: Date | string, timeZone: string): string {
  return `${shortDate(value, timeZone)}, ${time(value, timeZone)}`;
}

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** A local date ("2026-12-31") as "Dec 31", or "Dec 31, 2026" with the year. */
export function localDay(value: string, withYear = false): string {
  const [year, month, day] = value.split('-').map(Number) as [number, number, number];
  const text = `${MONTH_NAMES[month - 1] ?? ''} ${String(day)}`;
  return withYear ? `${text}, ${String(year)}` : text;
}

/** "Today · Dec 14", "Yesterday · Dec 13" or "Dec 12", for a list grouped by day in the shop's time zone. */
export function dayHeading(value: Date | string, timeZone: string, now = new Date()): string {
  const day = (at: Date) => new Intl.DateTimeFormat('en-CA', { timeZone }).format(at);
  const at = new Date(value);
  if (day(at) === day(now)) return `Today · ${shortDate(at, timeZone)}`;
  if (day(at) === day(new Date(now.getTime() - 86_400_000))) return `Yesterday · ${shortDate(at, timeZone)}`;
  return shortDate(at, timeZone);
}

/** "Today, 9:12", "Yesterday, 16:40" or "Dec 9, 10:02", in the shop's time zone. */
export function dayAndTime(value: Date | string, timeZone: string, now = new Date()): string {
  const day = (at: Date) => new Intl.DateTimeFormat('en-CA', { timeZone }).format(at);
  const at = new Date(value);
  if (day(at) === day(now)) return `Today, ${time(at, timeZone)}`;
  if (day(at) === day(new Date(now.getTime() - 86_400_000))) return `Yesterday, ${time(at, timeZone)}`;
  return shortDateTime(at, timeZone);
}

export const ENFORCEMENT_LABEL = {
  BLOCK: 'Checkout rules on',
  WARN: 'Warn only',
  OFF: 'Checkout rules off',
} as const;
