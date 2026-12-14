// The three portfolio slides (1600×1000): a cover with the overview, the checkout preview, and the feature
// list with the test counts. They are plain HTML drawn around real screenshots of the demo store.

export interface TestCounts {
  unit: number;
  function: number;
  integration: number;
  browser: number;
}

interface Theme {
  background: string;
  circle: string;
}

const MINT: Theme = { background: '#e9f2ee', circle: '#d3e9e1' };
const LAVENDER: Theme = { background: '#eef0fb', circle: '#dde2f7' };
const SAND: Theme = { background: '#f6efe6', circle: '#efe2cf' };

const CSS = `
  body { margin: 0; font-family: Inter, system-ui, sans-serif; }
  h1, p { margin: 0; }
  .slide { width: 1600px; height: 1000px; box-sizing: border-box; color: #12312b; position: relative; overflow: hidden;
    display: flex; align-items: center; gap: 52px; padding: 0 0 0 84px; }
  .circle { position: absolute; right: -160px; top: -220px; width: 820px; height: 820px; border-radius: 50%; }
  .side { position: relative; width: 470px; flex: none; display: flex; flex-direction: column; gap: 24px; }
  .brand { display: flex; align-items: center; gap: 12px; }
  .brand__tile { width: 48px; height: 48px; border-radius: 9px; background: #0f766e; display: inline-flex;
    align-items: center; justify-content: center; flex: none; }
  .brand__name { font-size: 19px; font-weight: 700; }
  .brand__label { font-size: 13px; font-weight: 650; color: #35554e; padding: 3px 10px; border-radius: 999px;
    background: rgba(255, 255, 255, 0.7); }
  h1 { font-size: 54px; line-height: 58px; font-weight: 800; letter-spacing: -1.5px; color: #0b2a24; }
  .lead { font-size: 19px; line-height: 29px; color: #35554e; }
  .ticks { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 12px; font-size: 17px;
    font-weight: 550; }
  .ticks li { display: flex; align-items: center; gap: 10px; }
  .pills { display: flex; flex-wrap: wrap; gap: 8px; }
  .pills span { padding: 6px 12px; border-radius: 999px; background: #fff; font-size: 14px; font-weight: 600;
    color: #35554e; }
  .window { position: relative; flex: none; width: 960px; border-radius: 14px; background: #fff; overflow: hidden;
    box-shadow: 0 30px 70px rgba(11, 42, 36, 0.22), 0 0 0 1px rgba(11, 42, 36, 0.08); }
  .window__bar { height: 38px; background: #f4f4f4; border-bottom: 1px solid #e3e3e3; display: flex;
    align-items: center; gap: 8px; padding: 0 14px; }
  .window__dot { width: 11px; height: 11px; border-radius: 50%; }
  .window__url { margin-left: 16px; padding: 3px 14px; border-radius: 7px; background: #fff; font-size: 12px;
    color: #616161; box-shadow: 0 0 0 1px #e3e3e3; }
  .window img { display: block; width: 960px; }
  .features { position: relative; flex: none; display: grid; grid-template-columns: 1fr 1fr; gap: 14px;
    width: 900px; }
  .feature { background: #fff; border-radius: 16px; padding: 22px; display: flex; gap: 14px;
    box-shadow: 0 1px 0 rgba(11, 42, 36, 0.06), 0 0 0 1px rgba(11, 42, 36, 0.06); }
  .feature__icon { width: 44px; height: 44px; border-radius: 9px; background: #e6f4f1; display: inline-flex;
    align-items: center; justify-content: center; flex: none; }
  .feature__title { font-size: 18px; font-weight: 700; color: #0b2a24; }
  .feature__text { font-size: 15px; line-height: 22px; color: #35554e; margin-top: 4px; }
`;

function svg(paths: string, size: number, colour: string, width = 2): string {
  return `<svg width="${String(size)}" height="${String(size)}" viewBox="0 0 24 24" fill="none" stroke="${colour}"
    stroke-width="${String(width)}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
}

const BAG_CHECK = '<path d="M4 9h16l-1.5 11h-13z"/><path d="M8 9a4 4 0 0 1 8 0"/><path d="M9.5 14.5 11 16l3.5-3.5"/>';
const TICK = svg('<path d="m5 12 5 5 9-10"/>', 20, '#0f766e', 2.6);

function page(theme: Theme, side: string, right: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
    <link rel="stylesheet" href="https://cdn.shopify.com/static/fonts/inter/v4/styles.css">
    <style>${CSS}</style></head><body>
    <div class="slide" style="background: ${theme.background}">
      <div class="circle" style="background: ${theme.circle}"></div>
      <div class="side">
        <div class="brand">
          <span class="brand__tile">${svg(BAG_CHECK, 24, '#fff')}</span>
          <span class="brand__name">Staff Store Manager</span>
          <span class="brand__label">Shopify app</span>
        </div>
        ${side}
      </div>
      ${right}
    </div></body></html>`;
}

