// The Employees page's tabs and sort orders, shared by the page and the server.

export const DIRECTORY_TABS = ['all', 'low', 'noaccount', 'removed'] as const;
export type DirectoryTab = (typeof DIRECTORY_TABS)[number];
export const DIRECTORY_SORTS = ['least', 'name', 'recent'] as const;
export type DirectorySort = (typeof DIRECTORY_SORTS)[number];
export const DIRECTORY_PAGE_SIZE = 8;
