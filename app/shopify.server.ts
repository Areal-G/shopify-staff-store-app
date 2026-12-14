import '@shopify/shopify-app-react-router/adapters/node';
import { randomBytes } from 'node:crypto';
import { ApiVersion, AppDistribution, shopifyApp } from '@shopify/shopify-app-react-router/server';
import { PrismaSessionStorage } from '@shopify/shopify-app-session-storage-prisma';
// db.server checks first that a demo runs only where it may (demo-mode.server.ts).
import prisma from './db.server';
import { isDemoMode, isPublicDemo } from './services/demo.server';

// Demo mode never talks to Shopify, so it runs without the CLI's credentials. Webhooks are still
// verified with HMAC against SHOPIFY_API_SECRET (the tests set their own); without one, a random secret per
// process means nobody can sign a webhook for it. The public demo always uses a random secret and keeps no
// sessions: it has no Shopify login to keep them for.
const demo = isDemoMode();
const publicDemo = isPublicDemo();

type SessionStorage = NonNullable<Parameters<typeof shopifyApp>[0]['sessionStorage']>;

/** Stores nothing and finds nothing, so no Shopify session can exist in the public demo. */
const noSessions: SessionStorage = {
  storeSession: () => Promise.resolve(false),
  loadSession: () => Promise.resolve(undefined),
  deleteSession: () => Promise.resolve(true),
  deleteSessions: () => Promise.resolve(true),
  findSessionsByShop: () => Promise.resolve([]),
};

const shopify = shopifyApp({
  apiKey: publicDemo ? 'demo-api-key' : process.env.SHOPIFY_API_KEY || (demo ? 'demo-api-key' : undefined),
  apiSecretKey: publicDemo
    ? randomBytes(32).toString('hex')
    : process.env.SHOPIFY_API_SECRET || (demo ? randomBytes(32).toString('hex') : ''),
  apiVersion: ApiVersion.October26,
  scopes: process.env.SCOPES?.split(','),
  appUrl: process.env.SHOPIFY_APP_URL || (demo ? 'http://localhost:3000' : ''),
  authPathPrefix: '/auth',
  sessionStorage: publicDemo ? noSessions : new PrismaSessionStorage(prisma),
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
