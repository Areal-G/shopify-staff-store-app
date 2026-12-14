// Builds the checkout preview: a cart from the address, checked by the same engine checkout runs.

import type { Employee, Group, Shop } from '@prisma/client';
import { findProblems, groupFor, type CartSnapshot } from '../../extensions/staff-store-validation/src/engine';
import type { AllowanceSnapshot, FunctionConfig } from '../../shared/function-config';
import { minorToDecimal } from '../../shared/money';
import { formatLocalDate } from '../../shared/periods';
import prisma from '../db.server';
import { balanceTotal } from '../lib/allowance';
import { initials, money, moneyShort, personName } from '../lib/format';
import {
  explainProblem,
  fixedQuantities,
  parseItems,
  productGid,
  productNumber,
  subtotalOf,
  type PreviewItem,
  inCartOrder,
} from '../lib/preview-cart';
import { localDateAt } from '../lib/time-zones';
import type { AdminClient } from './admin-client.server';
import { searchProducts, type ProductSummary } from './admin-operations.server';
import { balanceFor } from './allowances.server';
import { currentMode, markPreviewTried } from './settings.server';
import { currentFunctionConfig } from './sync.server';

/** Who is shopping: an employee's id, a signed-in customer without a group, or a guest. */
export const RETAIL_SHOPPER = 'retail';
export const GUEST_SHOPPER = 'guest';

// The demo opens on a cart that breaks three rules, as on the design.
const DEMO_CART: [string, number][] = [
  ['Chef jacket', 4],
  ['Coffee beans 5 kg', 1],
  ['Wool scarf', 1],
];

type EmployeeWithGroup = Employee & { group: Group | null };

/** ?who= wins, then someone from ?group= (with a store account if possible), then the strictest group. */
function chooseShopper(employees: readonly EmployeeWithGroup[], who: string | null, groupId: string | null): string {
  if (who) return who;
  if (groupId) {
    const inGroup = employees.filter((employee) => employee.groupId === groupId);
    const chosen = inGroup.find((employee) => employee.customerId) ?? inGroup[0];
    if (chosen) return chosen.id;
  }
  const strictest = employees
    .filter((employee) => employee.customerId && employee.group?.maxQuantityPerProduct != null)
    .sort(
      (a, b) =>
        (a.group?.maxQuantityPerProduct ?? 0) - (b.group?.maxQuantityPerProduct ?? 0) ||
        (b.joinedGroupAt?.getTime() ?? 0) - (a.joinedGroupAt?.getTime() ?? 0),
    )[0];
  return strictest?.id ?? GUEST_SHOPPER;
}

async function loadProducts(admin: AdminClient, items: readonly PreviewItem[], find: string) {
  const [catalog, found] = await Promise.all([
    searchProducts(admin),
    find ? searchProducts(admin, find) : Promise.resolve<ProductSummary[]>([]),
  ]);
  const known = new Map([...catalog, ...found].map((product) => [product.id, product]));
  const missing = items.map((item) => productGid(item.number)).filter((id) => !known.has(id));
  if (missing.length) {
    for (const product of await searchProducts(admin, undefined, missing)) known.set(product.id, product);
  }
  return { catalog, found, known };
}

function customerFor(
  shop: Shop,
  who: string,
  employee: EmployeeWithGroup | null,
  balance: Awaited<ReturnType<typeof balanceFor>>,
): CartSnapshot['customer'] {
  if (who === RETAIL_SHOPPER) return { id: 'gid://shopify/Customer/preview', tags: [], allowance: null };
  // Someone without a store account cannot sign in, so checkout sees a guest.
  if (!employee?.customerId) return null;
  const allowance: AllowanceSnapshot | null =
    employee.group && balance
      ? {
          v: 1,
          groupTag: employee.group.customerTag,
          period: employee.group.period,
          periodKey: balance.periodKey,
          remainingCents: balance.summary.remainingCents,
          currency: shop.currency,
          orders: balance.orders,
        }
      : null;
  return { id: employee.customerId, tags: employee.tags, allowance };
}

function allowedGroupNames(config: FunctionConfig, ruleId: string | undefined): string {
  const names = new Map(config.groups.map((group) => [group.tag, group.name]));
  const rule = config.rules.find((candidate) => candidate.id === ruleId);
  return (rule?.allowedTags ?? []).map((tag) => names.get(tag) ?? tag).join(' or ');
}

