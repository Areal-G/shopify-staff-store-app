import type { ActionFunctionArgs } from 'react-router';
import { redirect } from 'react-router';
import { readFormWithin } from '../lib/request-body';
import { isDemoMode, isPublicDemo } from '../services/demo.server';
import { seedDemoData } from '../services/demo-seed.server';
import { demoGateSlot, publicDemoGate } from '../services/public-demo.server';

// Demo mode only: start again from the demo data, from an empty shop, or from a shop halfway through setup
// (for the setup guide's screenshot).
export const action = async ({ request, context }: ActionFunctionArgs) => {
  if (!isDemoMode()) throw new Response('Not found', { status: 404 });
  const form = await readFormWithin(request, 1_000);
  const asked = form?.get('mode');
  const mode = asked === 'empty' || asked === 'fresh' ? asked : 'seeded';
  if (isPublicDemo()) {
    // The reset waits for the requests inside the gate, so this one steps out first; requests that arrive now
    // wait for the reset.
    context.get(demoGateSlot)?.leave();
    await publicDemoGate().reset(mode);
  } else {
    await seedDemoData(mode);
    globalThis.demoSeeded = Promise.resolve();
  }
  return redirect(`/app?toast=demo-${mode === 'seeded' ? 'reset' : mode}`);
};
