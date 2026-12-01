## Campus Lost and Found Management System

**Group Members:**
- Rayandayan, Justine R.
- Jereza, Robert S.

**Non-cooperative/Non-responsive:**
- Sarabi, Aldemhar Khan F.
- Macaumbos Jr, Sadjid E.
- Arique, Enrico Nillo V.

**Didn't even bother to send a full name for the readme:**
- Balnig, Angel D.


## ReFound

ReFound is a mobile-first lost-and-found app built with React, Express, and MySQL. Users can post lost or found items, browse and search open reports.

## Requirements

- Node.js 18 or newer and npm
- MySQL 8 or MariaDB

## Setup

1. Copy `server/.env.example` to `server/.env` and configure the MySQL connection.
2. Set `STAFF_USERNAME` and a unique `STAFF_PASSWORD` (at least 12 characters) in `server/.env` for the initial staff account. The server stores a scrypt password hash. The account is created only if that username does not already exist.
3. Copy `client/.env.example` to `client/.env` and set the Firebase web app config values. Set `VITE_API_URL` only when the API is not at `http://localhost:5000/api`.
4. Configure Firebase Authentication:
   - In Firebase Console, enable **Email/Password** and **Email link (passwordless sign-in)**.
   - Add `localhost` under **Authentication → Settings → Authorized domains** for local testing.
   - Set `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, and `VITE_FIREBASE_APP_ID` in `client/.env` or `client/.env.local` from the Firebase web app config. `VITE_FIREBASE_MESSAGING_SENDER_ID` is optional for authentication.
   - Set `FIREBASE_PROJECT_ID=refound-b50e6` in `server/.env`. The API verifies Firebase ID tokens; it does not need a service-account key for this verification flow.
5. Create the database once. Replace `refound` and `root` if your server environment uses different values:

```powershell
mysql -u root -p -e "CREATE DATABASE IF NOT EXISTS refound CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;"
```

For an existing database, update its default collation if needed:

```powershell
mysql -u root -p -e "ALTER DATABASE refound CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;"
```

The server creates the required tables from `server/src/db/schema.sql` before it starts. The configured database user needs permission to create tables.

6. Install dependencies and run each app in its own terminal:

```powershell
cd server
npm install
npm run dev
```

```powershell
cd client
npm install
npm run dev
```

Vite prints the frontend address, usually `http://localhost:5173`. The API runs at `http://localhost:5000`. The Vite dev server listens on all network interfaces and proxies `/api` and `/uploads` to the local API, so for a remote-device test you only need to forward port `5173` in your development environment and open the forwarded frontend URL. Keep the API running on port `5000`; do not set `VITE_API_URL` for this setup. If you have a `client/.env` with `VITE_API_URL=http://localhost:5000/api`, remove that setting or change it to an empty value, then restart Vite.

## Features

- Create lost or found reports with private contact details and an optional JPG, PNG, or WebP photo (up to 5 MB), uploaded or captured with the device camera.
- Browse and search open items by type and keywords.
- Create an account with email/password or passwordless email link. Posting requires a signed-in Firebase account; public browsing and guest chat remain available without signing in.
- Manage account-owned reports from any device while signed in. Existing reports created with a management key remain manageable with that key.
- View up to five possible opposite-type matches based on category, location, and description.
- Send a private claim with contact details and identifying information.
- Staff-approved found reports are listed as **With finder**; staff-approved lost reports are listed as **Lost report**.
- New listings remain private until staff approves them. Edits stay pending while the last approved listing remains public.
- Listing owners may add an optional public display name or public contact method. Account emails remain private.
- Item chat is available to guests and persists in this browser through an HttpOnly guest cookie. Clearing browser data or changing devices may remove access.
- Claimants can submit claims before staff receives the item. Claims are reviewed by authenticated staff.
- Staff receive found items into a recorded storage location, verify them, approve or reject claims, and mark approved returns resolved.
- Staff can reopen resolved cases. Reporter management access is read-only; only staff can change workflow states or decide claims.

Firebase sends passwordless sign-in links by email. The app does not send email notifications for claims or chats. Reporter and claimant contact details are not public. Staff login sessions expire after eight hours and are cleared when the API restarts.

## API

- `GET /api/health` — API process health; does not test MySQL.
- `GET /api/items` — list open items; optional `type=lost|found`, `q=search`, and `category`.
- `POST /api/items` — create a report as JSON or multipart form data, optionally including one `photo` file (JPG, PNG, or WebP, up to 5 MB); requires a Firebase ID token and returns the public item.
- `GET /api/manage/owned` — list reports owned by the signed-in Firebase account; requires a Firebase ID token.
- `GET /api/items/:id/matches` — return possible opposite-type matches.
- `POST /api/items/:id/claims` — submit a claim for an active report, including a found item still with its finder.
- `GET /api/manage/:id` — get a managed item and its claims; requires the owner’s Firebase ID token for account-owned reports or `X-Management-Token` for legacy reports.
- `POST /api/staff/auth/login`, `GET /api/staff/auth/session`, `POST /api/staff/auth/logout` — staff session lifecycle.
- `GET /api/staff/items?status=active|all|<status>` — staff dashboard and private report/claim details; requires a staff bearer token.
- `PATCH /api/staff/items/:id/receive` — receive a found item and record its storage location.
- `PATCH /api/staff/items/:id/verify` — verify a received item.
- `PATCH /api/staff/items/:id/claims/:claimId` — approve or decline a pending claim after verification.
- `PATCH /api/staff/items/:id/resolve` and `/reopen` — resolve an approved return or reopen a case.

The item lifecycle is enforced by the API: found reports start `with_finder`, only staff can receive and verify them, claim approval requires verification, and resolution requires an approved pickup. Lost reports use `lost_reported` and cannot be processed as found-item custody cases.

The client uses `VITE_API_URL` when set; otherwise it uses the same-origin `/api` path (proxied to the local API by Vite during development). Set `VITE_API_URL` to a full API URL when deploying the client separately from the API. Firebase web config belongs in client environment variables; it is public client configuration, not a server credential. The server reads `PORT`, `FRONTEND_URL`, `FIREBASE_PROJECT_ID`, database settings, and initial staff credentials from `server/.env`. Never commit `.env` files. Existing database installations are migrated on server startup.

## Verify

```powershell
cd server
npm test
cd ..\client
npm run build
```
