import { useEffect, useMemo, useState } from 'react';
import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import { data, Form, Link, useActionData, useLoaderData, useNavigation } from 'react-router';
import prisma from '../db.server';
import { minorToDecimal, decimalToMinor } from '../../shared/money';
import { DEFAULT_MESSAGES, fillMessage } from '../../shared/messages';
import { formatLocalDate, type Period } from '../../shared/periods';
import {
  Bar,
  Chip,
  DotChip,
  Field,
  Icon,
  PageHeader,
  RadioCard,
  Segmented,
  usageTone,
  type BarTone,
} from '../components/ui';
import { date, money, moneyShort, plural } from '../lib/format';
import { parseGroupForm, type FieldErrors } from '../lib/forms';
import { storedMessages } from '../lib/function-config-builder';
import {
  applyTemplate,
  EMPTY_GROUP,
  GROUP_TEMPLATES,
  type GroupFormValues,
  type TemplateKey,
} from '../lib/group-templates';
import { isLowBalance } from '../lib/allowance';
import { localDateAt, periodWindowAt } from '../lib/time-zones';
import { showToast } from '../lib/toast';
import { balancesFor, issueGroupStoreCredit } from '../services/allowances.server';
import { requireAdmin } from '../services/context.server';
import { deleteGroup, getGroup, saveGroup, setGroupEnabled } from '../services/groups.server';
import { PERIOD_THIS } from '../services/overview.server';
import { ruleCollectionTitles } from '../lib/rule-collections';

const RESETS = [
  { value: 'MONTH', label: 'Month' },
  { value: 'QUARTER', label: 'Quarter' },
  { value: 'YEAR', label: 'Year' },
  { value: 'NEVER', label: 'Never' },
] as const;

const EACH = { MONTH: 'each month', QUARTER: 'each quarter', YEAR: 'each year', NEVER: 'in total' } as const;

function formValues(
  group: {
    name: string;
    customerTag: string;
    priority: number;
    period: Period;
    allowanceCents: number | null;
    issueStoreCredit: boolean;
    maxQuantityPerProduct: number | null;
    maxOrderValueCents: number | null;
    maxOrdersPerPeriod: number | null;
  },
  currency: string,
): GroupFormValues {
  return {
    name: group.name,
    customerTag: group.customerTag,
    priority: String(group.priority),
    period: group.period,
    allowance: group.allowanceCents === null ? '' : minorToDecimal(group.allowanceCents, currency),
    allowanceMode: group.issueStoreCredit ? 'credit' : 'tracked',
    maxQuantityPerProduct: group.maxQuantityPerProduct === null ? '' : String(group.maxQuantityPerProduct),
    maxOrderValue: group.maxOrderValueCents === null ? '' : minorToDecimal(group.maxOrderValueCents, currency),
    maxOrdersPerPeriod: group.maxOrdersPerPeriod === null ? '' : String(group.maxOrdersPerPeriod),
  };
}

