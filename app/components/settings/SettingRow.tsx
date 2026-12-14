import type { ReactNode } from 'react';

/** One line of a settings card: what it is and why on the left, the control on the right. */
export function SettingRow({
  title,
  hint,
  children,
  id,
}: {
  title: ReactNode;
  hint?: ReactNode;
  children?: ReactNode;
  id?: string;
}) {
  return (
    <div className="row setting-row" id={id}>
      <div className="grow stack g2">
        <span className="strong">{title}</span>
        {hint ? <span className="sm mut">{hint}</span> : null}
      </div>
      {children ? <div className="inline g8">{children}</div> : null}
    </div>
  );
}
