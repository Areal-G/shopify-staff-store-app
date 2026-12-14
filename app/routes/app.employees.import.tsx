import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import { data, Form, useActionData, useLoaderData, useNavigation } from 'react-router';
import { DownloadButton } from '../components/DownloadButton';
import { plural } from '../lib/format';
import { MAX_IMPORT_BYTES, validateEmployeeCsv, type CsvProblem, type EmployeeRow } from '../lib/employee-csv';
import { requireAdmin } from '../services/context.server';
import { importEmployees, type ImportOutcome } from '../services/employees.server';
import { listGroups } from '../services/groups.server';

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { shop } = await requireAdmin(request);
  const groups = await listGroups(shop.domain);
  return { groups: groups.map((group) => ({ name: group.name, tag: group.customerTag })) };
};

type Result =
  | { step: 'preview'; csv: string; rows: EmployeeRow[]; total: number; errors: CsvProblem[]; warnings: CsvProblem[] }
  | { step: 'done'; outcome: ImportOutcome }
  | { step: 'error'; message: string };

const PREVIEW_ROWS = 50;

async function readCsv(form: FormData): Promise<string | { error: string }> {
  const file = form.get('file');
  if (file instanceof File && file.size > 0) {
    if (file.size > MAX_IMPORT_BYTES) return { error: 'The file is larger than 1 MB. Split it into smaller files.' };
    return file.text();
  }
  const pasted = form.get('csv');
  if (typeof pasted === 'string' && pasted.trim()) {
    if (pasted.length > MAX_IMPORT_BYTES)
      return { error: 'The text is larger than 1 MB. Split it into smaller parts.' };
    return pasted;
  }
  return { error: 'Choose a CSV file or paste the rows.' };
}

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, admin, actor } = await requireAdmin(request);
  const form = await request.formData();
  const csv = await readCsv(form);
  if (typeof csv !== 'string') return data<Result>({ step: 'error', message: csv.error }, { status: 400 });
  const groups = await listGroups(shop.domain);
  const result = validateEmployeeCsv(csv, groups);

  if (form.get('intent') === 'import') {
    if (result.errors.length > 0) {
      return data<Result>(
        { step: 'error', message: 'The file changed and has problems now. Check it again.' },
        { status: 400 },
      );
    }
    const outcome = await importEmployees(shop, admin, actor, result.rows, {
      createMissingCustomers: form.get('createMissing') === 'on',
    });
    return data<Result>({ step: 'done', outcome });
  }

  return data<Result>({
    step: 'preview',
    csv,
    rows: result.rows.slice(0, PREVIEW_ROWS),
    total: result.rows.length,
    errors: result.errors.slice(0, 100),
    warnings: result.warnings.slice(0, 20),
  });
};

function Problems({ problems, tone }: { problems: CsvProblem[]; tone: 'critical' | 'warning' }) {
  return (
    <s-banner
      tone={tone}
      heading={tone === 'critical' ? `${plural(problems.length, 'problem')} to fix first` : 'Worth knowing'}
    >
      <s-unordered-list>
        {problems.map((problem, index) => (
          <s-list-item key={`${String(problem.line)}-${String(index)}`}>
            {/* Line 0 is the file as a whole (too large, too many rows). */}
            {problem.line > 0 ? `Line ${String(problem.line)}${problem.column ? `, ${problem.column}` : ''}: ` : ''}
            {problem.message}
          </s-list-item>
        ))}
      </s-unordered-list>
    </s-banner>
  );
}

