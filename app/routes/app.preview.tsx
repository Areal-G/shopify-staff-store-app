import { Fragment } from 'react';
import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import { data, Form, useActionData, useLoaderData, useNavigation } from 'react-router';
import { evaluateCart, type CartLineSnapshot } from '../../extensions/staff-store-validation/src/engine';
import type { AllowanceSnapshot } from '../../shared/function-config';
import { decimalToMinor, minorToDecimal } from '../../shared/money';
import { formatLocalDate } from '../../shared/periods';
import prisma from '../db.server';
import { money, personName } from '../lib/format';
import { localDateAt } from '../lib/time-zones';
import { listCollections } from '../services/admin-operations.server';
import { balanceFor } from '../services/allowances.server';
import { requireAdmin } from '../services/context.server';
import { currentFunctionConfig } from '../services/sync.server';

const LINES = 3;

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { shop, admin } = await requireAdmin(request);
  const [collections, employees] = await Promise.all([
    listCollections(admin),
    prisma.employee.findMany({
      where: { shopDomain: shop.domain, status: 'ACTIVE' },
      include: { group: true },
      orderBy: [{ group: { priority: 'asc' } }, { lastName: 'asc' }],
      take: 200,
    }),
  ]);
  return {
    currency: shop.currency,
    enabled: shop.validationEnabled,
    collections: collections.map((item) => ({ id: item.id, title: item.title })),
    // Start with someone from the strictest group, so the first preview shows the limits at work.
    defaultCustomer:
      [...employees]
        .filter((employee) => employee.group?.maxQuantityPerProduct != null)
        .sort((a, b) => (a.group?.maxQuantityPerProduct ?? 0) - (b.group?.maxQuantityPerProduct ?? 0))[0]?.id ?? '',
    employees: employees.map((employee) => ({
      id: employee.id,
      label: `${personName(employee)} (${employee.group?.name ?? 'no group'})`,
    })),
  };
};

interface PreviewResult {
  subtotal: string;
  customer: string;
  messages: string[];
  formErrors: string[];
}

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop } = await requireAdmin(request);
  const form = await request.formData();
  const field = (name: string) => {
    const value = form.get(name);
    return typeof value === 'string' ? value.trim() : '';
  };
  const formErrors: string[] = [];

  const lines: CartLineSnapshot[] = [];
  let subtotalCents = 0;
  for (let index = 0; index < LINES; index++) {
    const title = field(`title${String(index)}`);
    if (!title) continue;
    const quantity = Number(field(`quantity${String(index)}`));
    const price = decimalToMinor(field(`price${String(index)}`) || '0', shop.currency);
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 999 || price === null || price < 0) {
      formErrors.push(`Line ${String(index + 1)}: enter a quantity from 1 to 999 and a price like 45.00`);
      continue;
    }
    const collection = field(`collection${String(index)}`);
    subtotalCents += quantity * price;
    lines.push({
      quantity,
      product: {
        id: `gid://shopify/Product/preview-${title.toLowerCase()}`,
        title,
        collectionIds: collection ? [collection] : [],
      },
    });
  }

  const who = field('customer');
  let customer: { id: string; tags: string[]; allowance: AllowanceSnapshot | null } | null = null;
  let customerLabel = 'A shopper who is not signed in';
  if (who === 'retail') {
    customer = { id: 'gid://shopify/Customer/preview', tags: [], allowance: null };
    customerLabel = 'A signed-in customer without a group tag';
  } else if (who) {
    const employee = await prisma.employee.findFirst({
      where: { id: who, shopDomain: shop.domain },
      include: { group: true },
    });
    if (employee) {
      const balance = await balanceFor(shop, employee);
      customerLabel = personName(employee);
      customer = {
        id: employee.customerId ?? 'gid://shopify/Customer/preview',
        tags: employee.tags,
        allowance:
          employee.group && balance && balance.summary.remainingCents !== null
            ? {
                v: 1,
                groupTag: employee.group.customerTag,
                period: employee.group.period,
                periodKey: balance.periodKey,
                remainingCents: balance.summary.remainingCents,
                currency: shop.currency,
              }
            : null,
      };
    }
  }

  const { config } = await currentFunctionConfig(shop);
  const errors = evaluateCart(config, false, {
    localDate: formatLocalDate(localDateAt(new Date(), shop.timezone)),
    currency: shop.currency,
    subtotal: minorToDecimal(subtotalCents, shop.currency),
    customer,
    lines,
  });
  return data<PreviewResult>({
    subtotal: money(subtotalCents, shop.currency),
    customer: customerLabel,
    messages: errors.map((error) => error.message),
    formErrors,
  });
};

