Implement the agreed ReFound systems rework in this repository. First inspect the existing architecture, models, routes, UI, authentication, authorization, moderation, chat, and tests. Follow established project patterns and make focused changes.

IMPORTANT SCOPE
- Implement the listing, moderation, contact, and chat work described below.
- Firebase Authentication is a separate next step. Do not add Firebase packages, config, environment variables, providers, or Firebase-specific code in this task.
- Preserve the existing authentication and session behavior. Reuse the current user identity and role system where it exists.
- If the repository has no usable user identity for secure ownership checks, do not invent a fake identity mechanism or allow insecure owner actions. Implement what can be done safely, identify the auth dependency, and report it clearly.
- Do not assume Firebase, Firestore, or any particular database. Use the repository’s existing backend and persistence layer.
- Do not print or expose secrets from .env files. Do not commit credentials.
- Do not make unrelated changes.

PRODUCT REQUIREMENTS

1. Browsing and listings
- Public visitors can browse published listings without signing in.
- A user manages their own listings; staff/moderators do not create or edit listings on users’ behalf.
- There is no trusted-user, co-owner, or special verified-user role.
- Every new listing must be approved by a moderator before it becomes publicly visible.
- Every edit must also be approved before the edited content becomes public.
- Use the existing listing model and status conventions where practical. The workflow needs to represent at least:
  - Pending review
  - Published
  - Rejected
  - Hidden/unpublished
  - Resolved
  - Removed/deleted
- Owners can mark their own listing resolved or remove it, subject to existing product conventions.
- Staff/moderators only review listings and user conduct. They do not receive, store, verify, hand off, resolve, or reopen items, and they do not review claims.
- Interested people contact listing owners through item-specific private chat; do not route claims to staff.
- For edits to an already-published listing, prefer keeping the last approved version visible while the new revision is pending. Do not expose unapproved edits.
- Do not add automatic listing expiry unless the repository already has an established policy for it.

2. Listing contact and privacy
- Support an optional public display name/nickname and an optional public contact method.
- Clearly label public contact information as visible to anyone who can view the listing.
- Do not automatically publish a user’s account email, phone number, or profile data.
- If the public contact field is empty, visitors can still start a private chat about the item.
- Do not collect claimant names, claimant emails, or claim-form details; private chat replaces the legacy claim workflow.
- Keep the contact field narrowly scoped; do not add a generic “share anything” profile field.
- Avoid requesting student IDs, class schedules, dorm/room numbers, or other sensitive personal details.
- Preserve any existing item fields and validation unless they conflict with these requirements.

3. Item-specific chat
- Add or adapt chats so each conversation is associated with a listing and connects the interested person with its owner.
- Support guest chat as well as chat using the repository’s existing signed-in identity.
- Guest chats should persist server-side and remain accessible in the same browser using a random, opaque, persistent guest-session identifier. Do not put personal information or chat contents in the cookie.
- Make the guest session cookie HttpOnly, Secure in production, and use an appropriate SameSite setting. Follow existing cookie and CSRF patterns.
- Explain in the UI that a guest may lose access if browser data is cleared or they change devices before linking/signing in.
- Do not implement linking chats to Firebase or any future authentication provider in this task. Keep the chat-participant model extensible so account linking can be added later.
- Include a way to report a chat and block another participant, using existing UI patterns where possible.
- Keep chat content private by default. Moderators must not have general access to all conversations; they may access a conversation only after it has been reported, and that access should be auditable.
- Do not add guest email notifications unless the existing system already supports them. Do not expose a guest’s identity or contact details to the other participant unless the user explicitly shares them in chat.

4. Moderation
- Moderators can review and approve/reject new listings and edits.
- Moderators can hide/unpublish or remove listings, warn users, suspend users, review listing reports, and review reported chats.
- Account moderation supports warnings and reversible suspensions only; do not add account deletion.
- A suspension must be enforced server-side for posting, owner controls, and signed-in chat, and its reason must be shown to the affected user.
- Moderators must not edit listing content on behalf of owners.
- Enforce moderator and owner permissions on the server/API, not only in the UI.
- Record moderation actions with the actor, target, action, reason where available, and timestamp. Use the project’s existing audit-log pattern if present.
- Provide useful rejection/moderation feedback to the listing owner where supported by the existing app.
- Do not grant moderator privileges through user-editable fields or client requests.

5. Abuse controls
- Add reasonable rate limits for guest and signed-in chat activity and any relevant report/message endpoints, following existing middleware and configuration patterns.
- Reuse existing spam, validation, CAPTCHA, or abuse-prevention tools if present. Do not add a new external service without need.
- Avoid silent failures: surface validation, authorization, and moderation errors using existing error handling and UI patterns.

AUTHENTICATION BOUNDARY
- Posting is intended to require sign-in once the Firebase Auth step is implemented.
- Firebase Auth is explicitly out of scope now. Preserve the current posting/authentication behavior in this change, and use the current identity system for ownership checks if one exists.
- Do not implement Google sign-in, email/password, email OTP, Firebase session cookies, or Firebase Anonymous Auth here.
- The future auth step is expected to add Google, email/password, and email OTP options, with sign-in required for posting while browsing and guest chat remain available. Keep current data structures and authorization boundaries compatible with that future work.

IMPLEMENTATION EXPECTATIONS
- Read enough surrounding code to follow current conventions before editing.
- Reuse existing models, helpers, authorization middleware, chat infrastructure, moderation UI, and tests instead of duplicating them.
- Use the existing database and migration approach. Add or update migrations as required.
- Ensure pending or rejected listings and unapproved edits cannot leak through public APIs, search results, feeds, or direct item URLs.
- Make sure users can access only their own owner controls and authorized chat threads.
- Add focused tests for listing approval and edit behavior, ownership enforcement, moderator permissions, guest chat persistence/authorization, report-gated moderator chat access, and rate limits as appropriate to the existing test setup.
- Update directly related documentation or user-facing help text.
- Run the smallest relevant test, lint, and type-check/build commands available. Do not claim validation that was not run.
- Do not commit changes.

If a requirement cannot be implemented safely because an existing system is missing or the repository’s architecture creates a material product decision, stop at that boundary, explain the blocker and its impact, and ask for guidance rather than inventing behavior.

When finished, summarize:
- What changed
- Important behavior and permission boundaries
- Tests/checks run and their results
- Any Firebase/auth work deliberately deferred
- Any remaining blockers or decisions