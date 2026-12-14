import type { Config } from '@react-router/dev/config';
import { vercelPreset } from '@vercel/react-router/vite';

export default {
  future: {
    // Route middleware: the public demo's gate (app/services/public-demo.server.ts) runs before every loader and
    // action. Outside the public demo it only calls through.
    v8_middleware: true,
  },
  // Vercel sets VERCEL=1 when it builds; everywhere else the build stays as react-router-serve expects it.
  presets: process.env.VERCEL ? [vercelPreset()] : [],
} satisfies Config;
