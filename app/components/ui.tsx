// Small building blocks shared by every page: icons, chips, bars, avatars, page headers and form controls.
// They render plain HTML with the classes in app/styles/app.css, so pages look the same in the demo and
// inside the Shopify admin.

import { useEffect, useId, type InputHTMLAttributes, type ReactNode } from 'react';
import { Link } from 'react-router';
import { balanceTone, type BalanceTone } from '../lib/allowance';

const ICONS = {
  home: '<path d="M3 11 12 4l9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
  orders: '<path d="M6 3h12l2 5H4z"/><path d="M4 8v12h16V8"/>',
  products: '<path d="M20 7 12 3 4 7v10l8 4 8-4z"/><path d="m4 7 8 4 8-4M12 11v10"/>',
  customers: '<circle cx="12" cy="8" r="4"/><path d="M4 21c1-4 4-6 8-6s7 2 8 6"/>',
  content: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M8 9h8M8 13h8M8 17h5"/>',
  analytics: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  marketing: '<path d="M3 11v3l12 5V6L3 11zM15 9a3 3 0 0 1 0 6"/>',
  discounts: '<path d="M20 12 12 20l-8-8V4h8z"/><circle cx="8.5" cy="8.5" r="1.5"/>',
  bag: '<path d="M4 9h16l-1.5 11h-13z"/><path d="M8 9a4 4 0 0 1 8 0"/>',
  bagcheck: '<path d="M4 9h16l-1.5 11h-13z"/><path d="M8 9a4 4 0 0 1 8 0"/><path d="M9.5 14.5 11 16l3.5-3.5"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4z"/><path d="M10 21h4"/>',
  people:
    '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.5 3.3-5 6.5-5s5.7 1.5 6.5 5"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 15c2 .6 3.2 2.2 3.5 5"/>',
  wallet: '<rect x="3" y="6" width="18" height="13" rx="2"/><path d="M3 10h18M16 14.5h2"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  gift: '<path d="M20 12v8H4v-8M2 7h20v5H2zM12 21V7"/><path d="M12 7H8a2.5 2.5 0 1 1 0-5c3 0 4 5 4 5zM12 7h4a2.5 2.5 0 1 0 0-5c-3 0-4 5-4 5z"/>',
  check: '<path d="m5 12 5 5 9-10"/>',
  checkc: '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
  alert: '<path d="M12 3 2 20h20z"/><path d="M12 10v4M12 17h.01"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  back: '<path d="m15 6-6 6 6 6"/>',
  chev: '<path d="m9 6 6 6-6 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  dots: '<circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/>',
  sync: '<path d="M20 11a8 8 0 0 0-14.6-4.5L4 8M4 4v4h4M4 13a8 8 0 0 0 14.6 4.5L20 16M20 20v-4h-4"/>',
  upload: '<path d="M12 16V4M7 9l5-5 5 5"/><path d="M4 16v4h16v-4"/>',
  download: '<path d="M12 4v12M7 11l5 5 5-5"/><path d="M4 20h16"/>',
  file: '<path d="M14 3H6v18h12V7z"/><path d="M14 3v4h4"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>',
  shield: '<path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  cart: '<circle cx="9" cy="20" r="1.5"/><circle cx="18" cy="20" r="1.5"/><path d="M2 3h3l2.5 12h12L22 7H6"/>',
  tag: '<path d="M20 12 12 20l-8-8V4h8z"/><circle cx="8.5" cy="8.5" r="1.5"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  filter: '<path d="M3 5h18l-7 8v6l-4 2v-8z"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
} as const;

export type IconName = keyof typeof ICONS;

/** Icons draw in the text colour; a colour class (c-muted, c-bad, ...) from app.css changes it. */
export function Icon({
  name,
  size = 16,
  stroke = 2,
  className,
}: {
  name: IconName;
  size?: number;
  stroke?: number;
  className?: string;
}) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={stroke}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      // The paths are fixed strings from this file, never user input.
      dangerouslySetInnerHTML={{ __html: ICONS[name] }}
    />
  );
}

export type Tone = 'ok' | 'warn' | 'bad' | 'info' | 'teal' | 'credit';

export function Chip({ tone, children, title }: { tone?: Tone; children: ReactNode; title?: string }) {
  return (
    <span className={tone ? `chip ${tone}` : 'chip'} title={title}>
      {children}
    </span>
  );
}

