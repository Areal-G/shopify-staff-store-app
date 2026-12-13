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
