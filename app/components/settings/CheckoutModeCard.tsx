import type { EnforcementMode } from '@prisma/client';
import { Card, RadioCard } from '../ui';
import type { SettingsView } from '../../services/settings-page.server';

const MODES: readonly { value: EnforcementMode; title: string; hint: string }[] = [
  {
    value: 'BLOCK',
    title: 'Block checkout',
    hint: 'The shopper must fix the cart before paying. Recommended.',
  },
  {
    value: 'WARN',
    title: 'Warn only',
    hint: 'Checkout shows the message but lets them pay. Logged in the audit log.',
  },
  {
    value: 'OFF',
    title: 'Off',
    hint: 'Rules are saved but not checked. Balances still count orders.',
  },
];

export const SYNC_FORM_ID = 'sync-form';

export function CheckoutModeCard({
  mode,
  sync,
  error,
}: {
  mode: EnforcementMode;
  sync: SettingsView['sync'];
  error?: string;
}) {
  return (
    <Card className="pad16 stack g14" id="checkout">
      <div className="stack g4">
        <h2 className="h2" id="checkout-heading">
          When a cart breaks a rule
        </h2>
        <p className="mut">Start with Warn only for a week if you want to see what would be stopped.</p>
      </div>
      <fieldset className="radio-cards" aria-labelledby="checkout-heading">
        {MODES.map((option) => (
          <RadioCard
            key={option.value}
            name="enforcementMode"
            value={option.value}
            title={option.title}
            defaultChecked={mode === option.value}
          >
            {option.hint}
          </RadioCard>
        ))}
      </fieldset>
      {error ? <p className="field-error">{error}</p> : null}
      {sync.rulesNotSent ? (
        <p className="box note-bad sm" role="alert">
          <strong>Not sent.</strong> The latest rules did not reach your store, so checkout still uses the previous
          ones. Sync now sends them again.
        </p>
      ) : null}
      {sync.balancesNotSent ? (
        <p className="box note-warn sm" role="alert">
          <strong>Some balances not sent.</strong> Checkout may use an older balance for some people. Sync now sends
          every balance again.
        </p>
      ) : null}
      {sync.hasValidation ? (
        <div className="spread">
          <span className="sm mut">
            {sync.syncedAt ? `Rules last sent to your store ${sync.syncedAt}.` : 'Rules not sent to your store yet.'}
          </span>
          <button type="submit" className="btn" form={SYNC_FORM_ID} name="intent" value="sync">
            Sync now
          </button>
        </div>
      ) : (
        <p className="sm mut">
          Your store runs these rules through the app&apos;s checkout check. Custom apps can use it on Shopify Plus and
          development stores.
        </p>
      )}
    </Card>
  );
}