export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const { shop } = await requireAdmin(request);
  const url = new URL(request.url);
  const id = params.id === 'new' ? null : (params.id ?? null);
  const group = id ? await getGroup(shop.domain, id) : null;
  if (id && !group) throw new Response('Group not found', { status: 404 });
  const now = new Date();

  const others = await prisma.group.findMany({
    where: { shopDomain: shop.domain, ...(id ? { id: { not: id } } : {}) },
    select: { name: true, customerTag: true },
  });
  const taken = { names: others.map((other) => other.name), tags: others.map((other) => other.customerTag) };

  let values: GroupFormValues = { ...EMPTY_GROUP };
  let hint: string | null = null;
  if (group) {
    values = formValues(group, shop.currency);
  } else {
    const template = url.searchParams.get('template') as TemplateKey | null;
    const copy = url.searchParams.get('copy');
    const source = copy ? await getGroup(shop.domain, copy) : null;
    if (source) {
      const copied = formValues(source, shop.currency);
      let n = 2;
      while (
        taken.names.includes(`${source.name} ${String(n)}`) ||
        taken.tags.includes(`${source.customerTag}-${String(n)}`)
      )
        n++;
      values = { ...copied, name: `${source.name} ${String(n)}`, customerTag: `${source.customerTag}-${String(n)}` };
      hint = `A copy of ${source.name}. Give it its own tag, then save.`;
    } else if (template && GROUP_TEMPLATES.some((item) => item.key === template)) {
      values = applyTemplate(template, taken);
      hint = GROUP_TEMPLATES.find((item) => item.key === template)?.hint ?? null;
    }
  }

  // Collections this group's tag can buy because of access rules, and who else shares them.
  const rules = await prisma.accessRule.findMany({ where: { shopDomain: shop.domain, enabled: true } });
  const groupNames = new Map(
    (
      await prisma.group.findMany({ where: { shopDomain: shop.domain }, select: { name: true, customerTag: true } })
    ).map((item) => [item.customerTag, item.name]),
  );
  const tag = group?.customerTag ?? values.customerTag;
  // Rules open to anyone in a group count too: the storefront lists them as unlocked for these people.
  const locked = rules
    .filter((rule) => rule.anyGroup || rule.allowedTags.includes(tag))
    .map((rule) => ({
      id: rule.id,
      titles: ruleCollectionTitles(rule.collections),
      anyGroup: rule.anyGroup,
      with: rule.anyGroup
        ? []
        : rule.allowedTags.filter((other) => other !== tag).map((other) => groupNames.get(other) ?? other),
    }));

  let usage: { spentCents: number; totalCents: number; low: number; over: number } | null = null;
  let people = 0;
  if (group) {
    const members = await prisma.employee.findMany({
      where: { shopDomain: shop.domain, groupId: group.id, status: 'ACTIVE' },
      include: { group: true },
    });
    people = members.length;
    if (group.allowanceCents !== null) {
      const balances = await balancesFor(shop, members, now);
      usage = { spentCents: 0, totalCents: 0, low: 0, over: 0 };
      for (const balance of balances.values()) {
        const summary = balance.summary;
        usage.spentCents += summary.spentCents - summary.refundsCents;
        usage.totalCents += (summary.allowanceCents ?? 0) + summary.topUpsCents + summary.adjustmentsCents;
        if (summary.overspent) usage.over++;
        else if (isLowBalance(summary)) usage.low++;
      }
    }
  }

  const resets = Object.fromEntries(
    (['MONTH', 'QUARTER', 'YEAR'] as const).map((period) => {
      const window = periodWindowAt(now, shop.timezone, period, shop.quarterStartMonth);
      return [period, formatLocalDate(localDateAt(window.end, shop.timezone))];
    }),
  ) as Record<'MONTH' | 'QUARTER' | 'YEAR', string>;

  return {
    currency: shop.currency,
    timezone: shop.timezone,
    id,
    enabled: group?.enabled ?? true,
    created: group ? date(group.createdAt, shop.timezone) : null,
    savedName: group?.name ?? null,
    people,
    values,
    hint,
    locked,
    usage,
    periodThis: group ? PERIOD_THIS[group.period] : '',
    resets,
    orderCapMessage: storedMessages(shop.checkoutMessages).orderCap ?? DEFAULT_MESSAGES.orderCap,
  };
};

type ActionResult = { errors: FieldErrors } | { toast: string; isError?: boolean };

