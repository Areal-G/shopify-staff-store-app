// How each kind of audit event looks: its icon and colour, shared by the audit log and the overview feed.

import type { IconName, TileTone } from '../components/ui';

export type EventKind = 'credit' | 'balance' | 'people' | 'import' | 'stopped' | 'order' | 'email' | 'setup';

export function eventKind(action: string): EventKind {
  if (action.startsWith('group.store_credit') || action.startsWith('store_credit.')) return 'credit';
  if (action === 'employee.topped_up' || action === 'employee.adjusted' || action === 'employee.entry_undone')
    return 'balance';
  if (action.startsWith('employees.import')) return 'import';
  if (action.startsWith('employee')) return 'people';
  if (action === 'checkout.stopped') return 'stopped';
  if (action.startsWith('order.') || action.startsWith('checkout.')) return 'order';
  if (action.startsWith('email.')) return 'email';
  return 'setup';
}

export function eventLook(kind: EventKind): { icon: IconName; tone: TileTone } {
  switch (kind) {
    case 'credit':
      return { icon: 'gift', tone: 'credit' };
    case 'balance':
      return { icon: 'plus', tone: 'teal' };
    case 'people':
      return { icon: 'tag', tone: 'indigo' };
    case 'import':
      return { icon: 'upload', tone: 'neutral' };
    case 'stopped':
      return { icon: 'x', tone: 'bad' };
    case 'order':
      return { icon: 'orders', tone: 'warn' };
    case 'email':
      return { icon: 'mail', tone: 'neutral' };
    case 'setup':
      return { icon: 'gear', tone: 'neutral' };
  }
}
