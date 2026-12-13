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

export const PERIOD_LABEL: Record<Period, string> = { MONTH: 'Month', QUARTER: 'Quarter', YEAR: 'Year' };

export function allowanceLabel(allowanceCents: number | null, value: Period, currency: string): string {
  return allowanceCents === null ? 'No allowance' : `${money(allowanceCents, currency)} / ${value.toLowerCase()}`;
}

export function personName(person: {
  firstName: string | null;
  lastName: string | null;
  email: string | null;
}): string {
  const name = [person.firstName, person.lastName].filter(Boolean).join(' ');
  return name || person.email || 'Removed customer';
}

/** "admin:user-42" -> "Staff user 42", "webhook:orders/create" -> "Shopify (orders/create)". */
export function actorLabel(actor: string): string {
  if (actor === 'admin:demo') return 'Demo admin';
  if (actor.startsWith('admin:user-')) return `Staff user ${actor.slice('admin:user-'.length)}`;
  if (actor.startsWith('admin:')) return 'Staff';
  if (actor.startsWith('webhook:')) return `Shopify (${actor.slice('webhook:'.length)})`;
  if (actor === 'system:demo-seed') return 'Demo data';
  return actor;
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`;
}