export const action = async ({ request, params }: ActionFunctionArgs) => {
  const { shop, admin, actor, redirect } = await requireAdmin(request);
  const id = params.id === 'new' ? null : (params.id ?? null);
  const form = await request.formData();
  const intent = form.get('intent');

  if (intent === 'delete' && id) {
    await deleteGroup(shop, admin, actor, id);
    return redirect('/app/groups?toast=group-deleted');
  }
  if ((intent === 'pause' || intent === 'resume') && id) {
    await setGroupEnabled(shop, admin, actor, id, intent === 'resume');
    return data<ActionResult>({ toast: intent === 'pause' ? 'Group paused' : 'Group turned back on' });
  }
  if (intent === 'issue-credit' && id) {
    const result = await issueGroupStoreCredit(shop, admin, actor, id);
    const failed = result.failed.length;
    const toast =
      result.issued === 0 && failed === 0
        ? 'Everyone already has this period’s store credit'
        : `Issued ${money(result.totalCents, shop.currency)} to ${plural(result.issued, 'employee')}` +
          (failed ? `; ${plural(failed, 'needs', 'need')} a look on their page` : '');
    return data<ActionResult>({ toast, isError: failed > 0 });
  }

  const parsed = parseGroupForm(form, shop.currency);
  if (!parsed.ok) return data<ActionResult>({ errors: parsed.errors }, { status: 400 });
  const saved = await saveGroup(shop, admin, actor, id, parsed.data);
  if (!saved.ok) {
    if ('notFound' in saved) throw new Response('Group not found', { status: 404 });
    return data<ActionResult>({ errors: saved.errors }, { status: 400 });
  }
  return redirect(id ? `/app/groups/${id}?toast=group-saved` : `/app/groups?toast=group-created`);
};

function amountCents(value: string, currency: string): number | null {
  return value.trim() ? decimalToMinor(value.replace(/[$,\s]/g, ''), currency) : null;
}

