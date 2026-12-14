# Agent Scope & File Access Lock

> [!IMPORTANT]
> **CRITICAL SCOPE RESTRICTION**: The AI agent working in this repository is soft-locked to inspect, edit, read, or delete ONLY the following allowed files and directories required for the ReFound Architecture Fixes & Material Design UI Overhaul. Do not modify or read files outside of this scoped list unless explicitly requested by the user.

## Allowed Target Files & Directories

- `server/src/routes/staff.js`
- `server/src/routes/manage.js`
- `server/src/lib/deleteItem.js`
- `server/src/lib/managementAuthorization.js`
- `server/src/lib/photoUpload.js`
- `server/src/routes/chat.js`
- `Composer-Setup.exe`
- `client/server/`
- `client/src/auth/App.jsx`
- `.gitignore`
- `README.md`
- `client/src/App.jsx`
- `client/src/features.css`

## Architectural Boundaries & Guardrails
1. **Firebase Scope**: Do NOT touch or replace the existing email verification / password reset flow in `server/src/lib/firebaseAuth.js` and `server/src/routes/auth.js`.
2. **Moderation Boundary**: Staff/moderators must NEVER edit listing contents on behalf of users. Only listing owners can edit or resolve their items.
3. **No Insecure Shortcuts**: Enforce all permissions server-side. Do not expose passwords, secrets, or internal user tokens to the client.
