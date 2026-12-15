import { randomUUID } from 'node:crypto';
import { useEffect, useState } from 'react';
import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import { data, Form, Link, useActionData, useLoaderData, useNavigation } from 'react-router';
import { decimalToMinor } from '../../shared/money';
import { periodLabel } from '../../shared/periods';
import { Chip, Field, Icon, PageHeader, Segmented, Tile, type IconName, type TileTone } from '../components/ui';
import { balanceTotal } from '../lib/allowance';
import { actorLabel, date, money, moneyShort, personName, plural, shortDate, shortDateTime } from '../lib/format';
import { parseEntryForm, type FieldErrors } from '../lib/forms';
import { localDateAt } from '../lib/time-zones';
import { showToast } from '../lib/toast';
import {
  addManualEntry,
  canUndo,
  needsSettling,
  resolveUnknownStoreCredit,
  undoManualEntry,
} from '../services/allowances.server';
import { isCancellation } from '../lib/ledger-keys';
import { requireAdmin } from '../services/context.server';
import { getEmployee, removeAccess } from '../services/employees.server';

const PERIOD_NAME = { MONTH: 'Month', QUARTER: 'Quarter', YEAR: 'Year', NEVER: 'Allowance' } as const;

export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const { shop, demo } = await requireAdmin(request);
  const found = await getEmployee(shop, params.id ?? '');
  if (!found) throw new Response('Employee not found', { status: 404 });
  const { employee, ledger, balance } = found;
  const group = employee.group;
  const summary = balance?.summary ?? null;
  const currentKey = balance?.periodKey ?? null;
  const undone = new Set(ledger.filter((entry) => entry.reversesId).map((entry) => entry.reversesId as string));
  const now = new Date();
  // What refunds and cancellations gave back per order; nothing when the store does not count them.
  const givenBack = new Map<string, number>();
  if (shop.countRefunds) {
    for (const entry of ledger) {
      if (entry.kind === 'REFUND' && entry.orderId) {
        givenBack.set(entry.orderId, (givenBack.get(entry.orderId) ?? 0) + entry.amountCents);
      }
    }
  }

  // This period's orders, net of what came back, oldest first, for the split bar.
  const orders = ledger
    .filter((entry) => entry.kind === 'SPEND' && entry.periodKey === currentKey)
    .map((entry) => ({
      id: entry.id,
      name: entry.orderName ?? '',
      cents: -entry.amountCents - (entry.orderId ? (givenBack.get(entry.orderId) ?? 0) : 0),
      at: entry.createdAt.getTime(),
    }))
    .filter((order) => order.cents > 0)
    .sort((a, b) => a.at - b.at)
    .map(({ id, name, cents }) => ({ id, name, cents }));

  const history = ledger.map((entry) => {
    const who = actorLabel(entry.actor);
    let icon: IconName = 'orders';
    let tile: TileTone = 'neutral';
    let title: string;
    let sub: string;
    let tone: 'plus' | 'minus' | 'plain' = entry.amountCents >= 0 ? 'plus' : 'minus';
    let kind: 'order' | 'topup' | 'other' = 'other';
    switch (entry.kind) {
      case 'SPEND':
        kind = 'order';
        title = entry.orderName ? `Order ${entry.orderName}` : 'Order';
        sub = `Paid ${shortDate(entry.createdAt, shop.timezone)}${entry.itemCount ? ` · ${plural(entry.itemCount, 'item')}` : ''}`;
        break;
      case 'REFUND':
        kind = 'order';
        icon = 'undo';
        title = `${entry.orderName ? `Order ${entry.orderName}` : 'Order'} ${isCancellation(entry) ? 'cancelled' : 'partly refunded'}`;
        sub = `${shortDate(entry.createdAt, shop.timezone)} · ${shop.countRefunds ? 'money back to the allowance' : 'not given back (refunds are not counted)'}`;
        if (!shop.countRefunds) tone = 'plain';
        break;
      case 'TOP_UP':
        kind = 'topup';
        icon = 'plus';
        tile = 'teal';
        title = entry.note ? `Top-up: ${entry.note}` : 'Top-up';
        sub = `${who} · ${shortDateTime(entry.createdAt, shop.timezone)}`;
        break;
      case 'ADJUSTMENT':
        kind = 'topup';
        icon = entry.amountCents >= 0 ? 'plus' : 'minus';
        tile = entry.amountCents >= 0 ? 'teal' : 'bad';
        title = entry.note ?? (entry.amountCents >= 0 ? 'Added' : 'Taken back');
        if (!entry.note && entry.amountCents < 0) title = 'Taken back';
        sub = `${who} · ${shortDateTime(entry.createdAt, shop.timezone)}`;
        break;
      case 'CREDIT_ISSUED':
        icon = 'gift';
        tile = 'credit';
        title = 'Store credit issued';
        sub = `${who} · ${shortDateTime(entry.createdAt, shop.timezone)} · expires at the reset`;
        tone = 'plain';
        break;
    }
    return {
      id: entry.id,
      kind,
      icon,
      tile,
      title,
      sub,
      tone,
      amount: `${entry.amountCents > 0 && tone !== 'plain' ? '+' : entry.amountCents < 0 ? '−' : ''}${money(Math.abs(entry.amountCents), entry.currency)}`,
      undo: canUndo(entry, undone, currentKey, entry.id),
      undone: undone.has(entry.id),
      storeCredit: entry.storeCreditStatus,
      settle: needsSettling(entry, now),
    };
  });

  return {
    currency: shop.currency,
    demo,
    lowBalanceEmail: shop.lowBalanceEmail,
    // A fresh key per page load: submitting the same form twice records one entry.
    idempotencyKey: randomUUID(),
    employee: {
      id: employee.id,
      name: personName(employee),
      firstName: employee.firstName ?? personName(employee),
      email: employee.email,
      customerNumber: employee.customerId?.split('/').pop() ?? null,
      tags: employee.tags,
      status: employee.status,
      since: date(employee.joinedGroupAt ?? employee.createdAt, shop.timezone),
    },
    group: group && {
      id: group.id,
      name: group.name,
      tag: group.customerTag,
      period: group.period,
      allowanceCents: group.allowanceCents,
      storeCredit: group.issueStoreCredit,
      limits: [
        group.maxQuantityPerProduct ? `${String(group.maxQuantityPerProduct)} per product` : null,
        group.maxOrderValueCents ? `${moneyShort(group.maxOrderValueCents, shop.currency)} an order` : null,
        group.maxOrdersPerPeriod ? plural(group.maxOrdersPerPeriod, 'order') + ' a period' : null,
      ].filter((item): item is string => item !== null),
    },
    balance:
      summary && balance && group
        ? {
            label: periodLabel(balance.periodKey, group.period),
            started: shortDate(balance.window.start, shop.timezone),
            resets: group.period === 'NEVER' ? null : localDayText(localDateAt(balance.window.end, shop.timezone)),
            resetsInDays:
              group.period === 'NEVER'
                ? null
                : Math.max(0, Math.ceil((balance.window.end.getTime() - now.getTime()) / 86_400_000)),
            allowanceCents: summary.allowanceCents,
            topUpsCents: summary.topUpsCents + summary.adjustmentsCents,
            spentCents: summary.spentCents - summary.refundsCents,
            leftCents: summary.remainingCents,
            totalCents: balanceTotal(summary),
          }
        : null,
    orders,
    history,
  };
};

