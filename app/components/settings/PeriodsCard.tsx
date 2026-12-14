import { Card, Chip, Segmented, Switch } from '../ui';
import { SettingRow } from './SettingRow';

// Quarters repeat every three months, so any start month is the same as one of the first three.
const QUARTER_STARTS = [
  { value: '1', label: 'Jan' },
  { value: '2', label: 'Feb' },
  { value: '3', label: 'Mar' },
] as const;

export function PeriodsCard({
  timezone,
  quarterStartMonth,
  countRefunds,
  quarterError,
}: {
  timezone: string;
  quarterStartMonth: number;
  countRefunds: boolean;
  quarterError?: string;
}) {
  return (
    <Card title="Allowance periods" clip>
      <SettingRow title="Store time zone" hint="Periods start at midnight in this zone. From your store settings.">
        <Chip>{timezone}</Chip>
      </SettingRow>
      <SettingRow
        title="Quarters start in"
        hint={
          quarterError ? (
            <span className="field-error">{quarterError}</span>
          ) : (
            "For stores with a financial year that doesn't start in January."
          )
        }
      >
        <Segmented
          name="quarterStartMonth"
          label="Quarters start in"
          options={QUARTER_STARTS}
          defaultValue={String(((quarterStartMonth - 1) % 3) + 1)}
        />
      </SettingRow>
      <SettingRow title="Count refunds" hint="A cancelled or refunded order gives its money back to the allowance.">
        <Switch name="countRefunds" label="Count refunds" defaultChecked={countRefunds} />
      </SettingRow>
    </Card>
  );
}
