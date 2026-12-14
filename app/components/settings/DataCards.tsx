import { Form } from 'react-router';
import type { SettingsView } from '../../services/settings-page.server';
import { DownloadButton } from '../DownloadButton';
import { Card, Icon } from '../ui';
import { SettingRow } from './SettingRow';

export function YourDataCard() {
  return (
    <Card clip>
      <SettingRow
        title={<h2 className="h2">Your data</h2>}
        hint="Export everything as CSV. If you uninstall, tags stay on your customers and we delete our copy after 48 hours."
      >
        <DownloadButton href="/app/settings/export" filename="staff-store-data.zip">
          <Icon name="download" size={14} />
          Export all data
        </DownloadButton>
      </SettingRow>
    </Card>
  );
}

export function PrivacyRequestsCard({ requests }: { requests: SettingsView['requests'] }) {
  return (
    <Card title="Privacy requests" clip>
      {requests.length === 0 ? (
        <p className="row sm mut">
          When a customer asks your store for their data, a copy of what the app holds appears here for you to send
          them.
        </p>
      ) : (
        <div className="tbl-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th scope="col">Request</th>
                <th scope="col">Received</th>
                <th scope="col">Data</th>
              </tr>
            </thead>
            <tbody>
              {requests.map((item) => (
                <tr key={item.id}>
                  <td className="num">{item.requestId}</td>
                  <td>{item.when}</td>
                  <td>
                    {item.found ? (
                      <DownloadButton href={`/app/privacy/${item.id}`} filename={`data-request-${item.requestId}.json`}>
                        Download JSON
                      </DownloadButton>
                    ) : (
                      <span className="mut">The app held nothing</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

/** Demo mode only: start again from the demo data, or from an empty store. */
export function DemoDataCard({ hourly = false }: { hourly?: boolean }) {
  return (
    <Card clip>
      <SettingRow
        title={<h2 className="h2">Demo data</h2>}
        hint={
          hourly
            ? 'The demo store starts again from the same data every hour, so changes made here last up to an hour.'
            : 'The demo store starts from the same data each time the server starts.'
        }
      >
        <Form method="post" action="/app/demo/reset">
          <input type="hidden" name="mode" value="seeded" />
          <button type="submit" className="btn">
            Reset the demo data
          </button>
        </Form>
        <Form method="post" action="/app/demo/reset">
          <input type="hidden" name="mode" value="empty" />
          <button type="submit" className="btn danger-text">
            Start with an empty store
          </button>
        </Form>
      </SettingRow>
    </Card>
  );
}
