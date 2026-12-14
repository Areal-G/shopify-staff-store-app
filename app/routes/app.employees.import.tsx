import { useEffect, useState } from 'react';
import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import { data, Form, Link, useActionData, useLoaderData, useNavigation, useSearchParams } from 'react-router';
import { DownloadButton } from '../components/DownloadButton';
import { Chip, Field, Icon, PageHeader, Segmented, SelectField } from '../components/ui';
import { dayAndTime, plural } from '../lib/format';
import { MAX_IMPORT_BYTES, validateEmployeeCsv, type CsvFixes, type CsvProblem } from '../lib/employee-csv';
import { readFormWithin } from '../lib/request-body';
import { showToast } from '../lib/toast';
import prisma from '../db.server';
import { requireAdmin } from '../services/context.server';
import { publicDemoImportLimit } from '../services/demo-limits.server';
import {
  IMPORT_UNDO_MS,
  importEmployees,
  planImport,
  undoImport,
  type ImportOutcome,
  type ImportPlanKind,
} from '../services/employees.server';
import { listGroups } from '../services/groups.server';

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { shop } = await requireAdmin(request);
  const groups = await listGroups(shop.domain);
  // The latest import that can still be undone, so the undo is there after a reload too.
  const recent = await prisma.importBatch.findFirst({
    where: { shopDomain: shop.domain, undoneAt: null, createdAt: { gt: new Date(Date.now() - IMPORT_UNDO_MS) } },
    orderBy: { createdAt: 'desc' },
  });
  const summary = (recent?.summary ?? {}) as { created?: number; updated?: number };
  return {
    groups: groups.map((group) => ({ id: group.id, name: group.name, tag: group.customerTag })),
    recent: recent && {
      id: recent.id,
      fileName: recent.fileName,
      when: dayAndTime(recent.createdAt, shop.timezone),
      until: dayAndTime(new Date(recent.createdAt.getTime() + IMPORT_UNDO_MS), shop.timezone),
      created: summary.created ?? 0,
      updated: summary.updated ?? 0,
    },
  };
};

type LineState = 'new' | 'update' | 'fix' | 'same';

interface CheckLine {
  line: number;
  state: LineState;
  name: string;
  email: string;
  group: string;
  firstName: string;
  lastName: string;
  note: string;
  problems: CsvProblem[];
}

type Result =
  | {
      step: 'check';
      csv: string;
      fileName: string;
      sizeKb: number;
      createMissing: boolean;
      /** Corrections made so far, sent again with the next step (rows fixed earlier have no input left). */
      fixes: [string, string][];
      lines: CheckLine[];
      counts: Record<LineState, number>;
      fileProblems: CsvProblem[];
      warnings: CsvProblem[];
      importable: number;
    }
  | { step: 'done'; outcome: ImportOutcome; fileName: string }
  | { step: 'error'; message: string; problems?: CsvProblem[] }
  | { step: 'undone'; toast: string; isError?: boolean };

/** The file, or the checked text sent back with its corrections, with room for the form's other fields. */
const MAX_IMPORT_FORM_BYTES = 2 * MAX_IMPORT_BYTES + 64_000;

const STATE_OF: Record<ImportPlanKind, LineState> = { NEW: 'new', UPDATE: 'update', UNCHANGED: 'same' };

async function readCsv(form: FormData): Promise<{ csv: string; fileName: string } | { error: string }> {
  const file = form.get('file');
  if (file instanceof File && file.size > 0) {
    if (file.size > MAX_IMPORT_BYTES) return { error: 'The file is larger than 1 MB. Split it into smaller files.' };
    return { csv: await file.text(), fileName: file.name || 'employees.csv' };
  }
  const name = form.get('fileName');
  const fileName = typeof name === 'string' && name ? name : 'pasted rows';
  const pasted = form.get('csv');
  if (typeof pasted === 'string' && pasted.trim()) {
    if (pasted.length > MAX_IMPORT_BYTES)
      return { error: 'The text is larger than 1 MB. Split it into smaller parts.' };
    return { csv: pasted, fileName };
  }
  // One person typed in ("Add employee"): made into a one-row file, so it goes through the same check.
  const email = form.get('one.email');
  if (typeof email === 'string' && email.trim()) {
    const field = (key: string) => {
      const value = form.get(`one.${key}`);
      const text = typeof value === 'string' ? value.trim() : '';
      return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    };
    return {
      csv: `email,first_name,last_name,group\n${field('email')},${field('first_name')},${field('last_name')},${field('group')}\n`,
      fileName: 'one person',
    };
  }
  return { error: 'Choose a CSV file, paste the rows, or type in one person.' };
}