export function DotChip({ tone = 'ok', children }: { tone?: 'ok' | 'warn' | 'bad' | 'off'; children: ReactNode }) {
  return <span className={`dot-chip ${tone}`}>{children}</span>;
}

export type BarTone = 'teal' | 'warn' | 'bad' | 'info';

const BAR_TONE: Record<BalanceTone, BarTone> = { ok: 'teal', none: 'teal', low: 'warn', over: 'bad' };

/** A balance bar's colour, from the same Low and Over lines as the chips and the storefront. */
export function usageTone(usedCents: number, totalCents: number): BarTone {
  return BAR_TONE[balanceTone(totalCents - usedCents, totalCents)];
}

export function Bar({
  percent,
  tone = 'teal',
  height = 6,
  label,
}: {
  percent: number;
  tone?: BarTone;
  height?: number;
  label?: string;
}) {
  const width = Math.max(0, Math.min(100, percent));
  return (
    <div className="bar" style={{ height }} role={label ? 'img' : undefined} aria-label={label}>
      <div className={tone === 'teal' ? undefined : tone} style={{ width: `${String(width)}%` }} />
    </div>
  );
}

/** How many avatar colour pairs app.css defines (.avatar.av-0 to .av-7). */
const AVATAR_SHADES = 8;

export function Avatar({ initials, size = 32, muted = false }: { initials: string; size?: number; muted?: boolean }) {
  let hash = 0;
  for (const char of initials) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  const shade = muted ? 'muted' : `av-${String(hash % AVATAR_SHADES)}`;
  return (
    <span
      className={`avatar ${shade}`}
      aria-hidden="true"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.36) }}
    >
      {initials}
    </span>
  );
}

/** Colour pairs from the design tokens (app.css .tone-*), for tiles and coloured text. */
export const TILE_TONES = [
  'neutral',
  'teal',
  'credit',
  'indigo',
  'info',
  'warn',
  'bad',
  'ok',
  'solid-bad',
  'solid-warn',
  'solid-ok',
] as const;
export type TileTone = (typeof TILE_TONES)[number];

/** An icon on a tinted square. */
export function Tile({ icon, tone, size = 32 }: { icon: IconName; tone: TileTone; size?: number }) {
  return (
    <span className={`tile tone-${tone}`} style={{ width: size, height: size }}>
      <Icon name={icon} size={Math.round(size * 0.5)} />
    </span>
  );
}

export function PageHeader({
  title,
  subtitle,
  actions,
  back,
  extra,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  back?: { to: string; label: string };
  extra?: ReactNode;
}) {
  return (
    <div className="page-head">
      {back ? (
        <Link className="back-link" to={back.to}>
          <Icon name="back" size={14} />
          {back.label}
        </Link>
      ) : null}
      <div className="page-head__row">
        <div className="page-head__title">
          <div className="inline g10 wrap">
            <h1>{title}</h1>
            {extra}
          </div>
          {subtitle ? <p className="mut">{subtitle}</p> : null}
        </div>
        {actions ? <div className="page-head__actions">{actions}</div> : null}
      </div>
    </div>
  );
}

/** A white card with an optional heading row. */
export function Card({
  title,
  aside,
  children,
  clip = false,
  className,
  id,
}: {
  title?: ReactNode;
  aside?: ReactNode;
  children?: ReactNode;
  clip?: boolean;
  className?: string;
  id?: string;
}) {
  return (
    <section className={['card', clip ? 'clip' : '', className ?? ''].join(' ').trim()} id={id}>
      {title ? (
        <div className="card-head">
          {typeof title === 'string' ? <h2 className="h2">{title}</h2> : title}
          {aside}
        </div>
      ) : null}
      {children}
    </section>
  );
}

export function Switch({
  name,
  label,
  defaultChecked,
  checked,
  onChange,
  value = 'on',
}: {
  name?: string;
  label: string;
  defaultChecked?: boolean;
  checked?: boolean;
  onChange?: (checked: boolean) => void;
  value?: string;
}) {
  return (
    <label className="switch">
      <input
        type="checkbox"
        role="switch"
        name={name}
        value={value}
        aria-label={label}
        defaultChecked={defaultChecked}
        checked={checked}
        onChange={
          onChange
            ? (event) => {
                onChange(event.currentTarget.checked);
              }
            : undefined
        }
      />
      <span />
    </label>
  );
}

