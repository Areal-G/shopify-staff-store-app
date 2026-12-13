// Money is an integer count of the currency's minor unit (cents for USD, yen for JPY, fils for KWD).
// Shopify sends amounts as decimal strings ("74.99"); they are converted here with string arithmetic,
// never through floating point, because 74.99 * 100 is 7498.999999999999.
//
// This file is shared by the admin app and the checkout Function, so it uses no Intl and no BigInt
// (the Function runs in a small JavaScript engine compiled to WebAssembly).

const ZERO_DECIMAL = new Set([
  'BIF',
  'CLP',
  'DJF',
  'GNF',
  'ISK',
  'JPY',
  'KMF',
  'KRW',
  'PYG',
  'RWF',
  'UGX',
  'VND',
  'VUV',
  'XAF',
  'XOF',
  'XPF',
]);
const THREE_DECIMAL = new Set(['BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND']);

/** Largest amount accepted anywhere in the app: 10 million in major units, well inside a Postgres int. */
export const MAX_MINOR = 1_000_000_000;

export function minorDigits(currency: string): number {
  const code = currency.toUpperCase();
  if (ZERO_DECIMAL.has(code)) return 0;
  if (THREE_DECIMAL.has(code)) return 3;
  return 2;
}

const DECIMAL = /^(-?)(\d+)(?:\.(\d+))?$/;

/**
 * Converts a decimal string to minor units. Extra decimals are rounded half away from zero
 * ("0.125" USD is 13 cents). Returns null for anything that is not a plain decimal or is too large.
 */
export function decimalToMinor(amount: string, currency: string): number | null {
  const match = DECIMAL.exec(amount.trim());
  if (!match) return null;
  const negative = match[1] === '-';
  const whole = match[2] ?? '0';
  const fraction = match[3] ?? '';
  const digits = minorDigits(currency);

  const kept = (fraction + '0'.repeat(digits)).slice(0, digits);
  const roundUp = fraction.length > digits && Number(fraction.charAt(digits)) >= 5;

  const wholeTrimmed = whole.replace(/^0+(?=\d)/, '');
  if (wholeTrimmed.length > 12) return null;

  let minor = Number(wholeTrimmed + kept);
  if (roundUp) minor += 1;
  if (!Number.isSafeInteger(minor) || minor > MAX_MINOR) return null;
  return negative && minor !== 0 ? -minor : minor;
}

/** 1234 USD -> "12.34", -5 USD -> "-0.05", 1234 JPY -> "1234". */
export function minorToDecimal(minor: number, currency: string): string {
  if (!Number.isSafeInteger(minor)) throw new RangeError(`Not an integer amount: ${String(minor)}`);
  const digits = minorDigits(currency);
  const negative = minor < 0;
  const abs = String(Math.abs(minor));
  if (digits === 0) return (negative ? '-' : '') + abs;
  const padded = abs.padStart(digits + 1, '0');
  const whole = padded.slice(0, padded.length - digits);
  const fraction = padded.slice(padded.length - digits);
  return `${negative ? '-' : ''}${whole}.${fraction}`;
}

const SYMBOLS: Record<string, string> = {
  USD: '$',
  CAD: '$',
  AUD: '$',
  NZD: '$',
  EUR: '€',
  GBP: '£',
  JPY: '¥',
  INR: '₹',
};

/**
 * A plain formatter for places without Intl (the Function's error messages):
 * "$1,234.50", "€20.00", "1,500.000 KWD".
 */
export function formatMinorPlain(minor: number, currency: string): string {
  const code = currency.toUpperCase();
  const decimal = minorToDecimal(Math.abs(minor), code);
  const [whole = '0', fraction] = decimal.split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const body = fraction === undefined ? grouped : `${grouped}.${fraction}`;
  const sign = minor < 0 ? '-' : '';
  const symbol = SYMBOLS[code];
  return symbol ? `${sign}${symbol}${body}` : `${sign}${body} ${code}`;
}
