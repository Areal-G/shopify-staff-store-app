import { describe, expect, it } from 'vitest';
import { readImportChanges, unchangedSince, type ImportedFields } from '../../app/lib/import-changes';

const fields: ImportedFields = {
  groupId: 'g1',
  status: 'ACTIVE',
  firstName: 'Ana',
  lastName: 'Silva',
  customerId: 'gid://shopify/Customer/7001',
};

const change = {
  employeeId: 'e1',
  created: false,
  before: { ...fields, groupId: 'g0', tags: ['staff'], joinedGroupAt: null },
  after: fields,
  customerId: 'gid://shopify/Customer/7001',
  tagsAdded: ['managers'],
  tagsRemoved: ['staff'],
  customerCreated: false,
};

describe('readImportChanges', () => {
  it('reads changes back as they were saved, with or without the later fields', () => {
    expect(readImportChanges([change])).toEqual([change]);
    const { after: _after, ...older } = change;
    expect(readImportChanges([older, { ...change, before: null, created: true, undone: true }])).toEqual([
      older,
      { ...change, before: null, created: true, undone: true },
    ]);
  });

  it('refuses anything else instead of half-applying it', () => {
    expect(readImportChanges(null)).toBeNull();
    expect(readImportChanges({})).toBeNull();
    expect(readImportChanges([{ ...change, employeeId: 5 }])).toBeNull();
    expect(readImportChanges([{ ...change, tagsAdded: 'staff' }])).toBeNull();
    expect(readImportChanges([{ ...change, before: { ...change.before, status: 'GONE' } }])).toBeNull();
    expect(readImportChanges([{ ...change, after: { ...fields, groupId: 3 } }])).toBeNull();
    expect(readImportChanges([{ ...change, undone: 'yes' }])).toBeNull();
  });
});

describe('unchangedSince', () => {
  it('compares what the import set, and trusts batches saved before it was recorded', () => {
    expect(unchangedSince(fields, { ...fields })).toBe(true);
    expect(unchangedSince(fields, { ...fields, groupId: 'g2' })).toBe(false);
    expect(unchangedSince(fields, { ...fields, status: 'REDACTED', firstName: null })).toBe(false);
    expect(unchangedSince(undefined, { ...fields, lastName: 'Other' })).toBe(true);
  });
});
