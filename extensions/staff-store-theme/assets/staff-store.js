// The Staff Store theme blocks. Each block is an empty element the theme renders; this script asks the
// app (through the app proxy at /apps/staff-store) what to show and fills it in. Everything from the
// server goes into the page as text, never as HTML. Checked by TypeScript (tsconfig.json beside it).

(() => {
  /** @typedef {import('../../../shared/storefront').AllowanceAnswer} AllowanceAnswer */
  /** @typedef {import('../../../shared/storefront').StorefrontBalance} StorefrontBalance */
  /** @typedef {import('../../../shared/storefront').StorefrontPerk} StorefrontPerk */
  /** @typedef {import('../../../shared/storefront').StorefrontHistoryLine} StorefrontHistoryLine */
  /** @typedef {import('../../../shared/storefront').BagCheck} BagCheck */
  /** @typedef {import('../../../shared/storefront').ProductAccess} ProductAccess */
  /** @typedef {{ total_price: number; currency: string; item_count: number }} ShopifyCart */

  const PROXY = 'apps/staff-store';
  const ADD_TO_CART = 'form[action*="/cart/add"] [type="submit"], form[action*="/cart/add"] .shopify-payment-button';
  const TONE_WORD = { ok: '', low: 'Low', over: 'Over' };

  /**
   * A URL on the shop's own domain, under its locale root ("/" or "/fr/").
   * @param {string} root
   * @param {string} path
   * @param {Record<string, string>} [query]
   */
  function shopUrl(root, path, query = {}) {
    const url = new URL(`${root.endsWith('/') ? root : `${root}/`}${path}`, window.location.origin);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
    return url.toString();
  }

  /**
   * @param {string} root
   * @param {string} path
   * @param {Record<string, string>} [query]
   */
  function proxyUrl(root, path, query = {}) {
    return shopUrl(root, `${PROXY}/${path}`, query);
  }

  /**
   * @param {string} url
   * @returns {Promise<unknown>}
   */
  async function getJson(url) {
    const response = await fetch(url, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error(`${url} answered ${String(response.status)}`);
    return /** @type {unknown} */ (await response.json());
  }

  /**
   * @template {keyof HTMLElementTagNameMap} K
   * @param {K} tag
   * @param {string} [className]
   * @param {string} [text]
   * @returns {HTMLElementTagNameMap[K]}
   */
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  /**
   * A progress bar whose fill and words say the same thing: "Low" and "Over" are always written out.
   * @param {number} percent
   * @param {string} label
   * @param {'ok' | 'low' | 'over'} tone
   */
  function bar(percent, label, tone) {
    const track = el('div', `ssa-bar ssa-${tone}`);
    track.setAttribute('role', 'img');
    track.setAttribute('aria-label', label);
    const fill = el('div', 'ssa-bar__fill');
    fill.style.width = `${String(Math.min(100, Math.max(0, percent)))}%`;
    track.append(fill);
    return track;
  }

  /** @param {StorefrontPerk[]} perks */
  function perkList(perks) {
    const list = el('ul', 'ssa-perks');
    for (const perk of perks) {
      const item = el('li', `ssa-perk ssa-perk--${perk.kind}`);
      const mark = el('span', 'ssa-perk__mark');
      mark.setAttribute('aria-hidden', 'true');
      item.append(mark, perk.text);
      list.append(item);
    }
    return list;
  }

  /** @param {StorefrontHistoryLine[]} lines */
  function historyList(lines) {
    const list = el('ul', 'ssa-history');
    for (const line of lines) {
      const item = el('li', 'ssa-history__line');
      const what = el('div');
      what.append(el('p', 'ssa-strong', line.title), el('p', 'ssa-muted', line.detail));
      item.append(what, el('p', line.added ? 'ssa-amount ssa-added' : 'ssa-amount', line.amount));
      list.append(item);
    }
    return list;
  }

  /**
   * @param {StorefrontBalance} balance
   * @param {string} period
   */
  function balanceRows(balance, period) {
    const figure = el('p', 'ssa-figure');
    figure.append(el('span', 'ssa-figure__amount', balance.left), el('span', 'ssa-muted', `left to spend ${period}`));
    const word = TONE_WORD[balance.tone];
    if (word) figure.append(el('span', `ssa-chip ssa-${balance.tone}`, word));
    const legend = el('p', 'ssa-legend ssa-muted');
    legend.append(el('span', '', `${balance.used} used`), el('span', '', `${balance.total} ${period}`));
    return [figure, bar(balance.usedPercent, `${balance.used} used of ${balance.total}`, balance.tone), legend];
  }

  /**
   * The link to the staff collection, when the merchant picked one.
   * @param {HTMLElement} block
   */
  function collectionLink(block) {
    const { link, linkText } = block.dataset;
    if (!link) return null;
    const anchor = el('a', 'ssa-link', linkText || 'Shop the staff collection');
    anchor.href = link;
    return anchor;
  }

  /**
   * The compact "team store" card: the heading, what is left and the link. Perks stand in for the amount
   * in groups without an allowance.
   * @param {HTMLElement} block
   * @param {AllowanceAnswer & { show: true }} answer
   */
  function renderCompact(block, answer) {
    block.append(el('h2', 'ssa-title', block.dataset.heading || 'Team store'));
    if (answer.balance) {
      const figure = el('p', 'ssa-figure');
      figure.append(
        el('span', 'ssa-figure__amount', answer.balance.left),
        el('span', 'ssa-muted', `left to spend ${answer.period}`),
      );
      const word = TONE_WORD[answer.balance.tone];
      if (word) figure.append(el('span', `ssa-chip ssa-${answer.balance.tone}`, word));
      block.append(figure);
    } else if (answer.perks.length) {
      block.append(perkList(answer.perks));
    }
    const link = collectionLink(block);
    if (link) block.append(link);
  }

  /** @param {HTMLElement} block */
  async function renderAllowance(block) {
    const answer = /** @type {AllowanceAnswer} */ (await getJson(proxyUrl(block.dataset.root ?? '/', 'allowance')));
    if (!answer.show) return;
    if (block.dataset.layout === 'compact') {
      renderCompact(block, answer);
      block.hidden = false;
      return;
    }
    const head = el('div', 'ssa-head');
    head.append(el('h2', 'ssa-title', block.dataset.heading || 'My staff allowance'));
    if (answer.resets) head.append(el('p', 'ssa-muted', answer.resets));
    block.append(head);
    if (answer.balance) block.append(...balanceRows(answer.balance, answer.period));
    if (answer.perks.length) block.append(perkList(answer.perks));
    if (block.dataset.history === 'true' && answer.history.length) block.append(historyList(answer.history));
    const link = collectionLink(block);
    if (link) block.append(link);
    block.hidden = false;
  }

  /** @param {HTMLElement} block */
  async function renderBag(block) {
    const cart = /** @type {ShopifyCart} */ (await getJson(shopUrl(block.dataset.root ?? '/', 'cart.js')));
    if (cart.item_count === 0) return;
    const answer = /** @type {AllowanceAnswer} */ (
      await getJson(
        proxyUrl(block.dataset.root ?? '/', 'allowance', {
          bag_total: String(cart.total_price),
          bag_currency: cart.currency,
        }),
      )
    );
    if (!answer.show || !('bag' in answer) || !answer.bag) return;
    const check = answer.bag;
    const head = el('div', 'ssa-head');
    head.append(el('p', 'ssa-strong', 'Paid from your allowance'), el('p', 'ssa-strong ssa-num', check.paid));
    block.append(head, bar(check.paidPercent, `${check.paid} of what is left`, check.overBy ? 'over' : 'ok'));
    if (check.overBy) {
      const note = el('p', 'ssa-over-text');
      note.append(el('span', 'ssa-chip ssa-over', 'Over'), ` This bag is ${check.overBy} more than you have left.`);
      block.append(note);
    } else if (check.paidByCard) {
      block.append(el('p', 'ssa-muted', `The other ${check.paidByCard} is paid by card at checkout.`));
    } else {
      block.append(el('p', 'ssa-accent-text', `${check.leftAfter} left after this order`));
    }
    block.hidden = false;
  }

  /** @param {HTMLElement} embed */
  async function hideAddToCart(embed) {
    const { root = '/', product, title = '', collections = '' } = embed.dataset;
    if (!product) return;
    const access = /** @type {ProductAccess} */ (
      await getJson(proxyUrl(root, 'access', { product, title, collections }))
    );
    if (!access.hide) return;
    const buttons = document.querySelectorAll(ADD_TO_CART);
    for (const button of buttons) button.classList.add('ssa-hidden');
    const form = buttons[0]?.closest('form');
    if (form && access.message) {
      const note = el('p', 'ssa ssa-note', access.message);
      note.setAttribute('role', 'status');
      form.before(note);
    }
  }

  /**
   * The relative luminance of a computed "rgb(r, g, b)" colour, from 0 (black) to 1 (white).
   * @param {string} colour
   */
  function luminance(colour) {
    const channels = (colour.match(/\d+(\.\d+)?/g) ?? []).slice(0, 3).map(Number);
    if (channels.length < 3) return 0;
    const [r = 0, g = 0, b = 0] = channels.map((value) => {
      const c = value / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  /** @param {HTMLElement} embed */
  async function showPill(embed) {
    const position = embed.dataset.pill;
    if (position !== 'bottom-left' && position !== 'bottom-right') return;
    const answer = /** @type {AllowanceAnswer} */ (await getJson(proxyUrl(embed.dataset.root ?? '/', 'allowance')));
    if (!answer.show || !answer.balance) return;
    const pill = el('a', `ssa ssa-pill ssa-pill--${position}`, `${answer.balance.left} to spend`);
    pill.href = embed.dataset.account ?? '/account';
    // The pill goes on <body>, outside the embed, so it takes the embed's accent with it.
    pill.style.setProperty('--ssa-accent', getComputedStyle(embed).getPropertyValue('--ssa-accent'));
    document.body.append(pill);
    // Dark text on a light accent, white on a dark one, so the amount stays readable in any colour.
    if (luminance(getComputedStyle(pill).backgroundColor) > 0.4) pill.classList.add('ssa-pill--light');
    // Keep focused links near the bottom of the page from scrolling under the pill.
    document.documentElement.style.scrollPaddingBottom = '72px';
  }

  /**
   * Runs one block. A failure leaves that block hidden and says why in the console, without stopping the others.
   * @param {Promise<void>} work
   */
  function settle(work) {
    work.catch((/** @type {unknown} */ error) => {
      console.warn('[staff-store] a block could not load', error);
    });
  }

  function start() {
    for (const block of document.querySelectorAll('[data-staff-allowance]')) {
      if (block instanceof HTMLElement && !block.dataset.ready) {
        block.dataset.ready = 'true';
        settle(renderAllowance(block));
      }
    }
    for (const block of document.querySelectorAll('[data-staff-bag]')) {
      if (block instanceof HTMLElement && !block.dataset.ready) {
        block.dataset.ready = 'true';
        settle(renderBag(block));
      }
    }
    const embed = document.querySelector('[data-staff-embed]');
    if (embed instanceof HTMLElement && !embed.dataset.ready) {
      embed.dataset.ready = 'true';
      settle(hideAddToCart(embed));
      settle(showPill(embed));
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
  // The theme editor re-renders a section when its settings change.
  document.addEventListener('shopify:section:load', start);
})();
