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
2. Set `STAFF_USERNAME` and a unique `STAFF_PASSWORD` (at least 12 characters) in `server/.env` for the initial staff account. The server stores it in the unified user account table with the `staff` role. The account is created only if that username does not already exist.
3. Copy `client/.env.example` to `client/.env`. Set `VITE_API_URL` only when the API is not at `http://localhost:5000/api`.
4. Create the database once. Replace `refound` and `root` if your server environment uses different values:

```powershell
mysql -u root -p -e "CREATE DATABASE IF NOT EXISTS refound CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;"
```

For an existing database, update its default collation if needed:

```powershell
mysql -u root -p -e "ALTER DATABASE refound CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;"
```

The server creates the required tables from `server/src/db/schema.sql` before it starts. The configured database user needs permission to create tables.

5. Install dependencies and run each app in its own terminal:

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

For an offline presentation, install dependencies and prepare the local MySQL database before disconnecting. Keep MySQL, the Express API, and the Vite client running on the presentation machine. Authentication, listings, chats, photos, and moderation use those local services; the app does not load external fonts or call Firebase/email services.

## Features

- Create lost or found listings with an optional JPG, PNG, or WebP photo (up to 5 MB), uploaded or captured with the device camera.
- Browse and search published listings by type and keywords.
- Create an account with a unique username, email, and password. Accounts and scrypt password hashes are stored in the local MySQL database; no external authentication or email service is used.
- During registration, provide a first and last name. These details are private to staff and appear with the account email in moderation queues.
- Password recovery is unavailable offline; the forgot-password control is visible but disabled.
- Sign in with either a username or email. Staff accounts use the same sign-in and session as regular accounts, with a role flag controlling moderation access.
- View the active account username and sign out from the account menu.
- Manage account-owned listings from any device while signed in. Owners can edit, resolve, or remove their own listings; edits stay private until moderator approval.
- View up to five possible opposite-type matches based on category, location, and description.
- New listings remain private until a moderator approves them. Rejected, hidden, and removed listings are not publicly visible.
- Listing owners are identified by their username and may add an optional public contact method. Account emails remain private.
- Item-specific private chat is available to signed-in users and guests. Guest access persists in this browser through an HttpOnly cookie; clearing browser data or changing devices may remove access. The Chats page lists conversations for return visits.
- Unread chat messages appear as a badge in the Chats navigation and trigger a short in-app notification. Opening a conversation marks its messages as read.
- Visitors can report listings or chats. Moderators can approve, reject, or hide listings, approve or reject owner-submitted edits, and review or dismiss reports. Staff never edit listing contents on behalf of users. Account suspension and deletion controls are not available.
- Staff do not receive, store, verify, hand off, resolve, or reopen items and do not review claims. Item owners and interested people coordinate through chat.

Account sessions expire after eight hours and are cleared when the API restarts. The app does not send email notifications or password reset links.

## API

- `GET /api/health` — API process health; does not test MySQL.
- `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/auth/session`, `POST /api/auth/logout` — local account and session lifecycle.
- `PUT /api/profile` — save the signed-in user’s private first and last name; requires a local account session.
- `GET /api/items` — list open items; optional `type=lost|found`, `q=search`, and `category`.
- `POST /api/items` — create a report as JSON or multipart form data, optionally including one `photo` file (JPG, PNG, or WebP, up to 5 MB); requires a local account session and returns the public item.
- `GET /api/manage/owned` — list reports owned by the signed-in account; requires a local account session.
- `GET /api/items/:id/matches` — return possible opposite-type matches.
- `POST /api/items/:id/report` — report a published listing for moderator review; rate limited.
- `GET /api/manage/:id` — get a managed listing; requires the owner’s local account session for account-owned reports or `X-Management-Token` for legacy reports.
- `GET /api/manage/moderation` — retrieve warnings for the signed-in account.
- `PATCH /api/manage/:id/edit`, `/resolve`, `/reopen`, and `DELETE /api/manage/:id` — submit a listing edit for review, resolve or reopen it, or soft-delete it (`moderation_status = 'removed'`, `status = 'resolved'`) as its owner.
- `GET /api/chat/events`, `POST /api/chat/conversations`, `GET /api/chat/conversations`, and `GET/POST /api/chat/conversations/:id/messages` — subscribe to real-time chat events (SSE), create, list, and use an item-specific chat as an authorized participant.
- `POST /api/chat/conversations/:id/report`, `/block`, `/resolve`, and `/reopen` — report or block a conversation, or resolve/reopen the associated listing as its owner.
- `POST /api/staff/auth/login`, `GET /api/staff/auth/session`, `POST /api/staff/auth/logout` — staff session lifecycle.
- `GET /api/staff/summary` and `GET /api/staff/items?status=pending_review|published|rejected|hidden|removed|all` — moderation queue counts and listing queue; requires a staff bearer token.
- `PATCH /api/staff/items/:id/moderation` and `GET /api/staff/revisions`, `PATCH /api/staff/revisions/:id/moderation` — approve, reject, or hide listings and approve or reject owner-submitted edits (reason required for reject/hide). Direct staff edits to listing contents are disabled.
- `GET/PATCH /api/staff/listing-reports...` — review or dismiss listing reports.
- `GET /api/chat/moderation/reports`, `/conversations/:id`, and `PATCH /reports/:id` under `/api/chat` — inspect only conversations with an open report, record access, and close reports.

New listings use `pending_review` moderation status and `open` listing status. Approval publishes them and hiding excludes published listings from public feeds and direct item lookups. Owners alone can resolve or remove their listings. Staff endpoints have no item custody, claim, resolve, or reopen actions. Existing suspension records are cleared and the obsolete suspension table is dropped during database initialization.

The client uses `VITE_API_URL` when set; otherwise it uses the same-origin `/api` path (proxied to the local API by Vite during development). Set `VITE_API_URL` to a full API URL when deploying the client separately from the API. The server reads `PORT`, `FRONTEND_URL`, database settings, and initial staff credentials from `server/.env`. Never commit `.env` files. Existing database installations are migrated on server startup.

## Verify

```powershell
cd server
npm test
cd ..\client
npm run build
```
