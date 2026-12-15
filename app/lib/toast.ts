// Toasts go through App Bridge inside the Shopify admin. In demo mode there is no App Bridge, so the demo
// shell listens for this event and shows its own.

export const DEMO_TOAST_EVENT = 'staff-store:toast';

export function showToast(message: string, options: { isError?: boolean } = {}): void {
  if (typeof window === 'undefined') return;
  const bridge = (window as { shopify?: { toast?: { show: (text: string, opts?: { isError?: boolean }) => void } } })
    .shopify;
  if (bridge?.toast) {
    bridge.toast.show(message, options);
    return;
  }
  window.dispatchEvent(new CustomEvent(DEMO_TOAST_EVENT, { detail: { message, isError: options.isError ?? false } }));
}

/**
 * Messages a redirect can ask for with ?toast=<key>. Only these are shown, so a link cannot make the admin
 * display text of someone else's choosing.
 */
export const REDIRECT_TOASTS = {
  'group-created': 'Group created',
  'group-saved': 'Group saved',
  'group-deleted': 'Group deleted',
  'rule-created': 'Rule created',
  'rule-saved': 'Rule saved',
  'rule-deleted': 'Rule deleted',
  'access-removed': 'Access removed',
  'demo-reset': 'Sample data reset',
  'demo-empty': 'Started with an empty shop',
  'demo-fresh': 'Started a store halfway through setup',
} as const;

export type RedirectToast = keyof typeof REDIRECT_TOASTS;

export function redirectToastMessage(key: string | null): string | null {
  return key && Object.hasOwn(REDIRECT_TOASTS, key) ? REDIRECT_TOASTS[key as RedirectToast] : null;
}