export async function buildPreview(shop: Shop, admin: AdminClient, demo: boolean, params: URLSearchParams) {
  const find = params.get('find')?.trim().slice(0, 60) ?? '';
  // The picker lists the first 300 people; the chosen one is loaded on their own when further down.
  const employees = await prisma.employee.findMany({
    where: { shopDomain: shop.domain, status: 'ACTIVE' },
    include: { group: true },
    orderBy: [{ group: { priority: 'asc' } }, { firstName: 'asc' }, { lastName: 'asc' }],
    take: 300,
  });
  const who = chooseShopper(employees, params.get('who'), params.get('group'));
  let employee = employees.find((candidate) => candidate.id === who) ?? null;
  if (!employee && who !== GUEST_SHOPPER) {
    employee = await prisma.employee.findFirst({
      where: { id: who, shopDomain: shop.domain, status: 'ACTIVE' },
      include: { group: true },
    });
    if (employee) employees.unshift(employee);
  }

  let items = parseItems(params.get('items'));
  const { catalog, found, known } = await loadProducts(admin, items, find);
  if (!params.has('items') && demo) {
    items = DEMO_CART.flatMap(([title, quantity]) => {
      const product = catalog.find((candidate) => candidate.title === title);
      return product ? [{ number: productNumber(product.id), quantity }] : [];
    });
  }
  const cart = items.flatMap((item) => {
    const product = known.get(productGid(item.number));
    return product ? [{ ...product, quantity: item.quantity }] : [];
  });

  const balance = employee?.group ? await balanceFor(shop, employee) : null;
  const summary = balance?.summary ?? null;
  const customer = customerFor(shop, who, employee, balance);
  const { config } = await currentFunctionConfig(shop);
  const subtotalCents = subtotalOf(
    cart,
    cart.map((line) => line.quantity),
  );
  const started = performance.now();
  const problems = inCartOrder(
    findProblems(config, false, {
      localDate: formatLocalDate(localDateAt(new Date(), shop.timezone)),
      currency: shop.currency,
      subtotal: minorToDecimal(subtotalCents, shop.currency),
      customer,
      lines: cart.map((line) => ({
        quantity: line.quantity,
        product: { id: line.id, title: line.title, collectionIds: line.collections.map((item) => item.id) },
      })),
    }),
  );
  const checkedMs = performance.now() - started;
  if (cart.length) await markPreviewTried(shop);

  const group = customer ? groupFor(config, customer.tags) : null;
  const shopperName = employee ? (employee.firstName ?? personName(employee)) : 'the shopper';
  const fixedSubtotalCents = subtotalOf(cart, fixedQuantities(cart, problems));
  const lineFixes = problems.flatMap((problem, index) => (problem.lines.length ? [index + 1] : []));
  const explained = problems.map((problem, index) => ({
    problem,
    ...explainProblem(problem, {
      lineFixNumbers: lineFixes.filter((number) => number <= index),
      lines: cart,
      groupName: group?.name ?? '',
      allowedGroups: allowedGroupNames(config, problem.ruleId),
      ruleName: config.rules.find((rule) => rule.id === problem.ruleId)?.name ?? 'this collection',
      fixedSubtotalCents,
      shopperName,
      currency: shop.currency,
    }),
  }));
  const cap = group?.maxOrderValueCents ?? null;
  const left = summary?.remainingCents ?? null;

  return {
    mode: currentMode(shop),
    who,
    find,
    items,
    shopper: employee && {
      name: personName(employee),
      initials: initials(employee),
      firstName: shopperName,
      hasAccount: Boolean(employee.customerId),
      line: [
        employee.group?.name ?? 'Not in a group',
        summary && left !== null
          ? `${money(left, shop.currency)} left of ${money(balanceTotal(summary) ?? 0, shop.currency)}`
          : null,
        employee.group?.maxQuantityPerProduct ? `${String(employee.group.maxQuantityPerProduct)} per product` : null,
        employee.group?.maxOrderValueCents
          ? `${moneyShort(employee.group.maxOrderValueCents, shop.currency)} an order`
          : null,
      ]
        .filter(Boolean)
        .join(' · '),
    },
    people: employees.map((person) => ({
      id: person.id,
      name: personName(person),
      group: person.group?.name ?? 'Not in a group',
      hasAccount: Boolean(person.customerId),
    })),
    products: (find ? found : catalog).map((product) => ({
      number: productNumber(product.id),
      title: product.title,
      price: money(product.priceCents, shop.currency),
      collection: product.collections[0]?.title ?? '',
    })),
    cart: cart.map((line, index) => ({
      number: productNumber(line.id),
      title: line.title,
      collection: line.collections.map((collection) => collection.title).join(', ') || 'No collection',
      quantity: line.quantity,
      total: money(line.priceCents * line.quantity, shop.currency),
      notes: explained.flatMap((item) => (item.problem.lines.includes(index) && item.lineNote ? [item.lineNote] : [])),
    })),
    subtotal: money(subtotalCents, shop.currency),
    cap:
      group && cap !== null
        ? {
            label: `${group.name} order cap`,
            over: subtotalCents > cap,
            text:
              subtotalCents > cap
                ? `${money(subtotalCents - cap, shop.currency)} over ${money(cap, shop.currency)}`
                : `${money(cap - subtotalCents, shop.currency)} under ${money(cap, shop.currency)}`,
          }
        : null,
    // Store credit groups pay above the allowance by card, so "left after" means nothing there.
    leftAfter:
      group && left !== null && !employee?.group?.issueStoreCredit
        ? {
            over: left < subtotalCents,
            text:
              left < subtotalCents
                ? `${money(subtotalCents - left, shop.currency)} over`
                : money(left - subtotalCents, shop.currency),
          }
        : null,
    problems: explained.map((item, index) => ({
      key: `${item.problem.kind}-${String(index)}`,
      message: item.problem.message,
      summary: item.summary,
      fix: item.fix,
      apply: item.apply && {
        number: productNumber(cart[item.apply.line]?.id ?? ''),
        quantity: item.apply.quantity,
      },
    })),
    checked: checkedMs < 1 ? 'under 1 ms' : `${String(Math.round(checkedMs))} ms`,
  };
}

export type PreviewView = Awaited<ReturnType<typeof buildPreview>>;
