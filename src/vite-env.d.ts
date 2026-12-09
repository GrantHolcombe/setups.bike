/// <reference types="vite/client" />

interface ImportMetaEnv {
  // Google sign-in client for `npm start` (.env.development); production uses the default in index.tsx
  readonly VITE_GOOGLE_CLIENT_ID?: string
}
