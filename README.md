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
   - In Firebase Console, enable **Email/Password**.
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

- Create lost or found listings with an optional JPG, PNG, or WebP photo (up to 5 MB), uploaded or captured with the device camera.
- Browse and search published listings by type and keywords.
- Create an account with email and password. Users must verify their email before posting or managing reports; password reset is available from the sign-in form.
- During registration, provide a first and last name. These details are private to staff and appear with the account email and its live verification status in moderation queues.
- View the active account email and sign out from the account menu.
- Manage account-owned listings from any device while signed in. Owners can edit, resolve, or remove their own listings; edits stay private until moderator approval.
- View up to five possible opposite-type matches based on category, location, and description.
- New listings remain private until a moderator approves them. Rejected, hidden, and removed listings are not publicly visible.
- Listing owners may add an optional public display name or public contact method. Account emails remain private.
- Item-specific private chat is available to signed-in users and guests. Guest access persists in this browser through an HttpOnly cookie; clearing browser data or changing devices may remove access. The Chats page lists conversations for return visits.
- Visitors can report listings or chats. Moderators can approve or hide listings, approve owner-submitted edits, and review or dismiss reports. Account suspension and deletion controls are not available.
- Staff do not receive, store, verify, hand off, resolve, or reopen items and do not review claims. Item owners and interested people coordinate through chat.

Firebase sends email verification messages and password reset links. The app does not send email notifications for chats. Staff login sessions expire after eight hours and are cleared when the API restarts.

## API

- `GET /api/health` — API process health; does not test MySQL.
- `PUT /api/profile` — save the signed-in user’s private first and last name; requires a Firebase ID token.
- `GET /api/items` — list open items; optional `type=lost|found`, `q=search`, and `category`.
- `POST /api/items` — create a report as JSON or multipart form data, optionally including one `photo` file (JPG, PNG, or WebP, up to 5 MB); requires a Firebase ID token and returns the public item.
- `GET /api/manage/owned` — list reports owned by the signed-in Firebase account; requires a Firebase ID token.
- `GET /api/items/:id/matches` — return possible opposite-type matches.
- `POST /api/items/:id/report` — report a published listing for moderator review; rate limited.
- `GET /api/manage/:id` — get a managed listing; requires the owner’s Firebase ID token for account-owned reports or `X-Management-Token` for legacy reports.
- `GET /api/manage/moderation` — retrieve warnings for the signed-in account.
- `PATCH /api/manage/:id/edit`, `/resolve`, and `/remove` — submit a listing edit for review, resolve it, or remove it as its owner.
- `POST /api/chat/conversations`, `GET /api/chat/conversations`, and `GET/POST /api/chat/conversations/:id/messages` — create, list, and use an item-specific chat as an authorized participant.
- `POST /api/chat/conversations/:id/report` and `/block` — report or block a conversation.
- `POST /api/staff/auth/login`, `GET /api/staff/auth/session`, `POST /api/staff/auth/logout` — staff session lifecycle.
- `GET /api/staff/items?status=pending_review|published|rejected|hidden|removed|all` — moderation listing queue; requires a staff bearer token.
- `PATCH /api/staff/items/:id/moderation` and `GET/PATCH /api/staff/revisions...` — approve or hide listings and approve owner-submitted edits. Moderation results include linked account details for staff.
- `GET/PATCH /api/staff/listing-reports...` — review or dismiss listing reports.
- `GET /api/chat/moderation/reports`, `/conversations/:id`, and `PATCH /reports/:id` under `/api/chat` — inspect only conversations with an open report, record access, and close reports.

New listings use `pending_review` moderation status and `open` listing status. Approval publishes them and hiding excludes published listings from public feeds and direct item lookups. Owners alone can resolve or remove their listings. Staff endpoints have no item custody, claim, resolve, or reopen actions. Existing suspension records are cleared and the obsolete suspension table is dropped during database initialization.

The client uses `VITE_API_URL` when set; otherwise it uses the same-origin `/api` path (proxied to the local API by Vite during development). Set `VITE_API_URL` to a full API URL when deploying the client separately from the API. Firebase web config belongs in client environment variables; it is public client configuration, not a server credential. The server reads `PORT`, `FRONTEND_URL`, `FIREBASE_PROJECT_ID`, database settings, and initial staff credentials from `server/.env`. Never commit `.env` files. Existing database installations are migrated on server startup.

## Verify

```powershell
cd server
npm test
cd ..\client
npm run build
```