export function Segmented({
  name,
  options,
  value,
  defaultValue,
  onChange,
  label,
}: {
  name: string;
  options: readonly { value: string; label: string }[];
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  label: string;
}) {
  return (
    <div className="seg" role="radiogroup" aria-label={label}>
      {options.map((option) => (
        <label key={option.value}>
          <input
            type="radio"
            name={name}
            value={option.value}
            checked={value === undefined ? undefined : value === option.value}
            defaultChecked={defaultValue === undefined ? undefined : defaultValue === option.value}
            onChange={
              onChange
                ? () => {
                    onChange(option.value);
                  }
                : undefined
            }
          />
          <span>{option.label}</span>
        </label>
      ))}
    </div>
  );
}

export function RadioCard({
  name,
  value,
  title,
  children,
  checked,
  defaultChecked,
  onChange,
}: {
  name: string;
  value: string;
  title: ReactNode;
  children?: ReactNode;
  checked?: boolean;
  defaultChecked?: boolean;
  onChange?: () => void;
}) {
  return (
    <label className="radio-card">
      <input
        type="radio"
        name={name}
        value={value}
        checked={checked}
        defaultChecked={defaultChecked}
        onChange={onChange}
      />
      <span className="stack g2">
        <span className="radio-card__title">{title}</span>
        {children ? <span className="sm mut">{children}</span> : null}
      </span>
    </label>
  );
}

/** A labelled input. `error` shows under it in red and marks the input. */
export function Field({
  label,
  hint,
  error,
  prefix,
  suffix,
  className,
  ...input
}: {
  label: ReactNode;
  hint?: ReactNode;
  error?: string;
  prefix?: string;
  suffix?: string;
} & InputHTMLAttributes<HTMLInputElement>) {
  const ids = useFieldIds(hint, error);
  const control = (
    <input
      {...input}
      className={error ? 'input has-error' : 'input'}
      aria-invalid={error ? true : undefined}
      aria-labelledby={ids.label}
      aria-describedby={ids.described}
    />
  );
  return (
    <label className={['field', className ?? ''].join(' ').trim()}>
      <span id={ids.label}>{label}</span>
      {prefix || suffix ? (
        <span className="affix">
          {prefix ? <span className="affix__part">{prefix}</span> : null}
          {control}
          {suffix ? <span className="affix__part">{suffix}</span> : null}
        </span>
      ) : (
        control
      )}
      <FieldNote ids={ids} hint={hint} error={error} />
    </label>
  );
}

/**
 * The hint or error sits inside the <label> for layout, so the control is named by the label text alone
 * (aria-labelledby) and described by the note (aria-describedby); otherwise the note joins its name.
 */
function useFieldIds(hint: ReactNode, error: string | undefined) {
  const id = useId();
  return { label: `${id}-label`, note: `${id}-note`, described: error || hint ? `${id}-note` : undefined };
}

function FieldNote({
  ids,
  hint,
  error,
}: {
  ids: ReturnType<typeof useFieldIds>;
  hint: ReactNode;
  error: string | undefined;
}) {
  if (error) {
    return (
      <span id={ids.note} className="field-error">
        {error}
      </span>
    );
  }
  return hint ? (
    <span id={ids.note} className="hint">
      {hint}
    </span>
  ) : null;
}

export function SelectField({
  label,
  hint,
  error,
  name,
  defaultValue,
  value,
  onChange,
  children,
}: {
  label: ReactNode;
  hint?: ReactNode;
  error?: string;
  name?: string;
  defaultValue?: string;
  value?: string;
  onChange?: (value: string) => void;
  children: ReactNode;
}) {
  const ids = useFieldIds(hint, error);
  return (
    <label className="field">
      <span id={ids.label}>{label}</span>
      <select
        className={error ? 'input has-error' : 'input'}
        aria-invalid={error ? true : undefined}
        aria-labelledby={ids.label}
        aria-describedby={ids.described}
        name={name}
        defaultValue={defaultValue}
        value={value}
        onChange={
          onChange
            ? (event) => {
                onChange(event.currentTarget.value);
              }
            : undefined
        }
      >
        {children}
      </select>
      <FieldNote ids={ids} hint={hint} error={error} />
    </label>
  );
}

