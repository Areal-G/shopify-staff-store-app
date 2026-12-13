import type { ActionFunctionArgs } from 'react-router';
import { redirect } from 'react-router';
import { isDemoMode } from '../services/demo.server';
import { seedDemoData } from '../services/demo-seed.server';

// Demo mode only: start again from the demo data, or from an empty shop.
export const action = async ({ request }: ActionFunctionArgs) => {
  if (!isDemoMode()) throw new Response('Not found', { status: 404 });
  const form = await request.formData();
  const mode = form.get('mode') === 'empty' ? 'empty' : 'seeded';
  await seedDemoData(mode);
  globalThis.demoSeeded = Promise.resolve();
  return redirect(
    `/app?toast=${encodeURIComponent(mode === 'empty' ? 'Started with an empty shop' : 'Demo data reset')}`,
  );
};