/** Corrections typed on the Check step: fields named fix.<line>.<column>. */
function readFixes(form: FormData): CsvFixes {
  const fixes = new Map<number, Partial<Record<'email' | 'group' | 'first_name' | 'last_name', string>>>();
  for (const [key, value] of form.entries()) {
    const match = /^fix\.(\d+)\.(email|group|first_name|last_name)$/.exec(key);
    if (!match || typeof value !== 'string') continue;
    const line = Number(match[1]);
    fixes.set(line, { ...fixes.get(line), [match[2] as 'email']: value });
  }
  return fixes;
}

function undoneMessage(result: { reverted: number; kept: string[]; failed: string[] }): string {
  return (
    `Import undone: ${plural(result.reverted, 'person', 'people')} back as before` +
    (result.kept.length ? `. Changed since, so kept as they are: ${result.kept.join(', ')}` : '') +
    (result.failed.length ? `. Shopify refused ${result.failed.join(', ')}: undo again to finish` : '')
  );
}

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, admin, actor } = await requireAdmin(request);
  const form = await readFormWithin(request, MAX_IMPORT_FORM_BYTES);
  if (!form) {
    return data<Result>({ step: 'error', message: 'The file is larger than 1 MB. Split it into smaller files.' }, 413);
  }
  const intent = form.get('intent');

  if (intent === 'undo') {
    const batchId = form.get('batchId');
    const result = await undoImport(shop, admin, actor, typeof batchId === 'string' ? batchId : '');
    return data<Result>(
      result.ok
        ? { step: 'undone', toast: undoneMessage(result), isError: result.failed.length > 0 }
        : { step: 'undone', toast: result.message, isError: true },
    );
  }

  const read = await readCsv(form);
  if ('error' in read) return data<Result>({ step: 'error', message: read.error }, { status: 400 });
  const { csv, fileName } = read;
  const groups = await listGroups(shop.domain);
  const createMissing = form.get('createMissing') === 'on';
  const fixes = readFixes(form);
  const result = validateEmployeeCsv(csv, groups, fixes);
  // Problems with the file as a whole (columns, size, syntax) send it back to the first step.
  const fileProblems = result.errors.filter((problem) => !result.lines.some((line) => line.line === problem.line));
  if (result.lines.length === 0) {
    return data<Result>(
      { step: 'error', message: 'This file cannot be read yet.', problems: fileProblems },
      { status: 400 },
    );
  }
  const demoLimit = await publicDemoImportLimit(shop.domain, result.lines.length, result.rows);
  if (demoLimit) return data<Result>({ step: 'error', message: demoLimit }, { status: 400 });

  if (intent === 'import') {
    if (result.rows.length === 0) {
      return data<Result>({ step: 'error', message: 'There is nobody to import yet.' }, { status: 400 });
    }
    const outcome = await importEmployees(shop, admin, actor, result.rows, {
      createMissingCustomers: createMissing,
      fileName,
      emailNewPeople: form.get('emailNew') === 'on',
    });
    return data<Result>({ step: 'done', outcome, fileName });
  }

  const plan = new Map(
    (await planImport(shop, admin, result.rows, { createMissingCustomers: createMissing })).map((row) => [
      row.line,
      row,
    ]),
  );
  const lines: CheckLine[] = result.lines.map((line) => {
    const planned = plan.get(line.line);
    const fix = line.problems.length > 0;
    const groupName = groups.find((group) => group.name.toLowerCase() === line.group.trim().toLowerCase())?.name;
    return {
      line: line.line,
      state: fix ? 'fix' : planned ? STATE_OF[planned.kind] : 'same',
      name: [line.firstName, line.lastName].filter(Boolean).join(' ') || line.email || `Line ${String(line.line)}`,
      email: line.email,
      group: planned?.fromGroup ? `${planned.fromGroup} → ${groupName ?? line.group}` : (groupName ?? line.group),
      firstName: line.firstName,
      lastName: line.lastName,
      note: fix ? line.problems.map((problem) => problem.message).join('. ') : (planned?.note ?? ''),
      problems: line.problems,
    };
  });
  const counts = { new: 0, update: 0, fix: 0, same: 0 } satisfies Record<LineState, number>;
  for (const line of lines) counts[line.state]++;
  // Rows that need fixing go first, so they are the first thing seen.
  lines.sort((a, b) => Number(b.state === 'fix') - Number(a.state === 'fix') || a.line - b.line);

  return data<Result>({
    step: 'check',
    csv,
    fileName,
    sizeKb: Math.max(1, Math.round(csv.length / 1024)),
    createMissing,
    fixes: [...fixes].flatMap(([line, values]) =>
      Object.entries(values).map(([column, value]): [string, string] => [`fix.${String(line)}.${column}`, value]),
    ),
    lines: lines.slice(0, 500),
    counts,
    fileProblems,
    warnings: result.warnings.slice(0, 20),
    importable: counts.new + counts.update,
  });
};

