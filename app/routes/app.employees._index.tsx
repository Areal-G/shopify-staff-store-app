import { useEffect, useState } from 'react';
import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import { data, Form, Link, useActionData, useLoaderData, useNavigation, useSearchParams } from 'react-router';
import { DownloadButton } from '../components/DownloadButton';
import { Avatar, Bar, Checkbox, Chip, EmptyState, Icon, PageHeader, TabLinks, usageTone } from '../components/ui';
import { initials, moneyShort, plural, shortDate } from '../lib/format';
import { decimalToMinor } from '../../shared/money';
import { showToast } from '../lib/toast';
import { requireAdmin } from '../services/context.server';
import {
  bulkMessage,
  bulkRemoveAccess,
  bulkTopUp,
  employeeDirectory,
  moveToGroup,
} from '../services/employee-directory.server';
import { DIRECTORY_SORTS, DIRECTORY_TABS, type DirectorySort } from '../lib/directory';
import { listGroups } from '../services/groups.server';

const SORT_LABEL: Record<DirectorySort, string> = { least: 'Least left', name: 'Name', recent: 'Last order' };

function pick<T extends string>(value: string | null, options: readonly T[], fallback: T): T {
  return value && (options as readonly string[]).includes(value) ? (value as T) : fallback;
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { shop } = await requireAdmin(request);
  const url = new URL(request.url);
  const tab = pick(url.searchParams.get('tab'), DIRECTORY_TABS, 'all');
  const sort = pick(url.searchParams.get('sort'), DIRECTORY_SORTS, 'least');
  const groupId = url.searchParams.get('group') ?? '';
  const search = url.searchParams.get('q') ?? '';
  const [directory, groups] = await Promise.all([
    employeeDirectory(shop, {
      tab,
      sort,
      groupId: groupId || null,
      search,
      page: Number(url.searchParams.get('page')) || 1,
    }),
    listGroups(shop.domain),
  ]);
  return {
    currency: shop.currency,
    timezone: shop.timezone,
    tab,
    sort,
    groupId,
    search,
    counts: directory.counts,
    groupCount: directory.groups,
    total: directory.total,
    page: directory.page,
    pages: directory.pages,
    groups: groups.map((group) => ({ id: group.id, name: group.name, hasAllowance: group.allowanceCents !== null })),
    rows: directory.rows.map((row) => ({
      ...row,
      initials: initials(row),
      lastOrder: row.lastOrderAt ? shortDate(row.lastOrderAt, shop.timezone) : null,
    })),
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, admin, actor } = await requireAdmin(request);
  const form = await request.formData();
  const ids = form.getAll('ids').filter((value): value is string => typeof value === 'string');
  if (ids.length === 0) return data({ toast: 'Pick someone first', isError: true });
  const intent = form.get('intent');
  if (intent === 'top-up') {
    const raw = form.get('amount');
    const cents = typeof raw === 'string' ? decimalToMinor(raw.replace(/[$,\s]/g, ''), shop.currency) : null;
    if (!cents || cents <= 0) return data({ toast: 'Enter an amount to top up', isError: true });
    const note = form.get('note');
    const key = form.get('key');
    const result = await bulkTopUp(
      shop,
      admin,
      actor,
      ids,
      cents,
      typeof note === 'string' ? note : '',
      typeof key === 'string' ? key : crypto.randomUUID(),
    );
    return data({ toast: bulkMessage('Topped up', result), isError: false });
  }
  if (intent === 'move') {
    const groupId = form.get('groupId');
    if (typeof groupId !== 'string' || !groupId) return data({ toast: 'Pick a group', isError: true });
    const result = await moveToGroup(shop, admin, actor, ids, groupId);
    return data({ toast: bulkMessage('Moved', result), isError: false });
  }
  if (intent === 'remove') {
    const result = await bulkRemoveAccess(shop, admin, actor, ids);
    return data({ toast: bulkMessage('Removed access for', result), isError: false });
  }
  return data({ toast: 'Nothing to do', isError: true });
};

function StatusChip({ flag }: { flag: string }) {
  switch (flag) {
    case 'low':
      return <Chip tone="warn">Low</Chip>;
    case 'new':
      return <Chip tone="info">New</Chip>;
    case 'noaccount':
      return <Chip tone="bad">No store account</Chip>;
    case 'removed':
      return <Chip>Removed</Chip>;
    default:
      return <Chip tone="ok">Has access</Chip>;
  }
}

