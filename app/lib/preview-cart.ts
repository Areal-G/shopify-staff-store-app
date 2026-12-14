// The checkout preview's cart and how its problems are explained: what went wrong, where, and how to fix it.
// Pure functions, so the page and the tests read the same rules.

import type { Problem } from '../../extensions/staff-store-validation/src/engine';
import { joinNames, money, plural } from './format';

/** A preview cart can hold this many different products. */
export const MAX_PREVIEW_LINES = 12;
export const MAX_PREVIEW_QUANTITY = 999;

export interface PreviewItem {
  /** The product's number, the last part of its Shopify id ("8001"). */
  number: string;
  quantity: number;
}

export interface PreviewLine {
  title: string;
  priceCents: number;
  quantity: number;
}

/** What the page needs to explain one problem. */
export interface ProblemExplained {
  /** One sentence for the merchant: what is wrong. */
  summary: string;
  /** How to fix it, completing "Fix: …". */
  fix: string;
  /** A short note under each cart line the problem is about. */
  lineNote: string | null;
  /** The quantity that fixes it on its own (0 removes the line), when one line can be fixed in one step. */
  apply: { line: number; quantity: number } | null;
}

export const productNumber = (id: string): string => id.split('/').pop() ?? '';
export const productGid = (number: string): string => `gid://shopify/Product/${number}`;

/** Reads "8001x4,8005x1" from the address. Bad parts and repeated products are skipped. */
export function parseItems(value: string | null): PreviewItem[] {
  if (!value) return [];
  const seen = new Set<string>();
  const items: PreviewItem[] = [];
  for (const part of value.split(',')) {
    const match = /^(\d{1,20})x(\d{1,3})$/.exec(part.trim());
    if (!match?.[1] || !match[2]) continue;
    const quantity = Number(match[2]);
    if (seen.has(match[1]) || quantity < 1) continue;
    seen.add(match[1]);
    items.push({ number: match[1], quantity });
    if (items.length === MAX_PREVIEW_LINES) break;
  }
  return items;
}

export function formatItems(items: readonly PreviewItem[]): string {
  return items.map((item) => `${item.number}x${String(item.quantity)}`).join(',');
}

/** The cart with one product's quantity changed; 0 or less removes it. */
export function withQuantity(items: readonly PreviewItem[], number: string, quantity: number): PreviewItem[] {
  const capped = Math.min(quantity, MAX_PREVIEW_QUANTITY);
  if (capped <= 0) return items.filter((item) => item.number !== number);
  if (items.some((item) => item.number === number)) {
    return items.map((item) => (item.number === number ? { ...item, quantity: capped } : item));
  }
  return items.length >= MAX_PREVIEW_LINES ? [...items] : [...items, { number, quantity: capped }];
}

/** The quantity of each line once the line fixes are made: blocked products removed, quantities lowered. */
export function fixedQuantities(lines: readonly PreviewLine[], problems: readonly Problem[]): number[] {
  return lines.map((line, index) =>
    problems.reduce((quantity, problem) => {
      if (!problem.lines.includes(index)) return quantity;
      if (problem.kind === 'notAllowed' || problem.kind === 'signIn') return 0;
      if (problem.kind === 'quantity' && problem.limit !== null && problem.lines.length === 1) {
        return Math.min(quantity, problem.limit);
      }
      return quantity;
    }, line.quantity),
  );
}

export function subtotalOf(lines: readonly PreviewLine[], quantities: readonly number[]): number {
  return lines.reduce((sum, line, index) => sum + line.priceCents * (quantities[index] ?? 0), 0);
}

interface ExplainContext {
  lines: readonly PreviewLine[];
  /** The group checkout found for the shopper ("" when none). */
  groupName: string;
  /** The groups a rule lets in, by name ("Trade gold" or "Staff or Managers"); "" when unknown. */
  allowedGroups: string;
  /** The collection a per-order rule covers. */
  ruleName: string;
  /** The subtotal once the line fixes are made. */
  fixedSubtotalCents: number;
  /** The numbers (from 1) of the problems listed before this one whose fixes change lines. */
  lineFixNumbers: readonly number[];
  shopperName: string;
  currency: string;
}

