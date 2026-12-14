import { MAX_MESSAGE_LENGTH, MESSAGE_PLACEHOLDERS } from '../../../shared/messages';
import type { FieldErrors } from '../../lib/forms';
import type { SettingsView } from '../../services/settings-page.server';
import { Card, Chip, Field, Switch } from '../ui';
import { SettingRow } from './SettingRow';

function ThemeBlockChip({ inTheme }: { inTheme: boolean | null }) {
  if (inTheme === null) return null;
  return inTheme ? <Chip tone="ok">Theme block added</Chip> : <Chip tone="warn">Not in your theme yet</Chip>;
}

function MessageField({ message, error }: { message: SettingsView['messages'][number]; error?: string }) {
  return (
    <Field
      label={message.label}
      name={`message.${message.key}`}
      defaultValue={message.value}
      placeholder={message.placeholder}
      hint={`Words in braces are filled in: ${MESSAGE_PLACEHOLDERS[message.key].map((word) => `{${word}}`).join(', ')}.`}
      error={error}
      maxLength={MAX_MESSAGE_LENGTH}
    />
  );
}

export function StaffMessagesCard({ view, errors }: { view: SettingsView; errors: FieldErrors }) {
  const [first, ...rest] = view.messages;
  const restHasError = rest.some((message) => errors[`message.${message.key}`]);
  return (
    <Card title="Messages and emails to staff" clip id="emails">
      <SettingRow title="Low-balance email" hint="Sent once when someone has less than 10% left.">
        <Switch name="lowBalanceEmail" label="Low-balance email" defaultChecked={view.lowBalanceEmail} />
      </SettingRow>
      <SettingRow title="New period email" hint="Tells everyone their allowance has reset, with the amount.">
        <Switch name="newPeriodEmail" label="New period email" defaultChecked={view.newPeriodEmail} />
      </SettingRow>
      <SettingRow
        title="Balance on the account page"
        hint={
          view.accountBlockInTheme === false
            ? 'Add the "My staff allowance" block to the account page in your theme editor, then turn this on.'
            : 'Adds "My staff allowance" to the customer account page. Needs the theme block.'
        }
      >
        <ThemeBlockChip inTheme={view.accountBlockInTheme} />
        <Switch
          name="accountBlockEnabled"
          label="Balance on the account page"
          defaultChecked={view.accountBlockEnabled}
        />
      </SettingRow>
      <div className="row stack g12 setting-row" id="messages">
        <span className="strong">Checkout messages</span>
        {first ? <MessageField message={first} error={errors[`message.${first.key}`]} /> : null}
        {rest.length ? (
          <details className="more" open={restHasError || undefined}>
            <summary className="sm">More checkout messages ({rest.length})</summary>
            <div className="stack g12">
              {rest.map((message) => (
                <MessageField key={message.key} message={message} error={errors[`message.${message.key}`]} />
              ))}
            </div>
          </details>
        ) : null}
      </div>
    </Card>
  );
}
