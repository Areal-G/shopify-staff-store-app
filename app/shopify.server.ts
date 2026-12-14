import '@shopify/shopify-app-react-router/adapters/node';
import { randomBytes } from 'node:crypto';
import { ApiVersion, AppDistribution, shopifyApp } from '@shopify/shopify-app-react-router/server';
import { PrismaSessionStorage } from '@shopify/shopify-app-session-storage-prisma';
import prisma from './db.server';
import { assertDemoModeIsLocal, isDemoMode } from './services/demo.server';

assertDemoModeIsLocal();

// Demo mode never talks to Shopify, so it runs without the CLI's credentials. Webhooks are still
// verified with HMAC against SHOPIFY_API_SECRET (the tests set their own); without one, a random secret per
// process means nobody can sign a webhook for it.
const demo = isDemoMode();

const shopify = shopifyApp({
  apiKey: process.env.SHOPIFY_API_KEY || (demo ? 'demo-api-key' : undefined),
  apiSecretKey: process.env.SHOPIFY_API_SECRET || (demo ? randomBytes(32).toString('hex') : ''),
  apiVersion: ApiVersion.October26,
  scopes: process.env.SCOPES?.split(','),
  appUrl: process.env.SHOPIFY_APP_URL || (demo ? 'http://localhost:3000' : ''),
  authPathPrefix: '/auth',
  sessionStorage: new PrismaSessionStorage(prisma),
  distribution: AppDistribution.AppStore,
  future: {
    expiringOfflineAccessTokens: true,
  },
  ...(process.env.SHOP_CUSTOM_DOMAIN ? { customShopDomains: [process.env.SHOP_CUSTOM_DOMAIN] } : {}),
});

export default shopify;
export const apiVersion = ApiVersion.October26;
export const addDocumentResponseHeaders = shopify.addDocumentResponseHeaders;
export const authenticate = shopify.authenticate;
export const unauthenticated = shopify.unauthenticated;
export const login = shopify.login;
export const registerWebhooks = shopify.registerWebhooks;
export const sessionStorage = shopify.sessionStorage;