function Steps({ current }: { current: number }) {
  return (
    <ol className="steps" aria-label="Steps">
      {['Upload', 'Check', 'Done'].map((name, index) => {
        const step = index + 1;
        const state = step < current ? 'done' : step === current ? 'now' : '';
        return (
          <li key={name} className={state} aria-current={step === current ? 'step' : undefined}>
            <span className="steps__mark">
              {step < current ? <Icon name="check" size={13} className="c-white" /> : step}
            </span>
            {name}
          </li>
        );
      })}
    </ol>
  );
}

const STATE_CHIP: Record<LineState, React.ReactNode> = {
  new: <Chip tone="info">New</Chip>,
  update: <Chip tone="teal">Update</Chip>,
  fix: <Chip tone="bad">Fix this</Chip>,
  same: <Chip>No change</Chip>,
};

const SHOWN = 8;

/** "Today, 9:12" reads "today, 9:12" mid-sentence; dates stay as they are. */
function softDay(text: string): string {
  return /^(Today|Yesterday)/.test(text) ? text.charAt(0).toLowerCase() + text.slice(1) : `on ${text}`;
}

export default function ImportEmployees() {
  const { groups, recent } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const navigation = useNavigation();
  const busy = navigation.state !== 'idle';
  const [params] = useSearchParams();
  const [tab, setTab] = useState<'all' | LineState>('all');
  const [showAll, setShowAll] = useState(false);
  const [mode, setMode] = useState(params.get('add') === 'one' ? 'one' : 'file');
  const [chosen, setChosen] = useState('');

  useEffect(() => {
    if (result?.step === 'undone') showToast(result.toast, { isError: result.isError ?? false });
  }, [result]);

  const step = result?.step === 'check' ? 2 : result?.step === 'done' ? 3 : 1;
  // The page changes step from the action's answer; this says what happened for screen readers.
  const announcement =
    result?.step === 'check'
      ? `Check: ${String(result.counts.new)} new, ${plural(result.counts.update, 'update')}, ${String(result.counts.fix)} to fix`
      : result?.step === 'done'
        ? `Imported ${result.fileName}: ${String(result.outcome.created)} new, ${plural(result.outcome.updated, 'update')}`
        : result?.step === 'error'
          ? result.message
          : '';
  const undoBanner =
    recent && step !== 2 ? (
      <section className="card pad note-info inline g12" style={{ flexWrap: 'wrap' }}>
        <Icon name="undo" size={16} className="c-info" />
        <span className="grow">
          <strong>{recent.fileName}</strong> was imported {softDay(recent.when)} ({recent.created} new,{' '}
          {plural(recent.updated, 'update')}). You can undo it until {softDay(recent.until)}.
        </span>
        <Form
          method="post"
          onSubmit={(event) => {
            if (!window.confirm('Undo the whole import? People it added lose access and changed people go back.'))
              event.preventDefault();
          }}
        >
          <input type="hidden" name="batchId" value={recent.id} />
          <button type="submit" name="intent" value="undo" className="btn" disabled={busy}>
            Undo import
          </button>
        </Form>
      </section>
    ) : null;

  return (
    <div className="page">
      <p className="sr-only" role="status">
        {announcement}
      </p>
      <PageHeader
        back={{ to: '/app/employees', label: 'Employees' }}
        title={mode === 'one' && step === 1 ? 'Add employee' : 'Import employees'}
        subtitle={
          mode === 'one' && step === 1
            ? 'Add one person to a group. Nothing changes until you confirm.'
            : 'Add or update many people from a spreadsheet. Nothing changes until you confirm.'
        }
        actions={
          <DownloadButton className="btn g" href="/app/employees/template" filename="employees-template.csv">
            <Icon name="download" size={15} />
            Template CSV
          </DownloadButton>
        }
      />
      <Steps current={step} />

      {result?.step === 'done' ? (
        <>
          <section className="card pad stack g12">
            <div className="inline g10">
              <Icon name="checkc" size={20} className="c-ok" />
              <h2 className="h2">
                Imported {result.fileName}: {result.outcome.created} new, {plural(result.outcome.updated, 'update')}
              </h2>
            </div>
            <p className="mut">
              {plural(result.outcome.customersLinked, 'person', 'people')} linked to an existing store account,{' '}
              {plural(result.outcome.customersCreated, 'store account')} created,{' '}
              {plural(result.outcome.withoutCustomer, 'person', 'people')} waiting to sign up.
              {result.outcome.emailsQueued ? ` ${plural(result.outcome.emailsQueued, 'welcome email')} sent.` : ''}
            </p>
            {result.outcome.failed.length > 0 ? (
              <div className="note-bad pad16" style={{ borderRadius: 8 }}>
                <strong>{plural(result.outcome.failed.length, 'row')} skipped</strong>
                <ul style={{ margin: '6px 0 0 18px' }}>
                  {result.outcome.failed.map((failure) => (
                    <li key={failure.line}>
                      Line {failure.line} ({failure.email}): {failure.message}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            <div className="inline g8">
              <Link to="/app/employees" className="btn p">
                See employees
              </Link>
              <Link to="/app/employees/import" className="btn" reloadDocument>
                Import another file
              </Link>
            </div>
          </section>
          {undoBanner}
        </>
      ) : result?.step === 'check' ? (
        <Form method="post" className="stack g16" key={result.csv + JSON.stringify(result.counts)}>
          <textarea name="csv" defaultValue={result.csv} hidden readOnly />
          <input type="hidden" name="fileName" value={result.fileName} />
          {result.createMissing ? <input type="hidden" name="createMissing" value="on" /> : null}
          {/* Earlier fixes first: an input still shown for the same field comes later and wins. */}
          {result.fixes.map(([name, value]) => (
            <input key={name} type="hidden" name={name} value={value} />
          ))}

          <div className="stat-cards">
            <div className="card pad16">
              <div className="sm mut">Rows in file</div>
              <div className="stat-figure num">{result.lines.length}</div>
              <div className="sm mut">
                {result.fileName}
                {result.fileName === 'one person' ? '' : ` · ${String(result.sizeKb)} KB`}
              </div>
            </div>
            <div className="card pad16">
              <div className="sm strong c-info">New people</div>
              <div className="stat-figure num">{result.counts.new}</div>
              <div className="sm mut">get the tag and an allowance</div>
            </div>
            <div className="card pad16">
              <div className="sm strong c-teal">Updates</div>
              <div className="stat-figure num">{result.counts.update}</div>
              <div className="sm mut">group or name changes</div>
            </div>
            <div className={result.counts.fix ? 'card pad16 bad-ring' : 'card pad16'}>
              <div className={result.counts.fix ? 'sm strong c-bad' : 'sm strong'}>Need fixing</div>
              <div className="stat-figure num">{result.counts.fix}</div>
              <div className="sm mut">skipped unless fixed</div>
            </div>
          </div>

          {result.warnings.length > 0 ? (
            <section className="card pad16 note-info sm">
              {result.warnings.map((warning) => warning.message).join('. ')}.
            </section>
          ) : null}

          <section className="card clip">
            <nav className="tabs" aria-label="Show">
              {(
                [
                  ['all', 'All', result.lines.length],
                  ['new', 'New', result.counts.new],
                  ['update', 'Updates', result.counts.update],
                  ['fix', 'Need fixing', result.counts.fix],
                  ['same', 'No change', result.counts.same],
                ] as const
              ).map(([key, label, count]) => (
                <button
                  key={key}
                  type="button"
                  className={tab === key ? 'tab on' : 'tab'}
                  aria-pressed={tab === key}
                  onClick={() => {
                    setTab(key);
                  }}
                >
                  {label} <span className="num mut">{count}</span>
                </button>
              ))}
            </nav>
            <div className="tbl-wrap">
              <table className="tbl">
                <thead>
                  <tr>
                    <th>Result</th>
                    <th>Name</th>
                    <th>Email</th>
                    <th>Group</th>
                    <th>What will happen</th>
                  </tr>
                </thead>
                <tbody>
                  {result.lines
                    .filter((line) => tab === 'all' || line.state === tab)
                    .map((line, index) => (
                      <tr
                        key={line.line}
                        className={line.state === 'fix' ? 'bad-row' : undefined}
                        hidden={!showAll && index >= SHOWN && line.state !== 'fix'}
                      >
                        <td>{STATE_CHIP[line.state]}</td>
                        <td className="strong">{line.name}</td>
                        <td className="sm">
                          {line.state === 'fix' && line.problems.some((problem) => problem.column === 'email') ? (
                            <input
                              className="input sm"
                              name={`fix.${String(line.line)}.email`}
                              defaultValue={line.email}
                              aria-label={`Email on line ${String(line.line)}`}
                            />
                          ) : (
                            line.email
                          )}
                        </td>
                        <td>
                          {line.state === 'fix' && line.problems.some((problem) => problem.column === 'group') ? (
                            <select
                              className="input sm"
                              name={`fix.${String(line.line)}.group`}
                              defaultValue=""
                              aria-label={`Group on line ${String(line.line)}`}
                            >
                              <option value="" disabled>
                                {line.group || 'Choose a group'}
                              </option>
                              {groups.map((group) => (
                                <option key={group.id} value={group.name}>
                                  {group.name}
                                </option>
                              ))}
                            </select>
                          ) : (
                            line.group
                          )}
                        </td>
                        <td className={line.state === 'fix' ? 'sm bad-text' : 'sm mut'}>
                          {line.note}
                          {line.state === 'fix' ? '. Fix it in the file or here.' : ''}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
            {!showAll && result.lines.filter((line) => tab === 'all' || line.state === tab).length > SHOWN ? (
              <div className="pad16 sm mut" style={{ paddingTop: 10, paddingBottom: 10 }}>
                Showing {SHOWN} of {result.lines.filter((line) => tab === 'all' || line.state === tab).length} ·{' '}
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => {
                    setShowAll(true);
                  }}
                >
                  Show all
                </button>
              </div>
            ) : null}
          </section>

          <section className="card pad inline g16" style={{ flexWrap: 'wrap' }}>
            <label className="inline g8 grow" style={{ flex: '1 1 300px' }}>
              <input type="checkbox" className="check" name="emailNew" defaultChecked />
              Email new people a link to the staff store
            </label>
            <span className="sm mut inline g4">
              <Icon name="undo" size={13} className="c-muted" />
              You can undo the whole import for 24 hours.
            </span>
            {result.counts.fix > 0 ? (
              <button type="submit" name="intent" value="check" className="btn" disabled={busy}>
                Check again
              </button>
            ) : (
              <Link to="/app/employees/import" className="btn" reloadDocument>
                Back
              </Link>
            )}
            <button
              type="submit"
              name="intent"
              value="import"
              className="btn p"
              disabled={busy || result.importable === 0}
            >
              {result.importable === 0
                ? 'Nothing to import'
                : `Import ${plural(result.importable, 'person', 'people')}`}
            </button>
          </section>
        </Form>
      ) : (
        <>
          {result?.step === 'error' ? (
            <section className="card pad note-bad">
              <strong>Nothing was imported.</strong> {result.message}
              {result.problems?.length ? (
                <ul style={{ margin: '6px 0 0 18px' }}>
                  {result.problems.map((problem, index) => (
                    <li key={index}>
                      {problem.line > 0 ? `Line ${String(problem.line)}: ` : ''}
                      {problem.message}
                    </li>
                  ))}
                </ul>
              ) : null}
            </section>
          ) : null}
          {undoBanner}
          <Form method="post" encType="multipart/form-data" className="card pad stack g16">
            <div>
              <Segmented
                name="mode"
                label="How to add people"
                value={mode}
                onChange={setMode}
                options={[
                  { value: 'file', label: 'From a spreadsheet' },
                  { value: 'one', label: 'One person' },
                ]}
              />
            </div>
            {groups.length === 0 ? (
              <p>
                Create a group first: <Link to="/app/groups/new">add a group</Link>. People are always added to one.
              </p>
            ) : mode === 'one' ? (
              <div className="grid-2">
                <Field label="Email" name="one.email" type="email" required autoComplete="off" />
                <SelectField label="Group" name="one.group" defaultValue={groups[0]?.name}>
                  {groups.map((group) => (
                    <option key={group.id} value={group.name}>
                      {group.name}
                    </option>
                  ))}
                </SelectField>
                <Field label="First name" name="one.first_name" autoComplete="off" />
                <Field label="Last name" name="one.last_name" autoComplete="off" />
              </div>
            ) : (
              <>
                <p>
                  A CSV file with the columns <strong>email</strong> and <strong>group</strong>, and if you have them
                  first_name, last_name and customer_id. The group column takes a group name:{' '}
                  {groups.map((group) => group.name).join(', ')}.
                </p>
                <label className="drop">
                  <Icon name="upload" size={20} className="c-muted" />
                  {chosen ? (
                    <span>
                      <span className="file-name">{chosen}</span> · choose another
                    </span>
                  ) : (
                    <span>
                      <strong>Choose a CSV file</strong> or drop it here
                    </span>
                  )}
                  <input
                    type="file"
                    name="file"
                    accept=".csv,text/csv"
                    onChange={(event) => {
                      setChosen(event.currentTarget.files?.[0]?.name ?? '');
                    }}
                  />
                </label>
                <label className="field">
                  <span>Or paste the rows</span>
                  <textarea
                    className="input"
                    name="csv"
                    rows={4}
                    placeholder={'email,first_name,last_name,group\nsam.lee@example.com,Sam,Lee,Staff'}
                  />
                </label>
              </>
            )}
            <label className="inline g8">
              <input type="checkbox" className="check" name="createMissing" defaultChecked />
              Create a store account for emails that don&apos;t have one yet
            </label>
            <p className="hint" style={{ marginTop: -8 }}>
              Otherwise they are saved here and linked when they sign up with the same email.
            </p>
            <div className="inline g8" style={{ justifyContent: 'flex-end' }}>
              <Link to="/app/employees" className="btn">
                Cancel
              </Link>
              <button
                type="submit"
                name="intent"
                value="check"
                className="btn p"
                disabled={busy || groups.length === 0}
              >
                {busy && navigation.formData?.get('intent') === 'check' ? 'Checking…' : 'Check'}
              </button>
            </div>
          </Form>
        </>
      )}
    </div>
  );
}
