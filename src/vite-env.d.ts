/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_CONTACT_EMAIL?: string;
  readonly VITE_DISABLE_DEMO_MODE?: string;
  readonly VITE_ENABLE_EMAIL_PASSWORD_AUTH?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

declare const __DISABLE_DEMO_MODE__: boolean | undefined;
declare const __ENABLE_LOCAL_DEMO__: boolean | undefined;
