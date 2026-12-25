# Shelby Capsule

**Sealed, budget-aware data shipping for the [Shelby S3 Gateway](https://docs.shelby.xyz/tools/s3-gateway).**

Shelby meters every object — and every multipart part — at a **10 MiB minimum**, and the free tier gives you
**10 GiB of storage and 10 GiB of egress per month**. Upload a folder of 300 small files and you have burned
**3 GiB** of quota on maybe 45 MiB of real data. The official console is a great generic S3 browser; it will not
stop that from happening.

Shelby Capsule is a different tool. It packs many files into **one sealed object**, shows you the bill *before*
you upload, and hands you a **zero-knowledge link** that opens in any browser — no account, no install, no server.

```
312 files / 48 MiB loose  →  3.1 GiB billed   (312 × 10 MiB minimum)
one capsule   / 48 MiB    →  50 MiB billed    →  save 3.0 GiB of your free tier
```

Everything runs in the browser. There is no backend, no database and no environment variable required — it is
a static Vite site, built to live on Vercel. Google sign-in and Drive backup are optional and off by default; the
live site ships a public OAuth Client ID so visitors get a one-click **Continue with Google** button, and forks on
another domain can override it with `VITE_GOOGLE_CLIENT_ID`.

---

## What you can do

- **Vault** — connect with a bucket-scoped Shelby access key, then list objects with real size vs. billed size,
  search, presigned download, delete, and a free-tier meter with a *rounding overhead* readout.
- **Create-key guide** — a step-by-step path through the Shelby console (Google login → bucket → Access keys),
  plus a paste box that pulls the `SHLB…` ID, `shelby_…` secret and optional bucket out of console notes, `.env`,
  rclone config, JSON or boto3 snippets and fills the form for you.
- **Saved connections** — *Remember on this device* stores a connection; the connect screen then offers one-click
  reconnect (and forget) instead of re-pasting keys.
- **Optional Google sign-in + Drive backup** — sign in with Google to identify yourself, then switch on backup to
  sync saved connections and capsule link keys through `shelby-capsule-sync.json` in your own Google Drive
  `appDataFolder`. Nothing is uploaded until you flip the switch; the app has no backend that ever sees the data.
  The console still creates your Shelby keys — no third-party app can do that for you.
- **Capsule builder** — drag files or whole folders, watch the live billing preview (loose vs. one capsule, share
  of the 10 GiB plan), pick a protection mode and seal + upload.
  - **Link key** *(recommended)* — AES-256-GCM with a random 256-bit key embedded in the share link's `#fragment`.
  - **Passphrase** — key derived from your passphrase with PBKDF2-SHA256 (600,000 rounds).
  - **Open capsule** — no encryption, for data that is already public.
- **Zero-knowledge sharing** — the recipient opens a single link. The signed download URL and the decryption key
  live after `#`, which browsers never send to a server. The capsule is downloaded, decrypted and verified locally.
- **Integrity** — every file is SHA-256 hashed into the manifest before upload; the viewer re-hashes the decrypted
  files and reports `SHA-256 manifest verified · n/n files intact`.
- **Self-contained viewer** — opens sealed or open capsules, prompts for a missing key/passphrase, verifies
  integrity and lets the recipient download individual files.

## How the capsule works (`.sbcap`)

```
offset  size  field
0       6     magic "SBCAP1"
6       1     flags      bit 0 = encrypted
7       1     mode       0 open · 1 link key · 2 passphrase
8       16    salt       PBKDF2 salt (passphrase mode)
24      8     noncePrefix
32      4     iterations PBKDF2 rounds (passphrase mode)
36      4     reserved
40      ...   payload
```

- **Open**: `[u32 manifestLen][manifest JSON][file bytes…]`, files concatenated in manifest order.
- **Encrypted**: the same layout is split into **4 MiB chunks**, each sealed with AES-256-GCM using
  `nonce = noncePrefix || chunkIndex`, `AAD = "SBCAP1:<chunkIndex>"`, and a 16-byte tag. The manifest is encrypted
  with the files, so file names, MIME types, hashes and the capsule name never appear in ciphertext.
- **Manifest**: `{ format, v, name, createdAt, encrypted, files: [{ path, size, mime, sha256 }] }`.
- **Transport** — direct SigV4 requests from the browser to `https://s3.beta.shelby.xyz` (region `default`,
  path-style). The gateway supports CORS for signed browser requests. Single `PutObject` up to 20 MiB, multipart
  above that with parts of at least 10 MiB. The gateway does not support presigned uploads, so uploads are signed
  in-browser instead.
- **Sharing** — links embed a presigned `GetObject` URL (max 7 days, the Shelby limit) plus the key/passphrase
  flag after `#`. Only the link expires; the capsule stays in the bucket and you can re-issue a link from the vault.

## Security model

- Credentials and remembered capsule keys stay in this browser (`sessionStorage` by default, `localStorage` if
  you tick *Remember on this device* and for the key vault). Nothing is sent anywhere except signed requests to
  the endpoint you configure.
- Passphrases are never stored, only used to derive the key in memory.
- Encryption requires a secure context (`https://` or `localhost`) because it uses WebCrypto.
- A share link is a bearer capability for its lifetime (≤ 7 days). Treat it like a password — the key is inside it.
- Clearing site data forgets saved keys. Key-sealed capsules can then only be reopened with their original link;
  passphrase capsules can always be reopened with the passphrase.
- **Google sign-in** uses Google Identity Services token flow, requests `openid email profile` plus
  `drive.appdata`, and keeps the short-lived access token in `sessionStorage` only (gone when the tab closes;
  revoked on sign-out). The app never sees a client secret and has no backend.
- **Drive backup is opt-in.** Until you switch it on, nothing leaves the browser. Once on, only the JSON file
  `shelby-capsule-sync.json` in the signed-in user's private Drive app folder is written; it contains saved
  connections (including their secret access keys) and capsule link keys, so enable it only on a Google account
  you trust. Turning the switch off pauses syncing and leaves the file alone; *Delete the Drive backup file…*
  removes it. Your Google Drive is the only third party involved — our hosting only serves static files.
- Saved connections are a union across devices (newest entry wins per bucket + key ID); deleting one locally
  rewrites the Drive file, so removals propagate to other devices on their next sync.

## Stack

| Part | Choice |
|---|---|
| UI | React 19, hand-written CSS (no UI kit) |
| Build | Vite 8, static output in `dist/` |
| Crypto | WebCrypto — AES-256-GCM, PBKDF2-SHA256, plus a small incremental SHA-256 implementation |
| S3 | `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`, lazy-loaded |
| Google (optional) | Google Identity Services + Drive REST `appDataFolder`, plain `fetch`, no SDK |
| Hosting | Vercel static — `vercel.json` sets headers and build settings, no functions needed |

```
src/
  App.jsx               hash routing (#/, #/new, #/c?…), header with Account menu, toasts
  views/Home.jsx        connect screen (saved connections, guide) + vault
  views/Builder.jsx     pack / seal / upload / share
  views/Viewer.jsx      recipient: fetch, unlock, verify, download
  components/           AccountMenu (Google + Drive backup), KeyGuide, SharePanel, icons
  lib/capsule.js        .sbcap container, AES-GCM, billing helpers
  lib/sha256.js         incremental SHA-256
  lib/s3.js             Shelby S3 gateway wrapper + error messages
  lib/share.js          expiry options, zero-knowledge link builder
  lib/storage.js        connection, saved connections, key vault, Google session, sync flag
  lib/google.js         Google sign-in + Drive app-folder read/write/delete
  lib/sync.js           pull-merge-push orchestration, debounced push, status
  lib/syncMerge.js      pure snapshot merge (union, newest wins)
  lib/parseKey.js       pulls SHLB… / shelby_… / bucket out of pasted text
tests/                  capsule, syncMerge, parseKey unit tests
```

## Run it locally

```bash
npm install
npm run dev      # Vite dev server
npm test         # node --test capsule + syncMerge + parseKey tests
npm run build    # production build in dist/
```

### Deploy on Vercel

Import this repository in Vercel (framework preset **Vite**, build `npm run build`, output `dist/`), or run
`vercel` from the repo root. `vercel.json` already pins the build, install command and `Referrer-Policy:
no-referrer`. No serverless functions and no body-size limits to worry about — uploads go straight from the
browser to Shelby.

Get credentials from the [Shelby console](https://console.shelby.xyz): create an access key for your bucket and
paste the bucket name, Access Key ID (`SHLB…`) and Secret Access Key (`shelby_…`) into the connect screen (or use
the in-app guide's paste box). Each key only reaches the bucket it was created for.

**Optional: Google sign-in + Drive backup**

The repo ships a public OAuth web Client ID registered for `https://shelby-beta.vercel.app` (a Client ID is an
identifier, not a secret — never ship the Client Secret). Visitors just click **Continue with Google**; nothing to
configure. To host on another domain:

1. In [Google Cloud → Credentials](https://console.cloud.google.com/apis/credentials), configure the OAuth consent
   screen and create an **OAuth client ID** of type *Web application*.
2. Add your origins under **Authorized JavaScript origins** (e.g. `https://<your-app>.vercel.app`, plus
   `http://localhost:5173` if you develop locally). No redirect URI is needed.
3. Enable the **Google Drive API** for the project.
4. Set `VITE_GOOGLE_CLIENT_ID` in Vercel's environment variables before building — it overrides the built-in ID.
   If you remove the built-in constant, the Account menu falls back to asking for a Client ID pasted in the browser.

Signed-in sessions last about an hour (token flow, no refresh token); you sign in again to resume backup.

## Known limits (by design of the gateway, mirrored honestly in the UI)

- Billing numbers are **estimates** using the documented 10 MiB object/part minimum and 10 GiB free tier; the
  console remains the source of truth for your real usage. Zero-byte files are counted as 0 bytes.
- No server-side copy, no versioning, no object metadata edits, objects never expire — Capsule doesn't fake them.
- Deleting is per object (`DeleteObject`), since batch `DeleteObjects` is not available through the JS SDK.
- The viewer decrypts a capsule in memory, which is comfortable up to a few hundred MiB per capsule in current
  desktop browsers. The builder hashes and encrypts in 1–4 MiB slices, so memory stays bounded while building.
- Presigned links last at most 7 days; after that, re-share from the vault.

MIT licensed. Built for the Shelby S3 Gateway.