export default function ImportEmployees() {
  const { groups } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const busy = useNavigation().state !== 'idle';

  return (
    <s-page heading="Import employees" inlineSize="base">
      <s-link slot="breadcrumb-actions" href="/app/employees">
        Employees
      </s-link>

      {result?.step === 'done' && (
        <s-banner
          tone={result.outcome.failed.length ? 'warning' : 'success'}
          heading={`Imported: ${String(result.outcome.created)} new, ${String(result.outcome.updated)} updated, ${String(result.outcome.unchanged)} unchanged`}
        >
          <s-stack gap="small">
            <s-paragraph>
              {result.outcome.customersLinked} linked to existing Shopify customers,{' '}
              {plural(result.outcome.customersCreated, 'Shopify customer')} created, {result.outcome.withoutCustomer}{' '}
              waiting for an account.
            </s-paragraph>
            {result.outcome.failed.length > 0 && (
              <s-unordered-list>
                {result.outcome.failed.map((failure) => (
                  <s-list-item key={failure.line}>
                    Line {failure.line} ({failure.email}): {failure.message}
                  </s-list-item>
                ))}
              </s-unordered-list>
            )}
            <s-link href="/app/employees">See employees</s-link>
          </s-stack>
        </s-banner>
      )}
      {result?.step === 'error' && (
        <s-banner tone="critical" heading="Nothing was imported">
          <s-paragraph>{result.message}</s-paragraph>
        </s-banner>
      )}

      {result?.step === 'preview' ? (
        <>
          {result.errors.length > 0 && <Problems problems={result.errors} tone="critical" />}
          {result.warnings.length > 0 && <Problems problems={result.warnings} tone="warning" />}
          <s-section
            heading={
              result.errors.length
                ? `${plural(result.total, 'row')} without problems`
                : `${plural(result.total, 'employee')} ready to import`
            }
            padding="none"
          >
            <s-table>
              <s-table-header-row>
                <s-table-header listSlot="primary">Email</s-table-header>
                <s-table-header>Name</s-table-header>
                <s-table-header>Group</s-table-header>
                <s-table-header>Line</s-table-header>
              </s-table-header-row>
              <s-table-body>
                {result.rows.map((row) => (
                  <s-table-row key={row.line}>
                    <s-table-cell>{row.email}</s-table-cell>
                    <s-table-cell>{[row.firstName, row.lastName].filter(Boolean).join(' ') || '—'}</s-table-cell>
                    <s-table-cell>{row.groupName}</s-table-cell>
                    <s-table-cell>{row.line}</s-table-cell>
                  </s-table-row>
                ))}
              </s-table-body>
            </s-table>
            {result.total > result.rows.length && (
              <s-box padding="base">
                <s-text color="subdued">
                  Showing the first {result.rows.length} of {result.total}.
                </s-text>
              </s-box>
            )}
          </s-section>
          <Form method="post">
            <input type="hidden" name="intent" value="import" />
            <textarea name="csv" defaultValue={result.csv} hidden readOnly />
            <s-section>
              <s-stack gap="base">
                <s-checkbox
                  label="Create Shopify customers for emails that have no account yet"
                  name="createMissing"
                  value="on"
                  details="Otherwise they are saved here and linked when they sign up with the same email."
                />
                <s-stack direction="inline" gap="base">
                  <s-button href="/app/employees/import">Choose another file</s-button>
                  <s-button
                    type="submit"
                    variant="primary"
                    disabled={result.errors.length > 0 || result.total === 0 || undefined}
                    loading={busy || undefined}
                  >
                    Import {plural(result.total, 'employee')}
                  </s-button>
                </s-stack>
              </s-stack>
            </s-section>
          </Form>
        </>
      ) : (
        <Form method="post" encType="multipart/form-data">
          <input type="hidden" name="intent" value="preview" />
          <s-section heading="1. Choose the file">
            <s-stack gap="base">
              <s-paragraph>
                A CSV file with the columns <s-text type="strong">email</s-text> and{' '}
                <s-text type="strong">group</s-text>, and optionally first_name, last_name and customer_id. Nothing is
                saved until you have checked the preview.{' '}
              </s-paragraph>
              <s-box>
                <DownloadButton href="/app/employees/template" filename="employees-template.csv">
                  Download a template
                </DownloadButton>
              </s-box>
              <label className="file-picker">
                <span>CSV file</span>
                <input type="file" name="file" accept=".csv,text/csv" />
              </label>
              <s-text-area
                label="Or paste the rows"
                name="csv"
                rows={5}
                placeholder={'email,first_name,last_name,group\nsam.lee@example.com,Sam,Lee,Staff'}
              />
            </s-stack>
          </s-section>
          <s-section heading="Groups you can use">
            {groups.length === 0 ? (
              <s-paragraph>
                Create a group first: <s-link href="/app/groups/new">add a group</s-link>.
              </s-paragraph>
            ) : (
              <s-paragraph>
                The group column takes a group name or its tag:{' '}
                {groups.map((group) => `${group.name} (${group.tag})`).join(', ')}.
              </s-paragraph>
            )}
          </s-section>
          <s-stack direction="inline" justifyContent="end">
            <s-button type="submit" variant="primary" loading={busy || undefined}>
              Check the file
            </s-button>
          </s-stack>
        </Form>
      )}
    </s-page>
  );
}
