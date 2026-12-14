import { describe, expect, it } from 'vitest';
import { bagQuery, productQuery, proxyCustomerId } from '../../app/lib/storefront-params';

const params = (query: string) => new URLSearchParams(query);

describe('the app proxy query strings', () => {
  it('turns the signed customer id into a gid, and anything else into signed out', () => {
    expect(proxyCustomerId(params('logged_in_customer_id=7001'))).toBe('gid://shopify/Customer/7001');
    expect(proxyCustomerId(params('logged_in_customer_id='))).toBeNull();
    expect(proxyCustomerId(params('logged_in_customer_id=7001 OR 1'))).toBeNull();
    expect(proxyCustomerId(params(''))).toBeNull();
  });

  it('reads a bag total in minor units with an ISO currency', () => {
    expect(bagQuery(params('bag_total=16500&bag_currency=USD'))).toEqual({ totalCents: 16500, currency: 'USD' });
    expect(bagQuery(params('bag_total=165.00&bag_currency=USD'))).toBeNull();
    expect(bagQuery(params('bag_total=-1&bag_currency=USD'))).toBeNull();
    expect(bagQuery(params('bag_total=100&bag_currency=usd'))).toBeNull();
    expect(bagQuery(params('bag_total=999999999999999&bag_currency=USD'))).toBeNull();
  });

  it('reads the product, keeps only numeric collection ids, and lowercases tags', () => {
    expect(
      productQuery(params('product=8001&title=Chef%20jacket&collections=4101,x,4102&tags=Staff,%20VIP%20,')),
    ).toEqual({
      product: {
        id: 'gid://shopify/Product/8001',
        title: 'Chef jacket',
        collectionIds: ['gid://shopify/Collection/4101', 'gid://shopify/Collection/4102'],
      },
      tags: ['staff', 'vip'],
    });
  });

  it('needs a numeric product id, and names a product without a title', () => {
    expect(productQuery(params('product=abc'))).toBeNull();
    expect(productQuery(params('product=8001'))?.product.title).toBe('This product');
  });

  it('caps the lists so a long query cannot make the check slow', () => {
    const many = Array.from({ length: 400 }, (_, index) => String(index)).join(',');
    const query = productQuery(params(`product=1&collections=${many}&tags=${many}`));
    expect(query?.product.collectionIds).toHaveLength(100);
    expect(query?.tags).toHaveLength(250);
  });
});
