# extension Cloudflare Sync Worker

Shared Cloudflare Worker for extension sync. Session Switcher uses the
`session-switcher` app namespace and stores `window`, `macos`, and `mobile` as
fully separate profiles.

## Getting Started

### 1. Installation
Install dependencies in this directory:
```bash
npm install
```

### 2. Create R2 Bucket
Create the R2 bucket where the state files will be securely stored:
```bash
npx wrangler r2 bucket create extension-sync
```

### 3. Set API Token
Set a strong secret authorization token of your choice. This token must be entered into the Extension settings under "API Code".
```bash
npx wrangler secret put SYNC_API_KEY
```

### 4. Deploy
Deploy the worker to your Cloudflare account:
```bash
npm run deploy
```

Once successfully deployed, enter the Worker URL
`https://extension.<your-subdomain>.workers.dev` in the Session Switcher popup.

## Sync model

- App path: `/sync/session-switcher/state`
- Profiles: `window`, `macos`, `mobile`
- Push/Pull only affects the active profile.
- `profile.settings.siteVolumes` stores only hostname volumes different from `100%`.
- Auto sync runs by default after local changes when Worker URL and API code
  are configured.
- Session Switcher now pushes profiles as an opaque `{ "encrypted": "..." }`
  payload (AES-GCM, client-side). The worker stores and returns it unchanged —
  it is never decrypted server-side.
