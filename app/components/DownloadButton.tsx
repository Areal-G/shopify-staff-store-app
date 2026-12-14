// Downloads a file from one of the app's routes. Inside the Shopify admin a plain link would open outside the
// iframe without the session token; fetch() from the embedded app carries it (App Bridge adds it).

import { useState, type ReactNode } from 'react';
import { showToast } from '../lib/toast';

export function DownloadButton({
  href,
  filename,
  children,
  className = 'btn',
}: {
  href: string;
  filename: string;
  children: ReactNode;
  className?: string;
}) {
  const [busy, setBusy] = useState(false);

  async function download() {
    setBusy(true);
    try {
      const response = await fetch(href);
      if (!response.ok) throw new Error(`HTTP ${String(response.status)}`);
      const url = URL.createObjectURL(await response.blob());
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch {
      showToast('The download did not work. Try again.', { isError: true });
    } finally {
      setBusy(false);
    }
  }

  return (
    <button
      type="button"
      className={className}
      aria-busy={busy || undefined}
      disabled={busy}
      onClick={() => void download()}
    >
      {children}
    </button>
  );
}
