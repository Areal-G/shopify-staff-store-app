// The Employees page's tabs and sort orders, shared by the page and the server.

export const DIRECTORY_TABS = ['all', 'low', 'noaccount', 'removed'] as const;
export type DirectoryTab = (typeof DIRECTORY_TABS)[number];
export const DIRECTORY_SORTS = ['least', 'name', 'recent'] as const;
export type DirectorySort = (typeof DIRECTORY_SORTS)[number];
export const DIRECTORY_PAGE_SIZE = 8;

/** A person's status on the list. */
export type DirectoryFlag = 'low' | 'new' | 'noaccount' | 'removed' | 'ok';

/** How each status is written, on the page and in the CSV export. */
export const FLAG_LABEL: Record<DirectoryFlag, string> = {
  low: 'Low',
  new: 'New',
  noaccount: 'No store account',
  removed: 'Removed',
  ok: 'Has access',
};
