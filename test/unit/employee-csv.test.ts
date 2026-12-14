import { describe, expect, it } from 'vitest';
import { CsvSyntaxError, MAX_IMPORT_ROWS, parseCsv, validateEmployeeCsv } from '../../app/lib/employee-csv';

const groups = [
  { id: 'g-staff', name: 'Staff', customerTag: 'staff' },
  { id: 'g-gold', name: 'B2B Gold', customerTag: 'b2b-gold' },
];

describe('parseCsv', () => {
  it('reads quoted fields with commas, quotes and line breaks', () => {
    const records = parseCsv('a,b,c\n"Smith, Jo","say ""hi""","two\nlines"\n');
    expect(records).toEqual([
      { line: 1, fields: ['a', 'b', 'c'] },
      { line: 2, fields: ['Smith, Jo', 'say "hi"', 'two\nlines'] },
    ]);
  });

  it('accepts CRLF, a byte order mark and blank lines', () => {
    const records = parseCsv('﻿email,group\r\n\r\nana@example.com,Staff\r\n');
    expect(records).toEqual([
      { line: 1, fields: ['email', 'group'] },
      { line: 3, fields: ['ana@example.com', 'Staff'] },
    ]);
  });

  it('keeps empty trailing fields and trims unquoted ones', () => {
    expect(parseCsv(' a , b ,\n')[0]?.fields).toEqual(['a', 'b', '']);
    expect(parseCsv('"  padded  " ,x')[0]?.fields).toEqual(['  padded  ', 'x']);
  });

  it('reports broken quoting with the line', () => {
    expect(() => parseCsv('a,b\n"open,c\n')).toThrow(CsvSyntaxError);
    expect(() => parseCsv('a,b\n"x"y,c\n')).toThrow(/closing quote/);
    const thrown = (() => {
      try {
        parseCsv('a\nb\n"never closed');
        return null;
      } catch (error) {
        return error;
      }
    })();
    expect(thrown).toBeInstanceOf(CsvSyntaxError);
    expect((thrown as CsvSyntaxError).line).toBe(3);
  });
});

describe('validateEmployeeCsv', () => {
  it('turns a clean file into rows, matching groups by name or tag', () => {
    const result = validateEmployeeCsv(
      'Email,First Name,Last Name,Group,Customer ID\n' +
        'Ana@Example.com,Ana,Silva,Staff,\n' +
        'li@example.com,Li,Wei,b2b-gold,gid://shopify/Customer/7001\n' +
        'sam@example.com,,,staff,7002\n',
      groups,
    );
    expect(result.errors).toEqual([]);
    expect(result.rows).toEqual([
      {
        line: 2,
        email: 'ana@example.com',
        firstName: 'Ana',
        lastName: 'Silva',
        groupId: 'g-staff',
        groupName: 'Staff',
        customerId: null,
      },
      {
        line: 3,
        email: 'li@example.com',
        firstName: 'Li',
        lastName: 'Wei',
        groupId: 'g-gold',
        groupName: 'B2B Gold',
        customerId: 'gid://shopify/Customer/7001',
      },
      {
        line: 4,
        email: 'sam@example.com',
        firstName: null,
        lastName: null,
        groupId: 'g-staff',
        groupName: 'Staff',
        customerId: 'gid://shopify/Customer/7002',
      },
    ]);
  });

  it('reports every bad row against its line and column', () => {
    const result = validateEmployeeCsv(
      'email,group,customer_id\n' +
        ',Staff,\n' +
        'not-an-email,Staff,\n' +
        'ana@example.com,Interns,\n' +
        'li@example.com,,\n' +
        'sam@example.com,Staff,abc\n' +
        'ok@example.com,Staff,\n' +
        'OK@example.com,Staff,\n',
      groups,
    );
    expect(result.rows.map((row) => row.email)).toEqual(['ok@example.com']);
    expect(result.errors).toEqual([
      { line: 2, column: 'email', message: 'Email is missing' },
      { line: 3, column: 'email', message: '"not-an-email" is not an email address' },
      { line: 4, column: 'group', message: 'No group is called "Interns"' },
      { line: 5, column: 'group', message: 'Group is missing' },
      { line: 6, column: 'customer_id', message: '"abc" is not a Shopify customer ID' },
      { line: 8, column: 'email', message: 'ok@example.com is already on line 7' },
    ]);
  });

  it('catches the same customer ID twice', () => {
    const result = validateEmployeeCsv(
      'email,group,customer_id\na@x.io,Staff,5\nb@x.io,Staff,gid://shopify/Customer/5\n',
      groups,
    );
    expect(result.errors).toEqual([{ line: 3, column: 'customer_id', message: 'Customer ID is already on line 2' }]);
  });

  it('needs the email and group columns, and warns about unknown ones', () => {
    expect(validateEmployeeCsv('name,department\nAna,HR\n', groups).errors.map((e) => e.message)).toEqual([
      'Missing column "email"',
      'Missing column "group"',
    ]);
    const result = validateEmployeeCsv('email,group,department\na@x.io,Staff,HR\n', groups);
    expect(result.rows).toHaveLength(1);
    expect(result.warnings).toEqual([
      { line: 1, column: 'department', message: 'Column "department" is not used and will be ignored' },
    ]);
  });

  it('rejects duplicate headers, extra fields, empty files and broken quotes', () => {
    expect(validateEmployeeCsv('email,email,group\n', groups).errors[0]?.message).toBe('Column "email" appears twice');
    expect(validateEmployeeCsv('email,group\na@x.io,Staff,extra\n', groups).errors[0]?.message).toBe(
      'Has 3 fields but the header has 2',
    );
    expect(validateEmployeeCsv('', groups).errors[0]?.message).toBe('The file is empty');
    expect(validateEmployeeCsv('email,group\n', groups).errors[0]?.message).toBe('The file has no employees');
    expect(validateEmployeeCsv('email,group\n"a@x.io,Staff\n', groups).errors[0]).toEqual({
      line: 2,
      message: 'A quoted field is never closed',
    });
  });

  it('limits the size of one import', () => {
    const many = 'email,group\n' + Array.from({ length: MAX_IMPORT_ROWS + 1 }, (_, i) => `e${i}@x.io,Staff`).join('\n');
    expect(validateEmployeeCsv(many, groups).errors[0]?.message).toMatch(/at most 5000/);
    expect(validateEmployeeCsv('x'.repeat(1_000_001), groups).errors[0]?.message).toMatch(/larger than 1 MB/);
  });
});
