import { z } from 'zod';
import { loadBackendEnvironment } from './load-env.js';

loadBackendEnvironment();

function createEnvironmentSchema(production: boolean) {
  const courierFee = z.string().regex(/^[1-9]\d*$/).refine(
    (value) => Number.isSafeInteger(Number(value)),
    'must be a positive safe integer in kobo',
  );
  const originList = z.string().min(1).transform((value, context) => {
    const origins = value.split(',').map((origin) => origin.trim());
    for (const origin of origins) {
      try {
        const parsed = new URL(origin);
        if (!['http:', 'https:'].includes(parsed.protocol) || parsed.origin !== origin || parsed.username || parsed.password) {
          throw new Error();
        }
        if (production && parsed.protocol !== 'https:') throw new Error();
      } catch {
        context.addIssue({ code: z.ZodIssueCode.custom, message: 'must contain valid origins (HTTPS in production)' });
        return z.NEVER;
      }
    }
    return origins;
  });
  const allowedOriginList = z.string().optional().transform((value, context) => {
    if (!value) return [];
    const origins = value.split(',').map((origin) => origin.trim());
    for (const origin of origins) {
      if (origin === 'https://*.vercel.app') continue;
      try {
        const parsed = new URL(origin);
        const localHttp = parsed.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(parsed.hostname);
        if (!['http:', 'https:'].includes(parsed.protocol) || parsed.origin !== origin || parsed.username || parsed.password
          || (production && parsed.protocol !== 'https:' && !localHttp)) {
          throw new Error();
        }
      } catch {
        context.addIssue({ code: z.ZodIssueCode.custom, message: 'must contain valid origins or https://*.vercel.app' });
        return z.NEVER;
      }
    }
    return origins;
  });

  return z.object({
    JWT_SECRET: z.string().min(32).refine(
      (value) => !/(replace|change.?me|example|placeholder)/i.test(value),
      'must not be a placeholder value',
    ),
    OTP_ENCRYPTION_KEY: z.string().min(32)
      .refine((value) => Buffer.byteLength(value, 'utf8') >= 32)
      .refine((value) => !/(replace|change.?me|example|placeholder)/i.test(value), 'must not be a placeholder value'),
    CORS_ORIGIN: originList.optional(),
    WEB_ORIGIN: originList.optional(),
    ALLOWED_ORIGINS: allowedOriginList,
    NEXT_PUBLIC_API_URL: z.string().url().refine((value) => {
      const parsed = new URL(value);
      const isOrigin = parsed.origin === value.replace(/\/$/, '') && !parsed.username && !parsed.password && parsed.pathname === '/' && !parsed.search && !parsed.hash;
      const isSecure = parsed.protocol === 'https:' || (!production && parsed.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(parsed.hostname));
      return isOrigin && isSecure;
    }, 'must be HTTPS in production and a valid URL in development'),
    COURIER_FEE_KOBO: production ? courierFee : courierFee.default('150000'),
    JWT_EXPIRES_IN: z.string().default('12h'),
    TRUST_PROXY: (production ? z.string().min(1) : z.string().default('loopback')).transform((value) => /^\d+$/.test(value) ? Number(value) : value),
    SOCKET_IO_TRANSPORTS: z.string().default('websocket,polling').transform((value, context) => {
      const transports = value.split(',').map((transport) => transport.trim());
      if (transports.length === 0 || transports.some((transport) => !['websocket', 'polling'].includes(transport))) {
        context.addIssue({ code: z.ZodIssueCode.custom, message: 'must be a comma-separated list of websocket and/or polling' });
        return z.NEVER;
      }
      return transports as ('websocket' | 'polling')[];
    }),
  });
}

export function validateRuntimeEnvironment(environment: NodeJS.ProcessEnv = process.env) {
  const production = environment.NODE_ENV === 'production';
  const parsed = createEnvironmentSchema(production).safeParse(environment);
  if (!parsed.success) {
    const invalidVariables = [...new Set(parsed.error.issues.map((issue) => issue.path.join('.')))];
    throw new Error(`Invalid runtime configuration: ${invalidVariables.join(', ')}`);
  }
  const origins = [...new Set([
    ...(parsed.data.ALLOWED_ORIGINS ?? []),
    ...(parsed.data.CORS_ORIGIN ?? []),
    ...(parsed.data.WEB_ORIGIN ?? []),
    'https://laundry-map-alpha.vercel.app',
    'http://localhost:3000',
    'http://localhost:3001',
    'http://127.0.0.1:3000',
    'https://*.vercel.app',
  ])];
  const paymentRedirectOrigin = parsed.data.WEB_ORIGIN?.[0]
    ?? parsed.data.CORS_ORIGIN?.[0]
    ?? parsed.data.ALLOWED_ORIGINS?.find((origin) => origin !== 'https://*.vercel.app')
    ?? 'https://laundry-map-alpha.vercel.app';
  const isAllowedOrigin = (origin: string | undefined) => {
    if (!origin) return true;
    if (origins.includes(origin)) return true;
    if (!origins.includes('https://*.vercel.app')) return false;
    try {
      const parsedOrigin = new URL(origin);
      return parsedOrigin.protocol === 'https:'
        && parsedOrigin.origin === origin
        && parsedOrigin.hostname.endsWith('.vercel.app');
    } catch {
      return false;
    }
  };
  return {
    ...parsed.data,
    ALLOWED_ORIGINS: origins,
    WEB_ORIGIN: origins,
    paymentRedirectOrigin,
    isAllowedOrigin,
    production,
    socketTransports: parsed.data.SOCKET_IO_TRANSPORTS,
  };
}

export const config = validateRuntimeEnvironment();