function moneyFix(problem: Problem, context: ExplainContext, topUp: boolean): string {
  const limit = problem.limit ?? 0;
  const actual = problem.actual ?? 0;
  if (context.fixedSubtotalCents < actual && context.fixedSubtotalCents <= limit) {
    const total = money(context.fixedSubtotalCents, context.currency);
    return context.lineFixNumbers.length
      ? `fixing ${joinNames(context.lineFixNumbers.map(String))} brings it to ${total}`
      : `the fixes above bring it to ${total}`;
  }
  const over = money(Math.min(context.fixedSubtotalCents, actual) - limit, context.currency);
  return topUp ? `remove items worth ${over}, or top up ${context.shopperName}` : `remove items worth ${over}`;
}

export function explainProblem(problem: Problem, context: ExplainContext): ProblemExplained {
  const index = problem.lines[0];
  const title = (index === undefined ? undefined : context.lines[index]?.title) ?? 'A product';
  const single = problem.lines.length === 1 && index !== undefined ? index : null;
  const group = context.groupName || 'This group';
  const onlyFor = context.allowedGroups || 'staff';
  const currency = context.currency;
  switch (problem.kind) {
    case 'quantity':
      return {
        summary: `${title} ×${String(problem.actual ?? 0)} is over the ${group} limit of ${String(problem.limit ?? 0)} per product.`,
        fix: `lower the quantity to ${String(problem.limit ?? 0)}`,
        lineNote: `${group} can buy up to ${String(problem.limit ?? 0)}`,
        apply: single === null ? null : { line: single, quantity: problem.limit ?? 0 },
      };
    case 'notAllowed':
      return {
        summary: `${title} is only for ${onlyFor}.`,
        fix: 'remove it',
        lineNote: `Only ${onlyFor} can buy this`,
        apply: single === null ? null : { line: single, quantity: 0 },
      };
    case 'signIn':
      return {
        summary: `${title} is only for ${onlyFor}, and the shopper is not signed in.`,
        fix: 'sign in as someone who can buy it, or remove it',
        lineNote: `Only ${onlyFor} can buy this`,
        apply: single === null ? null : { line: single, quantity: 0 },
      };
    case 'collectionPerOrder':
      return {
        summary: `The cart has ${plural(problem.actual ?? 0, 'item')} from ${context.ruleName}; the limit is ${String(problem.limit ?? 0)} an order.`,
        fix: `keep it to ${plural(problem.limit ?? 0, 'item')} from ${context.ruleName}`,
        lineNote: `Up to ${String(problem.limit ?? 0)} from ${context.ruleName} an order`,
        apply: null,
      };
    case 'orderCap':
      return {
        summary: `The order is ${money(problem.actual ?? 0, currency)}. ${group} orders can be up to ${money(problem.limit ?? 0, currency)}.`,
        fix: moneyFix(problem, context, false),
        lineNote: null,
        apply: null,
      };
    case 'allowance':
      return {
        summary: `The order is ${money(problem.actual ?? 0, currency)}, and ${money(problem.limit ?? 0, currency)} of the allowance is left.`,
        fix: moneyFix(problem, context, true),
        lineNote: null,
        apply: null,
      };
    case 'allowanceUsed':
      return {
        summary: `${context.shopperName} has used the whole allowance for this period.`,
        fix: `top up ${context.shopperName}, or wait for the reset`,
        lineNote: null,
        apply: null,
      };
    case 'ordersPerPeriod':
      return {
        summary: `${context.shopperName} has placed the ${plural(problem.limit ?? 0, 'order')} ${group} allows this period.`,
        fix: 'wait for the next period',
        lineNote: null,
        apply: null,
      };
    case 'currency':
      return { summary: problem.message, fix: 'switch the store currency', lineNote: null, apply: null };
    case 'unavailable':
      return {
        summary: 'The checkout rules could not be read, so checkout stops every cart.',
        fix: 'sync the checkout rules in Settings',
        lineNote: null,
        apply: null,
      };
  }
}

/**
 * Problems in the order of the cart lines they are about, as the shopper reads the cart; problems about
 * the whole order (its total, the allowance) come last. Checkout itself lists them in its own order.
 */
export function inCartOrder(problems: readonly Problem[]): Problem[] {
  const firstLine = (problem: Problem) => (problem.lines.length ? Math.min(...problem.lines) : Number.MAX_SAFE_INTEGER);
  return [...problems].sort((a, b) => firstLine(a) - firstLine(b));
}
