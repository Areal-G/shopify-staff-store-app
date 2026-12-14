export const NAV_ITEMS = [
  { href: '/app', label: 'Overview', short: 'Overview' },
  { href: '/app/groups', label: 'Groups', short: 'Groups' },
  { href: '/app/rules', label: 'Access rules', short: 'Rules' },
  { href: '/app/employees', label: 'Employees', short: 'Employees' },
  { href: '/app/employees/import', label: 'Import employees', short: 'Import' },
  { href: '/app/preview', label: 'Checkout preview', short: 'Preview' },
  { href: '/app/audit', label: 'Audit log', short: 'Audit' },
  { href: '/app/settings', label: 'Settings', short: 'Settings' },
] as const;

/** Which menu item a page belongs to: the longest href that the path starts with. */
export function isNavActive(href: string, pathname: string): boolean {
  const path = pathname.replace(/\/+$/, '') || '/';
  const matches = NAV_ITEMS.filter((item) => path === item.href || path.startsWith(`${item.href}/`));
  const best = matches.sort((a, b) => b.href.length - a.href.length)[0];
  return best?.href === href;
}
