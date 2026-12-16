/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_SENTRY_DSN?: string;
  readonly VITE_APP_VERSION: string;
  readonly VITE_WALLETCONNECT_PROJECT_ID?: string;
}
