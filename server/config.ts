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
  const appUrl = env.APP_URL ?? 'http://localhost:5173';
  const https = appUrl.startsWith('https://');
  return {
    lichessHost: env.LICHESS_HOST ?? 'https://lichess.org',
    appUrl,
    oauthClientId: env.OAUTH_CLIENT_ID ?? 'lichess-api-ui',
    oauthRedirectUrl: env.OAUTH_REDIRECT_URL ?? `${appUrl}/api/auth/callback`,
    scopes: (env.OAUTH_SCOPES ?? 'challenge:bulk racer:write web:mod').split(' ').filter(Boolean),
    databaseUrl: env.DATABASE_URL ?? 'file:local.db',
    databaseAuthToken: env.DATABASE_AUTH_TOKEN,
    tokenEncryptionKey: env.TOKEN_ENCRYPTION_KEY ?? DEV_ENCRYPTION_KEY,
    cookieSecure: env.COOKIE_SECURE ? env.COOKIE_SECURE === 'true' : https,
    sessionTtlMs: 30 * 24 * 60 * 60 * 1000,
    migrateOnStart: env.MIGRATE_ON_START ? env.MIGRATE_ON_START === 'true' : env.NODE_ENV !== 'production',
  };
}