function ticks(items: string[]): string {
  return `<ul class="ticks">${items.map((item) => `<li>${TICK}${item}</li>`).join('')}</ul>`;
}

function pills(items: string[]): string {
  return `<div class="pills">${items.map((item) => `<span>${item}</span>`).join('')}</div>`;
}

function browserWindow(url: string, png: Buffer): string {
  const dot = (colour: string) => `<span class="window__dot" style="background: ${colour}"></span>`;
  return `<div class="window">
    <div class="window__bar">${dot('#ff5f57')}${dot('#febc2e')}${dot('#28c840')}
      <span class="window__url">${url}</span></div>
    <img alt="" src="data:image/png;base64,${png.toString('base64')}">
  </div>`;
}

/** Slide 1: the overview of the demo store. `overview` is a 1440×1080 screenshot. */
export function coverSlide(overview: Buffer): string {
  return page(
    MINT,
    `<h1>A private staff store, built into Shopify</h1>
    <p class="lead">Employee and trade customers get their own allowances, order limits and products. Checkout
      enforces every rule.</p>
    ${ticks([
      'Allowances that reset each month or quarter',
      'Store credit and top-ups, all in an audit log',
      'Collections locked by customer tag',
      'CSV import with a 24-hour undo',
    ])}
    ${pills(['React Router', 'Polaris', 'Shopify Functions', 'Admin GraphQL', 'Postgres'])}`,
    browserWindow('admin / fernhill-supply / apps / staff-store', overview),
  );
}

/** Slide 2: the checkout preview. `preview` is a 1440×840 screenshot. */
export function previewSlide(preview: Buffer): string {
  return page(
    LAVENDER,
    `<h1>Checkout says no, and says why</h1>
    <p class="lead">A Shopify Function checks every cart in milliseconds. Shoppers see what to change; owners can
      test any cart first.</p>
    ${ticks([
      'Per-product and per-order caps',
      'Group-only collections',
      'Warn-only mode for a trial week',
      'Messages in your own words',
    ])}`,
    browserWindow('admin / fernhill-supply / apps / staff-store / preview', preview),
  );
}

const FEATURES: { icon: string; title: string; text: string }[] = [
  {
    icon: '<rect x="3" y="6" width="18" height="13" rx="2"/><path d="M3 10h18M16 14.5h2"/>',
    title: 'Allowances',
    text: 'Month, quarter or year, tracked or as store credit',
  },
  {
    icon: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
    title: 'Locked collections',
    text: 'Only chosen groups can buy them',
  },
  {
    icon: '<path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z"/>',
    title: 'Checkout rules',
    text: 'Product and order caps, checked by a Function',
  },
  {
    icon: '<path d="M12 16V4M7 9l5-5 5 5"/><path d="M4 16v4h16v-4"/>',
    title: 'CSV import',
    text: 'Preview every row, undo for 24 hours',
  },
  {
    icon: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    title: 'Audit log',
    text: 'Every change with who and when, exportable',
  },
  {
    icon: '<circle cx="12" cy="8" r="4"/><path d="M4 21c1-4 4-6 8-6s7 2 8 6"/>',
    title: 'Staff account page',
    text: 'Balance and history in the storefront',
  },
];

/** Slide 3: what the app does, with the number of tests in each suite. */
export function featuresSlide(counts: TestCounts): string {
  const features = FEATURES.map(
    (feature) => `<div class="feature">
      <span class="feature__icon">${svg(feature.icon, 22, '#0f766e')}</span>
      <div><div class="feature__title">${feature.title}</div><div class="feature__text">${feature.text}</div></div>
    </div>`,
  ).join('');
  return page(
    SAND,
    `<h1>Everything a staff store needs</h1>
    <p class="lead">Built and tested end to end: ${String(counts.unit)} unit, ${String(counts.function)} Function,
      ${String(counts.integration)} integration and ${String(counts.browser)} browser tests.</p>
    ${pills(['TypeScript', 'Prisma', 'Playwright', 'Vitest', 'Docker'])}`,
    `<div class="features">${features}</div>`,
  );
}