function localDayText(day: { year: number; month: number; day: number }): string {
  return new Date(Date.UTC(day.year, day.month - 1, day.day)).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

type Result = { errors: FieldErrors } | { toast: string; isError?: boolean };

export const action = async ({ request, params }: ActionFunctionArgs) => {
  const { shop, admin, actor, redirect } = await requireAdmin(request);
  const id = params.id ?? '';
  const form = await request.formData();
  const intent = form.get('intent');
  const entryValue = form.get('entryId');
  const entryId = typeof entryValue === 'string' ? entryValue : '';

  if (intent === 'remove-access') {
    await removeAccess(shop, admin, actor, id);
    return redirect(`/app/employees/${id}?toast=access-removed`);
  }
  if (intent === 'resolve') {
    const outcome = form.get('outcome') === 'ISSUED' ? 'ISSUED' : 'FAILED';
    const done = await resolveUnknownStoreCredit(shop, admin, actor, entryId, outcome);
    return data<Result>({ toast: done ? 'Store credit entry updated' : 'That entry was already settled' });
  }
  if (intent === 'undo') {
    const result = await undoManualEntry(shop, admin, actor, entryId);
    if (!result.ok) return data<Result>({ toast: result.message, isError: true });
    return data<Result>({ toast: result.duplicate ? 'Already undone' : 'Undone' });
  }

  const parsed = parseEntryForm(form, shop.currency);
  if (!parsed.ok) return data<Result>({ errors: parsed.errors }, { status: 400 });
  const result = await addManualEntry(shop, admin, actor, { employeeId: id, ...parsed.data });
  if (!result.ok) return data<Result>({ errors: { amountCents: result.message } }, { status: 400 });
  if (result.storeCredit && result.storeCredit !== 'ISSUED') {
    return data<Result>({
      toast:
        result.storeCredit === 'FAILED'
          ? `Saved, but the store refused the store credit: ${result.message ?? ''}`
          : 'Saved. The store did not confirm the store credit; check it in the history.',
      isError: true,
    });
  }
  return data<Result>({ toast: result.duplicate ? 'Already saved' : 'Saved' });
};

const CREDIT_CHIP = {
  ISSUED: <Chip tone="ok">Store credit sent</Chip>,
  PENDING: <Chip tone="warn">Store credit pending</Chip>,
  UNKNOWN: <Chip tone="warn">Check in your store</Chip>,
  FAILED: <Chip tone="bad">Store credit failed</Chip>,
} as const;

const SEGMENT_SHADES = [1, 0.75, 0.55, 0.4];
/** Orders from before the ones the bar names, all in one light segment. */
const EARLIER_SHADE = 0.3;

export default function EmployeePage() {
  const view = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const busy = useNavigation().state !== 'idle';
  const errors: FieldErrors = result && 'errors' in result ? result.errors : {};
  const [filter, setFilter] = useState('all');
  const [direction, setDirection] = useState<'TOP_UP' | 'REMOVE'>('TOP_UP');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const { employee, group, balance, currency } = view;

  const [handled, setHandled] = useState(result);
  if (result !== handled) {
    setHandled(result);
    if (result && 'toast' in result && !result.isError) {
      setAmount('');
      setNote('');
    }
  }

  useEffect(() => {
    if (result && 'toast' in result) showToast(result.toast, { isError: result.isError ?? false });
  }, [result]);

  const active = employee.status === 'ACTIVE';
  const cents = amount.trim() ? decimalToMinor(amount.replace(/[$,\s]/g, ''), currency) : null;
  const signed = cents ? (direction === 'TOP_UP' ? cents : -cents) : 0;
  const history = view.history.filter((item) =>
    filter === 'orders' ? item.kind === 'order' : filter === 'topups' ? item.kind === 'topup' : true,
  );
  const total = balance?.totalCents ?? 0;
  // Newest order first, in the darkest shade; older ones beyond four share one lighter segment.
  const shown = view.orders.slice(-4).reverse();
  const earlier = view.orders.slice(0, -4).reduce((sum, order) => sum + order.cents, 0);

  return (
    <div className="page">
      <PageHeader
        back={{ to: '/app/employees', label: 'Employees' }}
        title={employee.name}
        subtitle={[employee.email, group ? `in ${group.name} since ${employee.since}` : 'not in a group']
          .filter(Boolean)
          .join(' · ')}
        extra={
          <>
            {group ? <Chip>{group.name}</Chip> : null}
            {!active ? (
              <Chip>Removed</Chip>
            ) : employee.customerNumber ? (
              <Chip tone="ok">Has access</Chip>
            ) : (
              <Chip tone="bad">No store account</Chip>
            )}
          </>
        }
        actions={
          employee.customerNumber && !view.demo ? (
            <a className="btn" href={`shopify://admin/customers/${employee.customerNumber}`} target="_top">
              View customer
            </a>
          ) : employee.customerNumber ? (
            <span
              className="btn"
              aria-disabled="true"
              title="Opens the customer in the store admin (not available here)"
            >
              View customer
            </span>
          ) : null
        }
      />

      <div className="cols">
        <div className="col-main">
          <section className="card pad">
            {!group ? (
              <p className="mut">Not in a group, so no allowance or limits apply.</p>
            ) : !balance || balance.totalCents === null || balance.leftCents === null ? (
              <>
                <h2 className="h2">{group.name}</h2>
                <p className="mut" style={{ marginTop: 6 }}>
                  {group.name} has no spending cap. Orders are still recorded below.
                </p>
              </>
            ) : (
              <>
                <div className="spread" style={{ flexWrap: 'wrap' }}>
                  <h2 className="h2">{group.period === 'NEVER' ? 'Allowance' : `Allowance · ${balance.label}`}</h2>
                  {balance.resets ? (
                    <span className="sm mut inline g4">
                      <Icon name="clock" size={13} className="c-muted" />
                      Resets {balance.resets} · in {plural(balance.resetsInDays ?? 0, 'day')}
                    </span>
                  ) : (
                    <span className="sm mut">Never resets</span>
                  )}
                </div>
                <div className="inline g10" style={{ alignItems: 'baseline', margin: '12px 0' }}>
                  <span className="big-figure num">
                    {balance.leftCents < 0 ? money(-balance.leftCents, currency) : money(balance.leftCents, currency)}
                  </span>
                  <span className="mut" style={{ fontSize: 14 }}>
                    {balance.leftCents < 0 ? 'over' : 'left'} of {money(balance.totalCents, currency)}
                  </span>
                  {balance.leftCents < 0 ? <Chip tone="bad">Over</Chip> : null}
                  {balance.leftCents >= 0 && balance.leftCents <= balance.totalCents * 0.25 ? (
                    <Chip tone="warn">Low</Chip>
                  ) : null}
                </div>
                <div
                  className="split-bar"
                  role="img"
                  aria-label={`${money(balance.spentCents, currency)} spent of ${money(total, currency)}`}
                >
                  {shown.map((order, index) => (
                    <div
                      key={order.id}
                      className={balance.leftCents !== null && balance.leftCents < 0 ? 'bad' : undefined}
                      style={{
                        width: `${String((order.cents / Math.max(total, balance.spentCents)) * 100)}%`,
                        opacity: SEGMENT_SHADES[index % SEGMENT_SHADES.length],
                      }}
                    />
                  ))}
                  {earlier > 0 ? (
                    <div
                      style={{
                        width: `${String((earlier / Math.max(total, balance.spentCents)) * 100)}%`,
                        opacity: EARLIER_SHADE,
                      }}
                    />
                  ) : null}
                </div>
                <div className="inline g16 sm" style={{ marginTop: 8 }}>
                  {shown.map((order, index) => (
                    <span key={order.id} className="inline g6">
                      <span
                        className="legend-dot teal"
                        style={{ opacity: SEGMENT_SHADES[index % SEGMENT_SHADES.length] }}
                      />
                      Order {order.name} {moneyShort(order.cents, currency)}
                    </span>
                  ))}
                  {earlier > 0 ? (
                    <span className="inline g6">
                      <span className="legend-dot teal" style={{ opacity: EARLIER_SHADE }} />
                      Earlier orders {moneyShort(earlier, currency)}
                    </span>
                  ) : null}
                  <span className="inline g6">
                    <span className="legend-dot left" />
                    Left {moneyShort(Math.max(0, balance.leftCents), currency)}
                  </span>
                </div>
                <div className="figures-4">
                  <div>
                    <div className="sm mut">{group.name} allowance</div>
                    <div className="num strong figure-sm">{money(balance.allowanceCents ?? 0, currency)}</div>
                  </div>
                  <div>
                    <div className="sm mut">Top-ups</div>
                    <div className={balance.topUpsCents ? 'num strong figure-sm c-teal' : 'num strong figure-sm'}>
                      {balance.topUpsCents > 0 ? '+' : balance.topUpsCents < 0 ? '−' : ''}
                      {money(Math.abs(balance.topUpsCents), currency)}
                    </div>
                  </div>
                  <div>
                    <div className="sm mut">Spent</div>
                    <div className="num strong figure-sm">{money(balance.spentCents, currency)}</div>
                  </div>
                  <div>
                    <div className="sm mut">Limits</div>
                    <div className="inline g4" style={{ marginTop: 4 }}>
                      {group.limits.length ? (
                        group.limits.map((limit) => <Chip key={limit}>{limit}</Chip>)
                      ) : (
                        <span className="mut sm">None</span>
                      )}
                    </div>
                  </div>
                </div>
              </>
            )}
          </section>

          <section className="card clip">
            <div className="card-head" style={{ paddingBottom: 14 }}>
              <h2 className="h2">History</h2>
              <Segmented
                name="history"
                label="Show"
                value={filter}
                onChange={setFilter}
                options={[
                  { value: 'all', label: 'All' },
                  { value: 'orders', label: 'Orders' },
                  { value: 'topups', label: 'Top-ups' },
                ]}
              />
            </div>
            {history.length === 0 ? <div className="row mut">Nothing here yet.</div> : null}
            {history.map((item) => (
              <div key={item.id} className="row">
                <Tile icon={item.icon} tone={item.tile} size={32} />
                <div className="grow">
                  <div style={{ fontWeight: 600, textDecoration: item.undone ? 'line-through' : undefined }}>
                    {item.title}
                  </div>
                  <div className="sm mut">{item.sub}</div>
                  {item.storeCredit ? <div style={{ marginTop: 4 }}>{CREDIT_CHIP[item.storeCredit]}</div> : null}
                  {item.settle ? (
                    <div className="inline g6" style={{ marginTop: 6 }}>
                      <span className="sm">Is this store credit on the customer in your store?</span>
                      {(['ISSUED', 'FAILED'] as const).map((outcome) => (
                        <Form method="post" key={outcome}>
                          <input type="hidden" name="intent" value="resolve" />
                          <input type="hidden" name="entryId" value={item.id} />
                          <input type="hidden" name="outcome" value={outcome} />
                          <button type="submit" className="btn xs">
                            {outcome === 'ISSUED' ? 'Yes, it is there' : 'No, it is not'}
                          </button>
                        </Form>
                      ))}
                    </div>
                  ) : null}
                </div>
                {item.undo ? (
                  <Form method="post">
                    <input type="hidden" name="intent" value="undo" />
                    <input type="hidden" name="entryId" value={item.id} />
                    <button type="submit" className="btn g xs" disabled={busy}>
                      <Icon name="undo" size={13} />
                      Undo
                    </button>
                  </Form>
                ) : null}
                <span className={item.tone === 'plus' ? 'num strong nowrap c-teal' : 'num strong nowrap'}>
                  {item.amount}
                </span>
              </div>
            ))}
            {balance && group && group.allowanceCents !== null ? (
              <div className="row">
                <Tile icon="wallet" tone="indigo" size={32} />
                <div className="grow">
                  <div style={{ fontWeight: 600 }}>{PERIOD_NAME[group.period]} started</div>
                  <div className="sm mut">
                    {balance.started} · {group.name} allowance
                  </div>
                </div>
                <span className="num" style={{ fontWeight: 650 }}>
                  {money(group.allowanceCents, currency)}
                </span>
              </div>
            ) : null}
          </section>
        </div>

        <aside className="col-side">
          {active && group && balance && balance.totalCents !== null && balance.leftCents !== null ? (
            <Form method="post" className="card pad stack g12" key={view.idempotencyKey}>
              <h2 className="h2">Adjust balance</h2>
              <input type="hidden" name="idempotencyKey" value={view.idempotencyKey} />
              <Segmented
                name="direction"
                label="Top up or take back"
                value={direction}
                onChange={(value) => {
                  setDirection(value === 'REMOVE' ? 'REMOVE' : 'TOP_UP');
                }}
                options={[
                  { value: 'TOP_UP', label: 'Top up' },
                  { value: 'REMOVE', label: 'Take back' },
                ]}
              />
              <Field
                label="Amount"
                name="amount"
                prefix="$"
                inputMode="decimal"
                value={amount}
                onChange={(event) => {
                  setAmount(event.currentTarget.value);
                }}
                error={errors.amountCents}
              />
              <Field
                label="Reason"
                name="note"
                value={note}
                onChange={(event) => {
                  setNote(event.currentTarget.value);
                }}
                error={errors.note}
                hint={`Saved in the audit log. ${employee.firstName} doesn't see it.`}
              />
              {cents ? (
                <div className="box sm" aria-live="polite">
                  New balance: <strong className="num">{money(balance.leftCents + signed, currency)}</strong> left of{' '}
                  {money(balance.totalCents + signed, currency)}
                </div>
              ) : null}
              {group.storeCredit ? (
                <p className="hint">{group.name} pays with store credit, so the same amount moves on the customer.</p>
              ) : null}
              <button type="submit" className="btn p block" disabled={busy || !cents}>
                {direction === 'TOP_UP' ? 'Add' : 'Take back'} {cents ? money(cents, currency) : ''}
              </button>
            </Form>
          ) : null}

          <section className="card pad stack g10">
            <h2 className="h2">Store account</h2>
            {employee.customerNumber ? (
              group && employee.tags.includes(group.tag) ? (
                <div className="inline g8 sm">
                  <Icon name="checkc" size={16} className="c-ok" />
                  <span>
                    Tag <strong>{group.tag}</strong> is on their customer
                  </span>
                </div>
              ) : (
                <div className="inline g8 sm">
                  <Icon name="info" size={16} className="c-muted" />
                  <span>No group tag on their customer</span>
                </div>
              )
            ) : (
              <div className="inline g8 sm" style={{ flexWrap: 'nowrap', alignItems: 'flex-start' }}>
                <Icon name="alert" size={16} className="c-bad" />
                <span>
                  No store account yet, so checkout can&apos;t see their group. They are linked when they sign up with
                  this email.
                </span>
              </div>
            )}
            <div className="inline g8 sm">
              <Icon name="mail" size={16} className="c-muted" />
              Low-balance email: {view.lowBalanceEmail ? 'on' : 'off'}{' '}
              <Link to="/app/settings#emails" className="sm">
                Change
              </Link>
            </div>
          </section>

          {active && group ? (
            <section className="card pad stack g10">
              <h2 className="h2">Leaving the company?</h2>
              <p className="sm mut">
                Removing access takes the {group.tag} tag off. Their history stays here for your records.
              </p>
              <Form
                method="post"
                onSubmit={(event) => {
                  if (
                    !window.confirm(`Remove ${employee.name}'s access? The ${group.tag} tag comes off their customer.`)
                  )
                    event.preventDefault();
                }}
              >
                <button type="submit" name="intent" value="remove-access" className="btn d">
                  Remove access
                </button>
              </Form>
            </section>
          ) : !active ? (
            <section className="card pad note-info">
              <p className="sm">Access removed. Their history stays here; add them again with an import.</p>
            </section>
          ) : null}
        </aside>
      </div>
    </div>
  );
}