function joinList(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1] ?? ''}`;
}

/** Amber and red always come with a word. */
const USAGE_WORD: Record<BarTone, string> = { teal: '', info: '', warn: ' · Low', bad: ' · Over' };

function usageBar(spentCents: number, totalCents: number, currency: string) {
  const tone = usageTone(spentCents, totalCents);
  return {
    tone,
    percent: totalCents > 0 ? (spentCents / totalCents) * 100 : 0,
    label: `${moneyShort(spentCents, currency)} spent of ${moneyShort(totalCents, currency)}${USAGE_WORD[tone]}`,
  };
}

export default function GroupPage() {
  const loaded = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const navigation = useNavigation();
  const errors: FieldErrors = result && 'errors' in result ? result.errors : {};
  const busy = navigation.state !== 'idle';
  const [values, setValues] = useState<GroupFormValues>(loaded.values);
  const [initial, setInitial] = useState(loaded.values);
  if (initial !== loaded.values) {
    // New data from the server (after a save or a different group): the form starts from it again.
    setInitial(loaded.values);
    setValues(loaded.values);
  }
  const dirty = useMemo(
    () => (Object.keys(values) as (keyof GroupFormValues)[]).some((key) => values[key] !== initial[key]),
    [values, initial],
  );
  const set = (key: keyof GroupFormValues) => (event: React.ChangeEvent<HTMLInputElement>) => {
    const value = event.currentTarget.value;
    setValues((current) => ({ ...current, [key]: value }));
  };

  useEffect(() => {
    if (result && 'toast' in result) showToast(result.toast, { isError: result.isError ?? false });
  }, [result]);

  const { currency } = loaded;
  const usage = loaded.usage ? usageBar(loaded.usage.spentCents, loaded.usage.totalCents, currency) : null;
  const isNew = loaded.id === null;
  const allowance = amountCents(values.allowance, currency);
  const orderCap = amountCents(values.maxOrderValue, currency);
  const perProduct = Number(values.maxQuantityPerProduct) || null;
  const perPeriod = Number(values.maxOrdersPerPeriod) || null;
  const tag = values.customerTag.trim().toLowerCase() || 'your tag';
  const name = values.name.trim() || 'this group';

  const clauses: React.ReactNode[] = [];
  if (allowance !== null)
    clauses.push(
      <>
        spend <strong className="num">{moneyShort(allowance, currency)}</strong> {EACH[values.period]}
        {values.allowanceMode === 'credit' ? ' as store credit' : ''}
      </>,
    );
  if (perProduct)
    clauses.push(
      <>
        buy up to <strong>{perProduct}</strong> of any product
      </>,
    );
  if (orderCap !== null)
    clauses.push(
      <>
        place orders up to <strong className="num">{moneyShort(orderCap, currency)}</strong>
      </>,
    );
  if (perPeriod)
    clauses.push(
      <>
        place <strong>{perPeriod}</strong> {perPeriod === 1 ? 'order' : 'orders'}{' '}
        {values.period === 'NEVER' ? 'in total' : `a ${values.period.toLowerCase()}`}
      </>,
    );

  const overMessage =
    orderCap !== null
      ? fillMessage(loaded.orderCapMessage, {
          group: name,
          limit: money(orderCap, currency),
          total: money(Math.round(orderCap * 1.1), currency),
        })
      : null;

  const resetHint =
    values.period === 'NEVER'
      ? 'This allowance never resets: top-ups and orders add up until you change it.'
      : `Next reset: ${new Date(`${loaded.resets[values.period]}T12:00:00Z`).toLocaleDateString('en-US', {
          month: 'short',
          day: 'numeric',
          year: 'numeric',
          timeZone: 'UTC',
        })} at 00:00 store time (${loaded.timezone}). Unspent money does not carry over.`;

  return (
    <div className="page">
      {dirty && !isNew ? (
        <div className="unsaved" role="region" aria-label="Unsaved changes">
          <Icon name="alert" size={16} className="c-on-ink-warn" />
          <span className="grow" style={{ fontWeight: 600 }}>
            Unsaved changes to {loaded.savedName}
          </span>
          <button
            type="button"
            className="btn"
            onClick={() => {
              setValues(initial);
            }}
          >
            Discard
          </button>
          <button type="submit" form="group-form" className="btn save" disabled={busy}>
            Save
          </button>
        </div>
      ) : null}

      <PageHeader
        back={{ to: '/app/groups', label: 'Groups' }}
        title={isNew ? 'New group' : (loaded.savedName ?? '')}
        subtitle={
          isNew
            ? 'A customer tag with its own allowance and limits.'
            : `${plural(loaded.people, 'person', 'people')} · tag ${initial.customerTag} · created ${loaded.created ?? ''}`
        }
        extra={isNew ? null : loaded.enabled ? <DotChip tone="ok">On</DotChip> : <DotChip tone="off">Paused</DotChip>}
        actions={
          isNew ? null : (
            <>
              <Link className="btn" to={`/app/preview?group=${loaded.id ?? ''}`}>
                <Icon name="eye" size={15} />
                Try in checkout preview
              </Link>
              <details className="menu">
                <summary className="btn g" aria-label="More actions">
                  <Icon name="dots" size={16} />
                </summary>
                <div className="menu__list">
                  <Form method="post">
                    <button
                      type="submit"
                      name="intent"
                      value={loaded.enabled ? 'pause' : 'resume'}
                      className="menu__item"
                    >
                      {loaded.enabled ? 'Pause the group' : 'Turn the group back on'}
                    </button>
                  </Form>
                  {initial.allowanceMode === 'credit' ? (
                    <Form
                      method="post"
                      onSubmit={(event) => {
                        const question = `Credit every ${loaded.savedName ?? ''} employee with the rest of this period's allowance as store credit?`;
                        if (!window.confirm(question)) event.preventDefault();
                      }}
                    >
                      <button type="submit" name="intent" value="issue-credit" className="menu__item">
                        Issue this period&apos;s store credit
                      </button>
                    </Form>
                  ) : null}
                  <Link to={`/app/groups/new?copy=${loaded.id ?? ''}`}>Duplicate</Link>
                  <Form
                    method="post"
                    onSubmit={(event) => {
                      if (
                        !window.confirm(
                          `Delete ${loaded.savedName ?? ''}? People who carry another group's tag move to that group. The others keep their history and their tag, but lose their allowance and limits.`,
                        )
                      )
                        event.preventDefault();
                    }}
                  >
                    <button type="submit" name="intent" value="delete" className="menu__item danger">
                      Delete group
                    </button>
                  </Form>
                </div>
              </details>
            </>
          )
        }
      />

      {loaded.hint ? (
        <div className="card pad16 note-info inline g8" style={{ flexWrap: 'nowrap' }}>
          <Icon name="info" size={16} />
          <span>{loaded.hint}</span>
        </div>
      ) : null}
      {errors.form ? (
        <div className="note-bad inline g8" role="alert">
          <Icon name="alert" size={16} />
          {errors.form}
        </div>
      ) : null}

      <div className="cols">
        <Form method="post" id="group-form" className="col-main" noValidate>
          <input type="hidden" name="intent" value="save" />
          <section className="card pad stack g16">
            <div>
              <h2 className="h2">Who is in this group</h2>
              <p className="mut" style={{ marginTop: 2 }}>
                Customers with this tag in your store join automatically.
              </p>
            </div>
            <div className="grid-auto">
              <Field label="Group name" name="name" value={values.name} onChange={set('name')} error={errors.name} />
              <Field
                label="Customer tag"
                name="customerTag"
                value={values.customerTag}
                onChange={set('customerTag')}
                error={errors.customerTag}
                hint={
                  isNew
                    ? 'Lower case, for example staff or b2b-gold.'
                    : `Lower case, no spaces. ${plural(loaded.people, 'customer has', 'customers have')} it.`
                }
              />
              <Field
                label="Priority"
                name="priority"
                inputMode="numeric"
                value={values.priority}
                onChange={set('priority')}
                error={errors.priority}
                hint="Lower wins when someone has two tags."
              />
            </div>
          </section>

          <section className="card pad stack g16">
            <div>
              <h2 className="h2">Allowance</h2>
              <p className="mut" style={{ marginTop: 2 }}>
                What each person can spend before checkout stops them. Leave the amount empty for no cap.
              </p>
            </div>
            <div className="inline g16" style={{ alignItems: 'flex-end' }}>
              <Field
                label="Amount per person"
                name="allowance"
                prefix="$"
                inputMode="decimal"
                placeholder="No cap"
                value={values.allowance}
                onChange={set('allowance')}
                error={errors.allowanceCents}
                style={{ maxWidth: 160 }}
              />
              <div className="field">
                <span>Resets every</span>
                <Segmented
                  name="period"
                  label="Resets every"
                  options={RESETS}
                  value={values.period}
                  onChange={(value) => {
                    setValues((current) => ({ ...current, period: value as Period }));
                  }}
                />
              </div>
            </div>
            {errors.period ? <p className="field-error">{errors.period}</p> : <p className="hint">{resetHint}</p>}
            <div className="radio-cards">
              <RadioCard
                name="allowanceMode"
                value="tracked"
                title="Tracked balance"
                checked={values.allowanceMode === 'tracked'}
                onChange={() => {
                  setValues((current) => ({ ...current, allowanceMode: 'tracked' }));
                }}
              >
                We count paid orders against the allowance. Checkout stops an order that goes over it.
              </RadioCard>
              <RadioCard
                name="allowanceMode"
                value="credit"
                title={
                  <>
                    Store credit <Chip tone="info">New</Chip>
                  </>
                }
                checked={values.allowanceMode === 'credit'}
                onChange={() => {
                  setValues((current) => ({ ...current, allowanceMode: 'credit' }));
                }}
              >
                We issue it as store credit that expires at the reset. Staff pay anything above it by card.
              </RadioCard>
            </div>
            {errors.issueStoreCredit ? <p className="field-error">{errors.issueStoreCredit}</p> : null}
          </section>

          <section className="card pad stack g16">
            <div>
              <h2 className="h2">Order limits</h2>
              <p className="mut" style={{ marginTop: 2 }}>
                Checked on every cart, even with allowance left.
              </p>
            </div>
            <div className="grid-auto">
              <Field
                label="Most of one product"
                name="maxQuantityPerProduct"
                inputMode="numeric"
                placeholder="No limit"
                value={values.maxQuantityPerProduct}
                onChange={set('maxQuantityPerProduct')}
                error={errors.maxQuantityPerProduct}
                hint="Per order. Empty for no limit."
              />
              <Field
                label="Largest order"
                name="maxOrderValue"
                prefix="$"
                inputMode="decimal"
                placeholder="No limit"
                value={values.maxOrderValue}
                onChange={set('maxOrderValue')}
                error={errors.maxOrderValueCents}
                hint="Cart subtotal after product discounts, before discount codes."
              />
              <Field
                label="Orders per period"
                name="maxOrdersPerPeriod"
                inputMode="numeric"
                placeholder="No limit"
                value={values.maxOrdersPerPeriod}
                onChange={set('maxOrdersPerPeriod')}
                error={errors.maxOrdersPerPeriod}
                hint="Counts orders since the last reset."
              />
            </div>
          </section>

          <section className="card pad stack g16">
            <div>
              <h2 className="h2">What they can buy</h2>
              <p className="mut" style={{ marginTop: 2 }}>
                Collections access rules open to this group.
              </p>
            </div>
            <div className="inline g8">
              {loaded.locked.flatMap((rule) =>
                rule.titles.map((title) => (
                  <Chip key={rule.id + title} tone="info">
                    <Icon name="lock" size={12} />
                    {title}
                  </Chip>
                )),
              )}
              <Link className="btn g xs" to="/app/rules/new">
                <Icon name="plus" size={13} />
                Add a rule
              </Link>
            </div>
            <p className="hint">Everything else in the store stays open to {name} as normal.</p>
          </section>

          <div className="inline g8" style={{ justifyContent: 'flex-end' }}>
            <Link className="btn" to="/app/groups">
              Cancel
            </Link>
            <button type="submit" className="btn p" disabled={busy}>
              {isNew ? 'Create group' : 'Save group'}
            </button>
          </div>
        </Form>

        <aside className="col-side sticky-side">
          <section className="card pad stack g12">
            <h2 className="h2">In plain words</h2>
            <p className="lead">
              Everyone tagged <strong>{tag}</strong>{' '}
              {clauses.length === 0 ? (
                <>shops with no allowance or limits.</>
              ) : (
                <>
                  can{' '}
                  {clauses.map((clause, index) => (
                    <span key={index}>
                      {index > 0 ? (index === clauses.length - 1 ? ', and ' : ', ') : null}
                      {clause}
                    </span>
                  ))}
                  .
                </>
              )}
              {loaded.locked.map((rule) => (
                <span key={rule.id}>
                  {' '}
                  {rule.anyGroup ? (
                    <>
                      Anyone in a group can buy <strong>{joinList(rule.titles)}</strong>.
                    </>
                  ) : (
                    <>
                      Only {rule.with.length ? <>they and {joinList(rule.with)}</> : 'they'} can buy{' '}
                      <strong>{joinList(rule.titles)}</strong>.
                    </>
                  )}
                </span>
              ))}
            </p>
            {overMessage ? (
              <div className="stack g8 divided-top">
                <div className="sm mut" style={{ fontWeight: 600 }}>
                  What a shopper sees if they go over
                </div>
                <div className="note-bad inline g8" style={{ flexWrap: 'nowrap', alignItems: 'flex-start' }}>
                  <Icon name="alert" size={15} />
                  <span className="sm">{overMessage}</span>
                </div>
                <Link to="/app/settings#messages" className="sm">
                  Edit the wording
                </Link>
              </div>
            ) : null}
          </section>
          {loaded.usage && usage ? (
            <section className="card pad stack g10">
              <h2 className="h2">{loaded.periodThis.charAt(0).toUpperCase() + loaded.periodThis.slice(1)}</h2>
              <div className="num spread">
                <span>
                  {moneyShort(loaded.usage.spentCents, currency)} spent{USAGE_WORD[usage.tone]}
                </span>
                <span className="mut">of {moneyShort(loaded.usage.totalCents, currency)}</span>
              </div>
              <Bar percent={usage.percent} tone={usage.tone} label={usage.label} />
              <div className="sm mut">
                {plural(loaded.usage.low, 'person is', 'people are')} under 10% left · {loaded.usage.over} over
              </div>
              <Link to={`/app/employees?group=${loaded.id ?? ''}`} className="sm">
                See {loaded.savedName} in Employees
              </Link>
            </section>
          ) : null}
        </aside>
      </div>
    </div>
  );
}
