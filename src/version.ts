declare const __APP_VERSION__: string;
declare const __BUILD_DATE__: string;

const fallbackVersion = '1.0.0';
const fallbackBuildDate = new Date().toISOString().slice(0, 10);

export const APP_VERSION = typeof __APP_VERSION__ === 'undefined' ? fallbackVersion : __APP_VERSION__;
export const appVersion = APP_VERSION;
export const VERSION = APP_VERSION;
export const version = APP_VERSION;

export const BUILD_DATE = typeof __BUILD_DATE__ === 'undefined' ? fallbackBuildDate : __BUILD_DATE__;
export const buildDate = BUILD_DATE;
export const BUILD_TIME = BUILD_DATE;
export const buildTime = BUILD_DATE;

export const DEPLOYMENT_DATE = BUILD_DATE;
export const deploymentDate = DEPLOYMENT_DATE;
export const DEPLOYED_AT = BUILD_DATE;
export const deployedAt = BUILD_DATE;