/** A row of tabs that are links, so each tab has its own address. */
export function TabLinks({
  tabs,
  current,
}: {
  tabs: readonly { key: string; label: string; to: string; count?: number }[];
  current: string;
}) {
  return (
    <nav className="tabs" aria-label="Filter">
      {tabs.map((tab) => (
        <Link
          key={tab.key}
          to={tab.to}
          className={tab.key === current ? 'tab on' : 'tab'}
          aria-current={tab.key === current ? 'page' : undefined}
          preventScrollReset
        >
          {tab.label}
          {tab.count === undefined ? null : <span className="num mut">{tab.count}</span>}
        </Link>
      ))}
    </nav>
  );
}

/** A compact select in a filter bar that applies itself as soon as it changes (it sits in a GET form). */
export function FilterSelect({
  name,
  label,
  icon,
  value,
  options,
}: {
  name: string;
  label: string;
  icon?: IconName;
  value: string;
  options: readonly { value: string; label: string }[];
}) {
  return (
    <label className="search filter-select">
      {icon ? <Icon name={icon} size={14} /> : <span className="mut">{label}:</span>}
      <select
        name={name}
        aria-label={label}
        defaultValue={value}
        className="bare-select"
        onChange={(event) => event.currentTarget.form?.requestSubmit()}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

/** A "…" or labelled menu that opens on click, built on <details> so it works without JavaScript. */
export function Menu({ label, icon, children }: { label: ReactNode; icon?: IconName; children: ReactNode }) {
  return (
    <details className="menu">
      <summary className="btn">
        {icon ? <Icon name={icon} size={15} /> : null}
        {label}
      </summary>
      <div className="menu__list">{children}</div>
    </details>
  );
}

export function EmptyState({ icon, title, children }: { icon: IconName; title: string; children?: ReactNode }) {
  return (
    <div className="empty stack g8" style={{ alignItems: 'center' }}>
      <Tile icon={icon} tone="teal" size={44} />
      <p className="h2">{title}</p>
      {children}
    </div>
  );
}

export function Checkbox(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input type="checkbox" className="check" {...props} />;
}

/** Shows a sentence with its money amounts ("$150", "$96.50") in bold figures. */
export function WithAmounts({ text }: { text: string }) {
  const parts = text.split(/(-?\$[\d,]+(?:\.\d{2})?)/);
  return (
    <>
      {parts.map((part, index) =>
        index % 2 === 1 ? (
          <strong key={index} className="num">
            {part}
          </strong>
        ) : (
          part
        ),
      )}
    </>
  );
}

/** Checkout's state as a dot chip: rules on (green), Warn only (amber), rules off (grey). */
export function ModeChip({ mode }: { mode: 'BLOCK' | 'WARN' | 'OFF' }) {
  if (mode === 'BLOCK') {
    return (
      <DotChip tone="ok">
        <span className="hide-phone">Checkout rules on</span>
        <span className="only-phone">Rules on</span>
      </DotChip>
    );
  }
  if (mode === 'WARN') return <DotChip tone="warn">Warn only</DotChip>;
  return (
    <DotChip tone="off">
      <span className="hide-phone">Checkout rules off</span>
      <span className="only-phone">Rules off</span>
    </DotChip>
  );
}

/**
 * Closes every open menu except the one holding `keep` (all of them when it is null). Focus inside a menu
 * that closes goes back to its button, so a keyboard user is not dropped at the top of the page.
 */
export function closeMenus(keep: EventTarget | null = null) {
  for (const menu of document.querySelectorAll<HTMLDetailsElement>('details.menu[open]')) {
    if (keep instanceof Node && menu.contains(keep)) continue;
    const hadFocus = menu.contains(document.activeElement);
    menu.open = false;
    if (hadFocus) menu.querySelector('summary')?.focus();
  }
}

export function useCloseMenusOnOutsideClick() {
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      closeMenus(event.target);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeMenus();
    };
    // Tabbing out of an open menu closes it, rather than leaving it open over the page.
    const onFocus = (event: FocusEvent) => {
      closeMenus(event.target);
    };
    document.addEventListener('click', onClick);
    document.addEventListener('keydown', onKey);
    document.addEventListener('focusin', onFocus);
    return () => {
      document.removeEventListener('click', onClick);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('focusin', onFocus);
    };
  }, []);
}
