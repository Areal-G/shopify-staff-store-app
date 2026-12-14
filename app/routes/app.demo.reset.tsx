import type { ActionFunctionArgs } from 'react-router';
import { redirect } from 'react-router';
import { isDemoMode } from '../services/demo.server';
import { seedDemoData } from '../services/demo-seed.server';

// Demo mode only: start again from the demo data, from an empty shop, or from a shop halfway through setup
// (for the setup guide's screenshot).
export const action = async ({ request }: ActionFunctionArgs) => {
  if (!isDemoMode()) throw new Response('Not found', { status: 404 });
  const form = await request.formData();
  const asked = form.get('mode');
  const mode = asked === 'empty' || asked === 'fresh' ? asked : 'seeded';
  await seedDemoData(mode);
  globalThis.demoSeeded = Promise.resolve();
  return redirect(`/app?toast=demo-${mode === 'seeded' ? 'reset' : mode}`);
};
