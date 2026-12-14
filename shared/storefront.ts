// What the app proxy sends the theme blocks. Shared by the server (storefront.server.ts) and the blocks'
// script (extensions/staff-store-theme/assets/staff-store.js, which reads these types through JSDoc), so
// both sides agree on the shape. Amounts arrive already formatted in the store's currency.

export interface StorefrontPerk {
  text: string;
  /** A limit the group has, or a collection a rule opens to it. */
  kind: 'limit' | 'unlocked';
}

export interface StorefrontHistoryLine {
  title: string;
  detail: string;
  amount: string;
  /** Money added to the allowance (shown as +). */
  added: boolean;
}

export interface StorefrontBalance {
  left: string;
  leftCents: number;
  used: string;
  total: string;
  usedPercent: number;
  /** Always 'ok' for store credit: checkout has no cap there and the rest is paid by card. */
  tone: 'ok' | 'low' | 'over';
  /** The allowance is Shopify store credit: anything above it is paid by card, never stopped. */
  storeCredit: boolean;
}

export type StorefrontAllowance =
  | { show: false }
  | {
      show: true;
      group: string;
      period: string;
      resets: string | null;
      /** Null for a group without a spending allowance (limits only). */
      balance: StorefrontBalance | null;
      perks: StorefrontPerk[];
      history: StorefrontHistoryLine[];
    };

export interface BagCheck {
  paid: string;
  /** The share of what is left that the bag uses, 0 to 100. */
  paidPercent: number;
  leftAfter: string;
  /** How much the bag is over what is left: checkout will stop it (or warn, in Warn only). */
  overBy: string | null;
  /** Store credit groups: what the shopper pays by card above their credit. */
  paidByCard: string | null;
}

export interface ProductAccess {
  /** Hide Add to cart: a "Hide Add to cart" rule covers the product and the shopper may not buy it. */
  hide: boolean;
  message: string | null;
}

/** What /apps/staff-store/allowance answers: the allowance, plus the bag check when a bag was sent. */
export type AllowanceAnswer =
  StorefrontAllowance | (Extract<StorefrontAllowance, { show: true }> & { bag: BagCheck | null });
