import type { Config } from '@react-router/dev/config';

export default {
  future: {
    // Route middleware: the public demo's gate (app/services/public-demo.server.ts) runs before every loader and
    // action. Outside the public demo it only calls through.
    v8_middleware: true,
  },
} satisfies Config;
