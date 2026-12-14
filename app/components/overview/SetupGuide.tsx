import type { ReactNode } from 'react';
import { Form, Link } from 'react-router';
import type { SetupStep } from '../../services/settings.server';
import { DownloadButton } from '../DownloadButton';
import { Bar, Icon, PageHeader, Tile, type IconName, type TileTone } from '../ui';

const STEPS: Record<SetupStep['key'], { title: string; text: string }> = {
  group: {
    title: 'Create a group',
    text: 'A group is a customer tag with an allowance and limits, such as Staff with $500 a quarter.',
  },
  rule: { title: 'Lock a collection', text: 'Only the groups you pick can buy it, for example Staff Uniforms.' },
  employees: {
    title: 'Add your employees',
    text: 'Upload a CSV or pick existing customers. We tag them in your store so checkout knows their group.',
  },
  preview: {
    title: 'Try a cart in checkout preview',
    text: 'See exactly what a staff member sees before anyone does.',
  },
  checkout: {
    title: 'Turn on checkout rules',
    text: 'Start with Warn only if you want to watch for a week before blocking.',
  },
};

function StepActions({ step }: { step: SetupStep['key'] }) {
  switch (step) {
    case 'group':
      return (
        <>
          <Link className="btn p" to="/app/groups/new?template=uniform">
            <Icon name="plus" size={15} />
            Create a group
          </Link>
          <Link className="btn" to="/app/groups/new">
            Start from scratch
          </Link>
        </>
      );
    case 'rule':
      return (
        <Link className="btn p" to="/app/rules/new">
          <Icon name="lock" size={15} />
          Lock a collection
        </Link>
      );
    case 'employees':
      return (
        <>
          <Link className="btn p" to="/app/employees/import">
            <Icon name="upload" size={15} />
            Upload a CSV
          </Link>
          <Link className="btn" to="/app/groups">
            Pick customers
          </Link>
          <DownloadButton href="/app/employees/template" filename="employees-template.csv">
            <Icon name="download" size={15} />
            Download the template
          </DownloadButton>
        </>
      );
    case 'preview':
      return (
        <Link className="btn p" to="/app/preview">
          <Icon name="eye" size={15} />
          Open checkout preview
        </Link>
      );
    case 'checkout':
      return (
        <Link className="btn p" to="/app/settings#checkout">
          <Icon name="shield" size={15} />
          Choose what checkout does
        </Link>
      );
  }
}

function HowItem({
  icon,
  tone,
  title,
  children,
}: {
  icon: IconName;
  tone: TileTone;
  title: string;
  children: ReactNode;
}) {
  return (
    <div className="inline g10 top nowrap-row">
      <Tile icon={icon} tone={tone} size={32} />
      <div>
        <div className="strong">{title}</div>
        <p className="mut sm">{children}</p>
      </div>
    </div>
  );
}

function StepRow({ step, index, current }: { step: SetupStep; index: number; current: boolean }) {
  const state = step.done ? 'done' : current ? 'now' : 'todo';
  return (
    <li className={`row top setup-step ${state}`} aria-current={current ? 'step' : undefined}>
      {step.done ? (
        <span className="step-mark done">
          <Icon name="check" size={14} className="c-white" stroke={3} />
        </span>
      ) : (
        <span className={current ? 'step-mark now' : 'step-mark'} />
      )}
      <div className="grow stack g2 min0">
        <div className="setup-step__title">
          {index + 1}. {STEPS[step.key].title}
          {step.done ? <span className="sr-only"> (done)</span> : null}
        </div>
        <p className="mut">{STEPS[step.key].text}</p>
        {current ? (
          <div className="inline g8 setup-step__actions">
            <StepActions step={step.key} />
          </div>
        ) : null}
      </div>
    </li>
  );
}

export function SetupGuide({ steps }: { steps: SetupStep[] }) {
  const done = steps.filter((step) => step.done).length;
  const current = steps.find((step) => !step.done)?.key;
  return (
    <div className="page">
      <PageHeader
        title="Welcome to Staff Store"
        subtitle="Five short steps and your staff can shop with their own allowances."
        actions={
          <Form method="post">
            <button type="submit" name="intent" value="skip-guide" className="btn g">
              Skip the guide
            </button>
          </Form>
        }
      />
      <div className="cols">
        <section className="card clip col-main setup-card">
          <div className="pad16 stack g10">
            <div className="spread">
              <h2 className="h2">Setup guide</h2>
              <span className="sm mut num">
                {done} of {steps.length} done
              </span>
            </div>
            <Bar
              percent={(done / steps.length) * 100}
              label={`${String(done)} of ${String(steps.length)} steps done`}
            />
          </div>
          <ol className="bare-list">
            {steps.map((step, index) => (
              <StepRow key={step.key} step={step} index={index} current={step.key === current} />
            ))}
          </ol>
        </section>
        <div className="col-side">
          <section className="card pad16 stack g14">
            <h2 className="h2">How it works</h2>
            <HowItem icon="tag" tone="teal" title="Tags decide the group">
              A customer tagged staff is in Staff.
            </HowItem>
            <HowItem icon="wallet" tone="indigo" title="Orders count against the allowance">
              Cancelled orders give the money back.
            </HowItem>
            <HowItem icon="shield" tone="ok" title="Checkout checks every cart">
              Over the limit? The shopper sees why and can fix it.
            </HowItem>
          </section>
          <section className="card pad16 note-info">
            <div className="inline g10 top nowrap-row">
              <Icon name="info" size={18} className="c-info" />
              <div className="stack g2">
                <div className="strong">Nothing changes for other customers</div>
                <p className="sm">Shoppers without a group tag check out exactly as before.</p>
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
