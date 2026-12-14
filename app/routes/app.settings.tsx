import { useEffect, useState } from 'react';
import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import { data, Form, useActionData, useLoaderData, useNavigation } from 'react-router';
import { CheckoutModeCard, SYNC_FORM_ID } from '../components/settings/CheckoutModeCard';
import { DemoDataCard, PrivacyRequestsCard, YourDataCard } from '../components/settings/DataCards';
import { PeriodsCard } from '../components/settings/PeriodsCard';
import { StaffMessagesCard } from '../components/settings/StaffMessagesCard';
import { Icon, PageHeader } from '../components/ui';
import type { FieldErrors } from '../lib/forms';
import { showToast } from '../lib/toast';
import { requireAdmin } from '../services/context.server';
import { isPublicDemo } from '../services/demo-mode.server';
import { runSettingsAction, settingsView, type SettingsView } from '../services/settings-page.server';

const FORM_ID = 'settings-form';
const NO_ERRORS: FieldErrors = {};

function savedValuesKey(view: SettingsView): string {
  return JSON.stringify([
    view.mode,
    view.quarterStartMonth,
    view.countRefunds,
    view.lowBalanceEmail,
    view.accountBlockEnabled,
    view.messages.map((message) => message.value),
  ]);
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { shop, admin, demo } = await requireAdmin(request);
  return { ...(await settingsView(shop, admin, demo)), resetsHourly: isPublicDemo() };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, admin, actor } = await requireAdmin(request);
  const result = await runSettingsAction(shop, admin, actor, await request.formData());
  return data(result, { status: result.ok ? 200 : result.status });
};

export default function Settings() {
  const view = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const busy = useNavigation().state !== 'idle';
  const [dirty, setDirty] = useState(false);
  // The form is keyed on the saved values: after a save it remounts, its fields start from what was saved,
  // and nothing is unsaved any more.
  const savedKey = savedValuesKey(view);
  const [seenKey, setSeenKey] = useState(savedKey);
  const [handled, setHandled] = useState(result);
  if (savedKey !== seenKey || (result !== handled && result?.ok)) {
    setSeenKey(savedKey);
    setDirty(false);
  }
  if (result !== handled) setHandled(result);
  const errors = result && !result.ok ? result.errors : NO_ERRORS;

  useEffect(() => {
    if (result) showToast(result.toast, { isError: !result.ok });
  }, [result]);

  return (
    <div className="page">
      {dirty ? (
        <div className="unsaved" role="region" aria-label="Unsaved changes">
          <Icon name="alert" size={16} />
          <span className="grow strong">Unsaved changes</span>
          <button
            type="reset"
            form={FORM_ID}
            className="btn"
            onClick={() => {
              setDirty(false);
            }}
          >
            Discard
          </button>
          <button type="submit" form={FORM_ID} className="btn save" disabled={busy}>
            Save
          </button>
        </div>
      ) : null}

      <PageHeader title="Settings" subtitle="How checkout behaves and what staff are told." />

      <Form id={SYNC_FORM_ID} method="post" />
      <Form
        key={savedKey}
        id={FORM_ID}
        method="post"
        className="stack g16"
        onChange={() => {
          setDirty(true);
        }}
        onSubmit={(event) => {
          const mode = new FormData(event.currentTarget).get('enforcementMode');
          const question =
            'Turn checkout rules off? Until you turn them back on, anyone can buy restricted products, with no limits or allowances.';
          if (mode === 'OFF' && view.mode !== 'OFF' && !window.confirm(question)) event.preventDefault();
        }}
      >
        <input type="hidden" name="intent" value="save" />
        <CheckoutModeCard mode={view.mode} sync={view.sync} error={errors.enforcementMode} />
        <PeriodsCard
          timezone={view.timezone}
          quarterStartMonth={view.quarterStartMonth}
          countRefunds={view.countRefunds}
          quarterError={errors.quarterStartMonth}
        />
        <StaffMessagesCard view={view} errors={errors} />
      </Form>

      <YourDataCard />
      <PrivacyRequestsCard requests={view.requests} />
      {view.demo ? <DemoDataCard hourly={view.resetsHourly} /> : null}
    </div>
  );
}