export default function Employees() {
  const view = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const busy = useNavigation().state !== 'idle';
  const [params] = useSearchParams();
  const [selected, setSelected] = useState<string[]>([]);
  const [bulk, setBulk] = useState<'top-up' | 'move' | null>(null);
  const newKey = () => (typeof crypto === 'undefined' ? String(Date.now()) : crypto.randomUUID());
  // One key per bulk action: a double submit tops up once, the next top-up gets a new key.
  const [key, setKey] = useState(newKey);
  const [handled, setHandled] = useState(result);
  if (result !== handled) {
    setHandled(result);
    if (result && !result.isError) {
      setSelected([]);
      setBulk(null);
      setKey(newKey());
    }
  }

  useEffect(() => {
    if (result) showToast(result.toast, { isError: result.isError });
  }, [result]);

  const href = (changes: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    next.delete('index');
    for (const [name, value] of Object.entries(changes)) {
      if (value === null || value === '') next.delete(name);
      else next.set(name, value);
    }
    const search = next.toString();
    return search ? `?${search}` : '.';
  };
  const pageIds = view.rows.filter((row) => row.flag !== 'removed').map((row) => row.id);
  const allPicked = pageIds.length > 0 && pageIds.every((id) => selected.includes(id));
  const exportHref = `/app/employees/export${href({}) === '.' ? '' : href({})}`;
  const first = view.total === 0 ? 0 : (view.page - 1) * 8 + 1;
  const last = Math.min(view.total, view.page * 8);

  return (
    <div className="page">
      <PageHeader
        title="Employees"
        subtitle={`${plural(view.counts.all, 'person', 'people')} in ${plural(view.groupCount, 'group')} · balances update the moment an order is paid.`}
        actions={
          <>
            <DownloadButton href={exportHref} filename="employees.csv">
              <Icon name="download" size={15} />
              Export
            </DownloadButton>
            <Link className="btn" to="/app/employees/import">
              <Icon name="upload" size={15} />
              Import CSV
            </Link>
            <Link className="btn p" to="/app/employees/import?add=one">
              <Icon name="plus" size={15} />
              Add employee
            </Link>
          </>
        }
      />

      <section className="card clip">
        <div className="inline g4" style={{ padding: 8 }}>
          <TabLinks
            current={view.tab}
            tabs={[
              { key: 'all', label: 'All', to: href({ tab: null, page: null }), count: view.counts.all },
              { key: 'low', label: 'Low balance', to: href({ tab: 'low', page: null }), count: view.counts.low },
              {
                key: 'noaccount',
                label: 'No store account',
                to: href({ tab: 'noaccount', page: null }),
                count: view.counts.noaccount,
              },
              {
                key: 'removed',
                label: 'Removed',
                to: href({ tab: 'removed', page: null }),
                count: view.counts.removed,
              },
            ]}
          />
          <Form method="get" className="push inline g6" role="search">
            {view.tab === 'all' ? null : <input type="hidden" name="tab" value={view.tab} />}
            <label className="search">
              <Icon name="search" size={14} />
              <input name="q" defaultValue={view.search} placeholder="Name or email" aria-label="Search employees" />
            </label>
            <label className="search" style={{ paddingRight: 4 }}>
              <Icon name="filter" size={14} />
              <select
                name="group"
                aria-label="Group"
                defaultValue={view.groupId}
                className="bare-select"
                onChange={(event) => event.currentTarget.form?.requestSubmit()}
              >
                <option value="">All groups</option>
                {view.groups.map((group) => (
                  <option key={group.id} value={group.id}>
                    {group.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="search" style={{ paddingRight: 4 }}>
              <span className="mut">Sort:</span>
              <select
                name="sort"
                aria-label="Sort"
                defaultValue={view.sort}
                className="bare-select"
                onChange={(event) => event.currentTarget.form?.requestSubmit()}
              >
                {DIRECTORY_SORTS.map((sort) => (
                  <option key={sort} value={sort}>
                    {SORT_LABEL[sort]}
                  </option>
                ))}
              </select>
            </label>
          </Form>
        </div>

        {selected.length > 0 ? (
          <Form method="post" className="bulk-bar" aria-label="Bulk actions">
            {selected.map((id) => (
              <input key={id} type="hidden" name="ids" value={id} />
            ))}
            <input type="hidden" name="key" value={key} />
            <Checkbox
              checked
              aria-label="Clear the selection"
              onChange={() => {
                setSelected([]);
              }}
            />
            <span style={{ fontWeight: 600 }}>{selected.length} selected</span>
            {bulk === 'top-up' ? (
              <>
                <span className="affix" style={{ width: 120 }}>
                  <span className="affix__part">$</span>
                  <input className="input" name="amount" inputMode="decimal" aria-label="Top-up amount" />
                </span>
                <input
                  className="input"
                  name="note"
                  placeholder="Reason (audit log)"
                  aria-label="Reason"
                  style={{ width: 200 }}
                />
                <button type="submit" name="intent" value="top-up" className="btn s" disabled={busy}>
                  Add to each
                </button>
                <button
                  type="button"
                  className="btn g s"
                  onClick={() => {
                    setBulk(null);
                  }}
                >
                  Cancel
                </button>
              </>
            ) : bulk === 'move' ? (
              <>
                <select className="input" name="groupId" aria-label="Move to" style={{ height: 28 }}>
                  {view.groups.map((group) => (
                    <option key={group.id} value={group.id}>
                      {group.name}
                    </option>
                  ))}
                </select>
                <button type="submit" name="intent" value="move" className="btn s" disabled={busy}>
                  Move
                </button>
                <button
                  type="button"
                  className="btn g s"
                  onClick={() => {
                    setBulk(null);
                  }}
                >
                  Cancel
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="btn s"
                  onClick={() => {
                    setBulk('top-up');
                  }}
                >
                  Top up
                </button>
                <button
                  type="button"
                  className="btn s"
                  onClick={() => {
                    setBulk('move');
                  }}
                >
                  Move to group
                </button>
                <button
                  type="submit"
                  name="intent"
                  value="remove"
                  className="btn d s"
                  disabled={busy}
                  onClick={(event) => {
                    if (
                      !window.confirm(
                        `Remove access for ${plural(selected.length, 'person', 'people')}? Their group tag comes off; their history stays.`,
                      )
                    )
                      event.preventDefault();
                  }}
                >
                  Remove access
                </button>
              </>
            )}
          </Form>
        ) : null}

        {view.rows.length === 0 ? (
          <EmptyState icon="people" title={view.counts.all === 0 ? 'No employees yet' : 'Nobody matches'}>
            {view.counts.all === 0 ? (
              <Link className="btn p" to="/app/employees/import">
                Import a CSV
              </Link>
            ) : (
              <Link to=".">Clear the filters</Link>
            )}
          </EmptyState>
        ) : (
          <div className="tbl-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th scope="col" style={{ width: 28 }}>
                    <Checkbox
                      aria-label="Select everyone on this page"
                      checked={allPicked}
                      disabled={pageIds.length === 0}
                      onChange={() => {
                        setSelected(allPicked ? [] : pageIds);
                      }}
                    />
                  </th>
                  <th scope="col">Employee</th>
                  <th scope="col">Group</th>
                  <th scope="col">Allowance left</th>
                  <th scope="col">Last order</th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {view.rows.map((row) => {
                  const used = row.totalCents !== null && row.leftCents !== null ? row.totalCents - row.leftCents : 0;
                  const tone = row.totalCents !== null ? usageTone(used, row.totalCents) : 'teal';
                  return (
                    <tr key={row.id}>
                      <td>
                        {row.flag === 'removed' ? null : (
                          <Checkbox
                            aria-label={`Select ${row.name}`}
                            checked={selected.includes(row.id)}
                            onChange={() => {
                              setSelected((current) =>
                                current.includes(row.id) ? current.filter((id) => id !== row.id) : [...current, row.id],
                              );
                            }}
                          />
                        )}
                      </td>
                      <td>
                        <div className="inline g10" style={{ flexWrap: 'nowrap' }}>
                          <Avatar
                            initials={row.initials}
                            size={30}
                            muted={row.flag === 'noaccount' || row.flag === 'removed'}
                          />
                          <div style={{ minWidth: 0 }}>
                            <Link to={`/app/employees/${row.id}`} className="ink" style={{ fontWeight: 600 }}>
                              {row.name}
                            </Link>
                            {row.email ? <div className="sm mut">{row.email}</div> : null}
                          </div>
                        </div>
                      </td>
                      <td>{row.groupName ? <Chip>{row.groupName}</Chip> : <span className="mut sm">No group</span>}</td>
                      <td>
                        {row.totalCents === null || row.leftCents === null ? (
                          <span className="sm mut">{row.flag === 'removed' ? '—' : 'No cap'}</span>
                        ) : (
                          <div style={{ minWidth: 170 }}>
                            <div className="sm num spread" style={{ gap: 8 }}>
                              <span className="strong ink">
                                {row.leftCents < 0
                                  ? `${moneyShort(-row.leftCents, view.currency)} over`
                                  : `${moneyShort(row.leftCents, view.currency)} left`}
                              </span>
                              <span className="mut">of {moneyShort(row.totalCents, view.currency)}</span>
                            </div>
                            <div style={{ marginTop: 4 }}>
                              <Bar percent={row.totalCents ? (used / row.totalCents) * 100 : 0} tone={tone} />
                            </div>
                          </div>
                        )}
                      </td>
                      <td className="sm">{row.lastOrder ?? '—'}</td>
                      <td>
                        <StatusChip flag={row.flag} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <div className="spread sm mut" style={{ padding: '10px 16px' }}>
          <span>{view.total === 0 ? 'Nobody' : `${String(first)} to ${String(last)} of ${String(view.total)}`}</span>
          <span className="inline g6">
            {view.page > 1 ? (
              <Link className="btn xs" to={href({ page: String(view.page - 1) })} aria-label="Previous page">
                <Icon name="back" size={14} />
              </Link>
            ) : (
              <span className="btn xs" aria-disabled="true" aria-label="Previous page">
                <Icon name="back" size={14} />
              </span>
            )}
            {view.page < view.pages ? (
              <Link className="btn xs" to={href({ page: String(view.page + 1) })} aria-label="Next page">
                <Icon name="chev" size={14} />
              </Link>
            ) : (
              <span className="btn xs" aria-disabled="true" aria-label="Next page">
                <Icon name="chev" size={14} />
              </span>
            )}
          </span>
        </div>
      </section>
    </div>
  );
}
