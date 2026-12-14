// Reads an employee list exported from HR tools or a spreadsheet:
//
//   email,first_name,last_name,group,customer_id
//   ana@example.com,Ana,Silva,Staff,
//
// Every problem is reported against its line so the admin can fix the file in one go.

export const CSV_COLUMNS = ['email', 'first_name', 'last_name', 'group', 'customer_id'] as const;
const REQUIRED_COLUMNS = ['email', 'group'] as const;

export const MAX_IMPORT_ROWS = 5000;
export const MAX_IMPORT_BYTES = 1_000_000;

export class CsvSyntaxError extends Error {
  constructor(
    message: string,
    readonly line: number,
  ) {
    super(message);
    this.name = 'CsvSyntaxError';
  }
}

export interface CsvRecord {
  /** 1-based line where the record starts in the file. */
  line: number;
  fields: string[];
}

/**
 * RFC 4180: comma separated, fields in double quotes may hold commas, quotes ("") and line breaks.
 * Accepts LF or CRLF, strips a UTF-8 byte order mark (Excel adds one), skips blank lines.
 */
export function parseCsv(text: string): CsvRecord[] {
  const input = text.startsWith('﻿') ? text.slice(1) : text;
  const records: CsvRecord[] = [];
  let fields: string[] = [];
  let field = '';
  let inQuotes = false;
  let fieldWasQuoted = false;
  let line = 1;
  let recordLine = 1;

  const endField = () => {
    fields.push(fieldWasQuoted ? field : field.trim());
    field = '';
    fieldWasQuoted = false;
  };
  const endRecord = () => {
    endField();
    if (fields.length > 1 || fields[0] !== '') records.push({ line: recordLine, fields });
    fields = [];
  };

  for (let i = 0; i < input.length; i++) {
    const char = input.charAt(i);
    if (inQuotes) {
      if (char === '"') {
        if (input.charAt(i + 1) === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        if (char === '\n') line++;
        field += char;
      }
      continue;
    }
    if (char === '"') {
      if (field.trim() !== '') throw new CsvSyntaxError('A quote can only start a field', line);
      field = '';
      inQuotes = true;
      fieldWasQuoted = true;
    } else if (char === ',') {
      endField();
    } else if (char === '\r' && input.charAt(i + 1) === '\n') {
      // Handled with the \n.
    } else if (char === '\n' || char === '\r') {
      endRecord();
      line++;
      recordLine = line;
    } else {
      if (fieldWasQuoted) {
        if (char.trim() !== '')
          throw new CsvSyntaxError('Text after a closing quote; wrap the whole field in quotes', line);
        continue;
      }
      field += char;
    }
  }
  if (inQuotes) throw new CsvSyntaxError('A quoted field is never closed', recordLine);
  endRecord();
  return records;
}

export interface GroupRef {
  id: string;
  name: string;
  customerTag: string;
}

export interface EmployeeRow {
  line: number;
  email: string;
  firstName: string | null;
  lastName: string | null;
  groupId: string;
  groupName: string;
  customerId: string | null;
}

export interface CsvProblem {
  line: number;
  column?: string;
  message: string;
}

/** Every row of the file as written, with its problems: what the Check step lists and lets you fix. */
export interface CsvLine {
  line: number;
  email: string;
  firstName: string;
  lastName: string;
  group: string;
  customerId: string;
  problems: CsvProblem[];
}

export interface CsvImportResult {
  rows: EmployeeRow[];
  errors: CsvProblem[];
  warnings: CsvProblem[];
  lines: CsvLine[];
}

/** Corrections typed on the Check step, by file line. They replace what the file says. */
export type CsvFixes = ReadonlyMap<number, Partial<Record<'email' | 'group' | 'first_name' | 'last_name', string>>>;

// Deliberately simple: one @, something before it, a dot in the domain, no spaces.
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CUSTOMER_ID = /^(?:gid:\/\/shopify\/Customer\/)?(\d{1,20})$/;

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function validateEmployeeCsv(
  text: string,
  groups: readonly GroupRef[],
  fixes: CsvFixes = new Map(),
): CsvImportResult {
  const errors: CsvProblem[] = [];
  const warnings: CsvProblem[] = [];
  const rows: EmployeeRow[] = [];
  const lines: CsvLine[] = [];

  if (text.length > MAX_IMPORT_BYTES) {
    return {
      rows,
      warnings,
      lines,
      errors: [{ line: 0, message: 'The file is larger than 1 MB; split it into smaller files' }],
    };
  }

  let records: CsvRecord[];
  try {
    records = parseCsv(text);
  } catch (error) {
    if (error instanceof CsvSyntaxError)
      return { rows, warnings, lines, errors: [{ line: error.line, message: error.message }] };
    throw error;
  }

  const [header, ...body] = records;
  if (!header) return { rows, warnings, lines, errors: [{ line: 1, message: 'The file is empty' }] };

  const columns = header.fields.map((name) =>
    name
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, '_'),
  );
  const index = new Map<string, number>();
  columns.forEach((name, position) => {
    if (index.has(name)) errors.push({ line: header.line, column: name, message: `Column "${name}" appears twice` });
    index.set(name, position);
  });
  for (const required of REQUIRED_COLUMNS) {
    if (!index.has(required))
      errors.push({ line: header.line, column: required, message: `Missing column "${required}"` });
  }
  for (const name of columns) {
    if (!(CSV_COLUMNS as readonly string[]).includes(name)) {
      warnings.push({ line: header.line, column: name, message: `Column "${name}" is not used and will be ignored` });
    }
  }
  if (errors.length > 0) return { rows, warnings, errors, lines };

  if (body.length === 0)
    return { rows, warnings, lines, errors: [{ line: header.line, message: 'The file has no employees' }] };
  if (body.length > MAX_IMPORT_ROWS) {
    return {
      rows,
      warnings,
      lines,
      errors: [{ line: 0, message: `The file has ${body.length} rows; import at most ${MAX_IMPORT_ROWS} at a time` }],
    };
  }

  const groupsByKey = new Map<string, GroupRef>();
  for (const group of groups) {
    groupsByKey.set(group.name.trim().toLowerCase(), group);
    groupsByKey.set(group.customerTag.trim().toLowerCase(), group);
  }
  const read = (record: CsvRecord, column: string) => {
    const fixed = fixes.get(record.line)?.[column as 'email'];
    if (fixed !== undefined) return fixed.trim();
    const position = index.get(column);
    return position === undefined ? '' : (record.fields[position] ?? '').trim();
  };
  const firstLineByEmail = new Map<string, number>();
  const firstLineByCustomer = new Map<string, number>();

  for (const record of body) {
    const problems: CsvProblem[] = [];
    if (record.fields.length > columns.length) {
      problems.push({
        line: record.line,
        message: `Has ${record.fields.length} fields but the header has ${columns.length}`,
      });
    }

    const email = normalizeEmail(read(record, 'email'));
    if (!email) problems.push({ line: record.line, column: 'email', message: 'Email is missing' });
    else if (email.length > 254 || !EMAIL.test(email)) {
      problems.push({ line: record.line, column: 'email', message: `"${email}" is not an email address` });
    } else {
      const seen = firstLineByEmail.get(email);
      if (seen !== undefined) {
        problems.push({ line: record.line, column: 'email', message: `${email} is already on line ${seen}` });
      } else firstLineByEmail.set(email, record.line);
    }

    const groupValue = read(record, 'group');
    const group = groupsByKey.get(groupValue.toLowerCase());
    if (!groupValue) problems.push({ line: record.line, column: 'group', message: 'Group is missing' });
    else if (!group) {
      problems.push({ line: record.line, column: 'group', message: `No group is called "${groupValue}"` });
    }

    let customerId: string | null = null;
    const customerValue = read(record, 'customer_id');
    if (customerValue) {
      const match = CUSTOMER_ID.exec(customerValue);
      if (!match) {
        problems.push({
          line: record.line,
          column: 'customer_id',
          message: `"${customerValue}" is not a Shopify customer ID`,
        });
      } else {
        customerId = `gid://shopify/Customer/${match[1] ?? ''}`;
        const seen = firstLineByCustomer.get(customerId);
        if (seen !== undefined) {
          problems.push({
            line: record.line,
            column: 'customer_id',
            message: `Customer ID is already on line ${seen}`,
          });
        } else firstLineByCustomer.set(customerId, record.line);
      }
    }

    const firstName = read(record, 'first_name').slice(0, 100) || null;
    const lastName = read(record, 'last_name').slice(0, 100) || null;
    lines.push({
      line: record.line,
      email,
      firstName: firstName ?? '',
      lastName: lastName ?? '',
      group: group?.name ?? groupValue,
      customerId: customerValue,
      problems,
    });

    if (problems.length > 0 || !group) {
      errors.push(...problems);
      continue;
    }
    rows.push({ line: record.line, email, firstName, lastName, groupId: group.id, groupName: group.name, customerId });
  }

  return { rows, errors, warnings, lines };
}
