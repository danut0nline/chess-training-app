import { isValidEncryptionKey } from './crypto.ts';

export interface Config {
  lichessHost: string;
  appUrl: string;
  oauthClientId: string;
  oauthRedirectUrl: string;
  scopes: string[];
  databaseUrl: string;
  databaseAuthToken?: string;
  tokenEncryptionKey: string;
  cookieSecure: boolean;
  sessionTtlMs: number;
  migrateOnStart: boolean;
}

// Only used for local development when no key is configured.
const DEV_ENCRYPTION_KEY = 'ZGV2LW9ubHktbm90LWEtcmVhbC1zZWNyZXQta2V5ISE=';

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const appUrl = env.APP_URL ?? `http://localhost:${env.PORT ?? '8080'}`;
  const https = appUrl.startsWith('https://');
  const isProduction = env.NODE_ENV === 'production';

  // SEC-08: a production deployment must be served over TLS so the session
  // cookie can carry `Secure`.
  if (isProduction && !https) {
    throw new Error('APP_URL must start with https:// in production');
  }

  // SEC-02: never fall back to the published development key in production,
  // and reject any key that is not 32 bytes of base64 (SEC-09).
  const configuredKey = env.TOKEN_ENCRYPTION_KEY?.trim() || undefined;
  const tokenEncryptionKey = configuredKey ?? (isProduction ? undefined : DEV_ENCRYPTION_KEY);
  if (!tokenEncryptionKey || !isValidEncryptionKey(tokenEncryptionKey)) {
    throw new Error(
      `TOKEN_ENCRYPTION_KEY must be set to a 32-byte base64 value${isProduction ? ' in production' : ''}`,
    );
  }

  return {
    lichessHost: env.LICHESS_HOST ?? 'https://lichess.org',
    appUrl,
    oauthClientId: env.OAUTH_CLIENT_ID ?? 'lichess-api-ui',
    oauthRedirectUrl: env.OAUTH_REDIRECT_URL ?? `${appUrl}/api/auth/callback`,
    scopes: (env.OAUTH_SCOPES ?? '').split(' ').filter(Boolean),
    databaseUrl: env.TURSO_DATABASE_URL ?? 'file:local.db',
    databaseAuthToken: env.TURSO_AUTH_TOKEN,
    tokenEncryptionKey,
    cookieSecure: env.COOKIE_SECURE ? env.COOKIE_SECURE === 'true' : https,
    sessionTtlMs: 30 * 24 * 60 * 60 * 1000,
    migrateOnStart: env.MIGRATE_ON_START ? env.MIGRATE_ON_START === 'true' : env.NODE_ENV !== 'production',
  };
}
