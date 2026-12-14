// What one CSV import changed for each person, stored as JSON on the ImportBatch so the import can be
// undone. Read back through readImportChanges: a batch written by another version, or edited by hand, is
// refused rather than half-applied.

export type EmployeeStatusValue = 'ACTIVE' | 'INACTIVE' | 'REDACTED';

/** The fields an import sets and an undo puts back. */
export interface ImportedFields {
  groupId: string | null;
  status: EmployeeStatusValue;
  firstName: string | null;
  lastName: string | null;
  customerId: string | null;
}

export interface ImportChange {
  employeeId: string;
  created: boolean;
  /** How the person was before the import; null for people it added. */
  before: (ImportedFields & { tags: string[]; joinedGroupAt: string | null }) | null;
  /** How the import left them: an undo leaves alone anyone who has changed since. Missing in older batches. */
  after?: ImportedFields;
  customerId: string | null;
  tagsAdded: string[];
  tagsRemoved: string[];
  customerCreated: boolean;
  /** Set once this row has been undone, so a retry after a failure only does the rest. */
  undone?: boolean;
}

type Json = unknown;

function isObject(value: Json): value is Record<string, Json> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const isText = (value: Json): value is string => typeof value === 'string';
const isTextOrNull = (value: Json): value is string | null => value === null || typeof value === 'string';
const isTexts = (value: Json): value is string[] => Array.isArray(value) && value.every(isText);
const isStatus = (value: Json): value is EmployeeStatusValue =>
  value === 'ACTIVE' || value === 'INACTIVE' || value === 'REDACTED';

function readFields(value: Json): ImportedFields | null {
  if (!isObject(value)) return null;
  const { groupId, status, firstName, lastName, customerId } = value;
  if (!isTextOrNull(groupId) || !isStatus(status) || !isTextOrNull(firstName) || !isTextOrNull(lastName)) return null;
  if (!isTextOrNull(customerId)) return null;
  return { groupId, status, firstName, lastName, customerId };
}

function readBefore(value: Json): ImportChange['before'] | undefined {
  if (value === null) return null;
  const fields = readFields(value);
  if (!fields || !isObject(value) || !isTexts(value.tags) || !isTextOrNull(value.joinedGroupAt)) return undefined;
  return { ...fields, tags: value.tags, joinedGroupAt: value.joinedGroupAt };
}

function readChange(value: Json): ImportChange | null {
  if (!isObject(value)) return null;
  const { employeeId, created, customerId, tagsAdded, tagsRemoved, customerCreated, undone } = value;
  if (!isText(employeeId) || typeof created !== 'boolean' || typeof customerCreated !== 'boolean') return null;
  if (!isTextOrNull(customerId) || !isTexts(tagsAdded) || !isTexts(tagsRemoved)) return null;
  if (undone !== undefined && typeof undone !== 'boolean') return null;
  const before = readBefore(value.before);
  if (before === undefined) return null;
  const after = value.after === undefined ? undefined : readFields(value.after);
  if (after === null) return null;
  return {
    employeeId,
    created,
    before,
    ...(after ? { after } : {}),
    customerId,
    tagsAdded,
    tagsRemoved,
    customerCreated,
    ...(undone ? { undone } : {}),
  };
}

/** Null when the stored value is not a list of changes this version understands. */
export function readImportChanges(value: Json): ImportChange[] | null {
  if (!Array.isArray(value)) return null;
  const changes: ImportChange[] = [];
  for (const item of value) {
    const change = readChange(item);
    if (!change) return null;
    changes.push(change);
  }
  return changes;
}

/** Whether the person still looks the way the import left them (tags are left out: Shopify echoes them). */
export function unchangedSince(after: ImportedFields | undefined, now: ImportedFields): boolean {
  if (!after) return true;
  return (
    after.groupId === now.groupId &&
    after.status === now.status &&
    after.firstName === now.firstName &&
    after.lastName === now.lastName &&
    after.customerId === now.customerId
  );
}