const DEFAULT_LINES = [
  { title: 'Chef jacket', collection: 'Staff Uniforms', quantity: '4', price: '45.00' },
  { title: 'Coffee beans 5 kg', collection: 'Wholesale Packs', quantity: '1', price: '120.00' },
  { title: 'Wool scarf', collection: 'Winter Collection', quantity: '1', price: '30.00' },
];

export default function CheckoutPreview() {
  const { collections, employees, currency, enabled, defaultCustomer } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const busy = useNavigation().state !== 'idle';
  const collectionId = (title: string) => collections.find((item) => item.title === title)?.id ?? '';

  return (
    <s-page heading="Checkout preview">
      <s-paragraph>
        Try a cart against the current rules without placing an order. The preview runs the same code as the checkout
        Function{enabled ? '' : ' (checkout rules are off, so shoppers are not blocked yet)'}.
      </s-paragraph>
      <Form method="post">
        <s-section heading="Shopper">
          <s-select label="Who is checking out" name="customer" value={defaultCustomer}>
            <s-option value="">A shopper who is not signed in</s-option>
            <s-option value="retail">A signed-in customer without a group tag</s-option>
            {employees.map((employee) => (
              <s-option key={employee.id} value={employee.id}>
                {employee.label}
              </s-option>
            ))}
          </s-select>
        </s-section>
        <s-section heading="Cart">
          <s-stack gap="base">
            {DEFAULT_LINES.map((line, index) => (
              <Fragment key={line.title}>
                {index > 0 && <s-divider />}
                <s-query-container>
                  <s-grid gridTemplateColumns="@container (inline-size <= 560px) 1fr, 2fr 2fr 1fr 1fr" gap="base">
                    <s-text-field label="Product" name={`title${String(index)}`} value={line.title} />
                    <s-select
                      label="In collection"
                      name={`collection${String(index)}`}
                      value={collectionId(line.collection)}
                    >
                      <s-option value="">None</s-option>
                      {collections.map((collection) => (
                        <s-option key={collection.id} value={collection.id}>
                          {collection.title}
                        </s-option>
                      ))}
                    </s-select>
                    <s-number-field label="Quantity" name={`quantity${String(index)}`} value={line.quantity} min={1} />
                    <s-text-field label={`Price (${currency})`} name={`price${String(index)}`} value={line.price} />
                  </s-grid>
                </s-query-container>
              </Fragment>
            ))}
            <s-stack direction="inline" justifyContent="end">
              <s-button type="submit" variant="primary" loading={busy || undefined}>
                Check this cart
              </s-button>
            </s-stack>
          </s-stack>
        </s-section>
      </Form>

      {result && (
        <s-section heading="Result">
          <s-stack gap="base">
            {result.formErrors.map((message) => (
              <s-banner key={message} tone="warning">
                <s-paragraph>{message}</s-paragraph>
              </s-banner>
            ))}
            <s-text color="subdued">
              {result.customer}, cart subtotal {result.subtotal}
            </s-text>
            {result.messages.length === 0 ? (
              <s-banner tone="success" heading="Checkout goes through">
                <s-paragraph>No rule blocks this cart.</s-paragraph>
              </s-banner>
            ) : (
              <s-banner tone="critical" heading="Checkout is blocked. The shopper sees:">
                <s-unordered-list>
                  {result.messages.map((message) => (
                    <s-list-item key={message}>{message}</s-list-item>
                  ))}
                </s-unordered-list>
              </s-banner>
            )}
          </s-stack>
        </s-section>
      )}
    </s-page>
  );
}
