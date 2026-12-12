const crypto = require("node:crypto");
const express = require("express");
const fs = require("node:fs/promises");
const path = require("node:path");
const pool = require("../config/db");
const { photoUpload, validPhoto } = require("../lib/photoUpload");
const resolveItem = require("../lib/resolveItem");
const reopenItem = require("../lib/reopenItem");
const chatEvents = require("../lib/chatEvents");
const { loadAccountProfiles } = require("../lib/userProfiles");
const { optionalAccountUser, requireStaff } = require("../lib/localAuth");

const router = express.Router();
const guestCookieName = "refound_guest";
const messageLimits = new Map();
router.use((req, res, next) => {
  if (req.path.startsWith("/moderation/")) return next();
  return optionalAccountUser(req, res, next);
});

function asyncHandler(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function invalid(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

function conflict(message) {
  const error = new Error(message);
  error.status = 409;
  return error;
}

async function transaction(callback) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const result = await callback(connection);
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

function parseId(value) {
  if (!/^[1-9]\d*$/.test(value)) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) ? id : null;
}

function cookieValue(req, name) {
  const match = (req.headers.cookie || "").split(";").map((part) => part.trim()).find((part) => part.startsWith(`${name}=`));
  return match ? decodeURIComponent(match.slice(name.length + 1)) : null;
}

function hash(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function guestIdentity(req, res) {
  const cookieToken = cookieValue(req, guestCookieName);
  const token = typeof cookieToken === "string" && /^[A-Za-z0-9_-]{43}$/.test(cookieToken)
    ? cookieToken
    : crypto.randomBytes(32).toString("base64url");
  res.cookie(guestCookieName, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 365 * 24 * 60 * 60 * 1000,
    path: "/",
  });
  return { kind: "guest", token, keyHash: hash(token) };
}

function chatIdentity(req, res) {
  if (req.accountUser) {
    return {
      kind: "account",
      key: `account:${hash(req.accountUser.uid)}`,
      keyHash: hash(req.accountUser.uid),
    };
  }
  const guest = guestIdentity(req, res);
  return { ...guest, key: `guest:${guest.keyHash}` };
}

async function ensureParticipant(conversationId, identity) {
  await pool.execute(
    `INSERT INTO chat_participants (conversation_id, participant_kind, participant_key_hash)
     VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE conversation_id = VALUES(conversation_id)`,
    [conversationId, identity.kind, identity.keyHash],
  );
}

function rateLimited(req, res) {
  const ip = req.ip;
  const now = Date.now();
  const entry = messageLimits.get(ip);
  if (!entry || now - entry.startedAt >= 60 * 1000) {
    messageLimits.set(ip, { startedAt: now, count: 1 });
    return false;
  }
  if (entry.count >= 30) {
    res.status(429).json({ error: "Too many chat actions. Try again in a minute." });
    return true;
  }
  entry.count += 1;
  return false;
}

async function ensureGuestSession(token) {
  await pool.execute(
    "INSERT INTO guest_sessions (token_hash) VALUES (?) ON DUPLICATE KEY UPDATE last_seen_at = CURRENT_TIMESTAMP",
    [hash(token)],
  );
}

router.get("/events", (req, res) => {
  const identity = chatIdentity(req, res);
  const keys = [identity.key];
  const tokens = [req.get("x-management-token"), ...(req.get("x-management-tokens") || "").split(",")];
  for (const entry of tokens) {
    const token = typeof entry === "string" ? entry.trim() : "";
    if (/^[A-Za-z0-9_-]{43}$/.test(token) && keys.length < 21) keys.push(`management:${hash(token)}`);
  }

  res.status(200).set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders();
  res.write("retry: 3000\n\n");
  res.write(`data: ${JSON.stringify({ type: "connected" })}\n\n`);

  const unsubscribe = chatEvents.subscribe(keys, res);
  const heartbeat = setInterval(() => res.write(": ping\n\n"), 25000);
  req.on("close", () => {
    clearInterval(heartbeat);
    unsubscribe();
  });
});

async function findItemForChat(itemId) {
  const [items] = await pool.execute(
    "SELECT id, owner_uid, management_token_hash, title FROM items WHERE id = ? AND moderation_status = 'published' AND status = 'open'",
    [itemId],
  );
  return items[0] || null;
}

router.post("/conversations", asyncHandler(async (req, res) => {
  if (rateLimited(req, res)) return;
  const itemId = parseId(req.body?.itemId);
  if (!itemId) throw invalid("Listing ID is invalid.");
  const item = await findItemForChat(itemId);
  if (!item) return res.status(404).json({ error: "Published listing not found." });
  const identity = chatIdentity(req, res);
  if (identity.kind === "guest") await ensureGuestSession(identity.token);

  const ownerKey = item.owner_uid ? `account:${hash(item.owner_uid)}` : `management:${item.management_token_hash}`;
  if (ownerKey === identity.key) return res.status(400).json({ error: "You cannot start a chat on your own listing." });
  const [existing] = await pool.execute(
    "SELECT id, status FROM chat_conversations WHERE item_id = ? AND owner_key = ? AND interested_key = ?",
    [itemId, ownerKey, identity.key],
  );
  let conversation = existing[0];
  if (!conversation) {
    const [result] = await pool.execute(
      "INSERT INTO chat_conversations (item_id, owner_key, interested_key) VALUES (?, ?, ?)",
      [itemId, ownerKey, identity.key],
    );
    conversation = { id: result.insertId, status: "open" };
  }
  const ownerIdentity = item.owner_uid
    ? { kind: "account", keyHash: hash(item.owner_uid) }
    : { kind: "management", keyHash: item.management_token_hash };
  await ensureParticipant(conversation.id, ownerIdentity);
  await ensureParticipant(conversation.id, identity);
  chatEvents.publish([ownerKey, identity.key], { type: "chat", conversationId: conversation.id });
  res.status(201).json({ conversationId: conversation.id, itemTitle: item.title, status: conversation.status });
}));

router.get("/conversations", asyncHandler(async (req, res) => {
  const identity = chatIdentity(req, res);
  if (identity.kind === "guest") await ensureGuestSession(identity.token);
  const managementToken = req.get("x-management-token");
  const legacyOwnerKey = typeof managementToken === "string" && /^[A-Za-z0-9_-]{43}$/.test(managementToken)
    ? `management:${hash(managementToken)}`
    : "";
  const activeParticipant = legacyOwnerKey
    ? { kind: "management", keyHash: hash(managementToken) }
    : { kind: identity.kind, keyHash: identity.keyHash };
  const [rows] = await pool.execute(
    `SELECT c.id, c.item_id, c.status, c.updated_at, i.status AS item_status, i.title, i.type, i.category, i.description,
            i.location, i.event_date, i.photo_url,
            (SELECT m.message FROM chat_messages m WHERE m.conversation_id = c.id ORDER BY m.id DESC LIMIT 1) AS last_message,
            (SELECT CASE m.sender_kind
              WHEN 'management' THEN 'Listing owner'
              WHEN 'guest' THEN 'Guest'
              ELSE COALESCE((SELECT u.username FROM user_accounts u WHERE SHA2(u.uid, 256) = m.sender_key_hash LIMIT 1), 'Account')
            END FROM chat_messages m WHERE m.conversation_id = c.id ORDER BY m.id DESC LIMIT 1) AS last_message_sender,
            (SELECT m.photo_url FROM chat_messages m WHERE m.conversation_id = c.id ORDER BY m.id DESC LIMIT 1) AS last_message_photo,
            CASE WHEN c.owner_key = ? OR c.owner_key = ?
              THEN COALESCE(interested.username, 'Guest')
              ELSE COALESCE(owner.username, i.public_name, 'Listing owner')
            END AS participant_name,
            CASE WHEN c.owner_key = ? OR c.owner_key = ?
              THEN 'listing owner'
              ELSE 'interested person'
            END AS participant_role
     FROM chat_conversations c
     JOIN items i ON i.id = c.item_id
     LEFT JOIN user_accounts owner ON owner.uid = i.owner_uid
     LEFT JOIN user_accounts interested
       ON c.interested_key = CONCAT('account:', SHA2(interested.uid, 256))
     WHERE c.interested_key = ? OR c.owner_key = ? OR c.owner_key = ?
     ORDER BY c.updated_at DESC LIMIT 100`,
    [identity.key, legacyOwnerKey, identity.key, legacyOwnerKey, identity.key, identity.key, legacyOwnerKey],
  );
  await Promise.all(rows.map((conversation) => ensureParticipant(conversation.id, activeParticipant)));
  let unreadByConversation = new Map();
  if (rows.length) {
    const placeholders = rows.map(() => "?").join(", ");
    const [unreadRows] = await pool.execute(
      `SELECT c.id, COUNT(m.id) AS unread_count
       FROM chat_conversations c
       JOIN chat_participants p
         ON p.conversation_id = c.id
         AND p.participant_kind = ?
         AND p.participant_key_hash = ?
       LEFT JOIN chat_messages m
         ON m.conversation_id = c.id
         AND m.sender_key_hash <> ?
         AND m.created_at > COALESCE(p.last_read_at, c.created_at)
       WHERE c.id IN (${placeholders})
       GROUP BY c.id`,
      [activeParticipant.kind, activeParticipant.keyHash, activeParticipant.keyHash, ...rows.map((conversation) => conversation.id)],
    );
    unreadByConversation = new Map(unreadRows.map((row) => [String(row.id), Number(row.unread_count)]));
  }
  res.json({
    conversations: rows.map((conversation) => ({
      ...conversation,
      unread_count: unreadByConversation.get(String(conversation.id)) || 0,
    })),
  });
}));

async function authorizeConversation(req, res, conversationId) {
  const identity = chatIdentity(req, res);
  if (identity.kind === "guest") await ensureGuestSession(identity.token);
  const managementToken = req.get("x-management-token");
  const managementKey = typeof managementToken === "string" && /^[A-Za-z0-9_-]{43}$/.test(managementToken)
    ? `management:${hash(managementToken)}`
    : null;
  const [rows] = await pool.execute(
    `SELECT c.*, i.management_token_hash
     FROM chat_conversations c JOIN items i ON i.id = c.item_id
     WHERE c.id = ? AND (c.interested_key = ? OR c.owner_key = ? OR c.owner_key = ?)`,
    [conversationId, identity.key, identity.key, managementKey || ""],
  );
  if (!rows.length) return { identity, forbidden: true };
  const activeParticipant = rows[0].owner_key === managementKey
    ? { kind: "management", keyHash: hash(managementToken) }
    : { kind: identity.kind, keyHash: identity.keyHash };
  await ensureParticipant(rows[0].id, activeParticipant);
  return {
    identity,
    management: rows[0].owner_key === managementKey,
    participant: activeParticipant,
    conversation: rows[0],
    forbidden: false,
  };
}

router.get("/conversations/:id/messages", asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) throw invalid("Conversation ID is invalid.");
  const access = await authorizeConversation(req, res, id);
  if (access.forbidden) return res.status(404).json({ error: "Conversation not found." });
  const [messages] = await pool.execute(
    `SELECT m.id, m.sender_kind, m.sender_key_hash, m.message, m.photo_url, m.created_at,
            sender.username AS sender_username
     FROM chat_messages m
     LEFT JOIN user_accounts sender
       ON m.sender_kind = 'account'
       AND SHA2(sender.uid, 256) = m.sender_key_hash
     WHERE m.conversation_id = ?
     ORDER BY m.created_at ASC LIMIT 500`,
    [id],
  );
  const senderKeyHash = access.management ? hash(req.get("x-management-token")) : access.identity.keyHash;
  await pool.execute(
    "UPDATE chat_participants SET last_read_at = CURRENT_TIMESTAMP WHERE conversation_id = ? AND participant_kind = ? AND participant_key_hash = ?",
    [id, access.participant.kind, access.participant.keyHash],
  );
  res.json({
    messages: messages.map(({ sender_key_hash, sender_username, ...message }) => ({
      ...message,
      sender_username,
      is_own: sender_key_hash === senderKeyHash,
    })),
  });
}));

router.post("/conversations/:id/messages", photoUpload.single("photo"), asyncHandler(async (req, res) => {
  let messageSaved = false;
  try {
    if (rateLimited(req, res)) return;
    const id = parseId(req.params.id);
    if (!id) throw invalid("Conversation ID is invalid.");
    const access = await authorizeConversation(req, res, id);
    if (access.forbidden) return res.status(404).json({ error: "Conversation not found." });
    if (access.conversation.status === "blocked") return res.status(403).json({ error: "This chat has been blocked." });
    const message = typeof req.body?.message === "string" ? req.body.message.trim() : "";
    if (message.length > 2000 || (!message && !req.file)) {
      throw invalid("Add a message (up to 2000 characters) or attach a photo.");
    }
    if (req.file && !(await validPhoto(req.file))) {
      throw invalid("The selected file is not a valid JPG, PNG, or WebP image.");
    }
    const senderKind = access.management ? "management" : access.identity.kind;
    const senderKeyHash = access.management ? hash(req.get("x-management-token")) : access.identity.keyHash;
    const photoUrl = req.file ? `/uploads/${path.basename(req.file.filename)}` : null;
    await pool.execute(
      "INSERT INTO chat_messages (conversation_id, sender_kind, sender_key_hash, message, photo_url) VALUES (?, ?, ?, ?, ?)",
      [id, senderKind, senderKeyHash, message, photoUrl],
    );
    messageSaved = true;
    await pool.execute("UPDATE chat_conversations SET updated_at = CURRENT_TIMESTAMP WHERE id = ?", [id]);
    chatEvents.publish([access.conversation.owner_key, access.conversation.interested_key], { type: "message", conversationId: id });
    res.status(201).json({ ok: true });
  } finally {
    if (req.file && !messageSaved) await fs.rm(req.file.path, { force: true });
  }
}));

router.post("/conversations/:id/report", asyncHandler(async (req, res) => {
  if (rateLimited(req, res)) return;
  const id = parseId(req.params.id);
  if (!id) throw invalid("Conversation ID is invalid.");
  const access = await authorizeConversation(req, res, id);
  if (access.forbidden) return res.status(404).json({ error: "Conversation not found." });
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
  if (!reason || reason.length > 1000) throw invalid("A report reason is required and must be at most 1000 characters.");
  const reporterKind = access.management ? "management" : access.identity.kind;
  const reporterKeyHash = access.management ? hash(req.get("x-management-token")) : access.identity.keyHash;
  await transaction(async (connection) => {
    await connection.execute(
      "INSERT INTO chat_reports (conversation_id, reporter_kind, reporter_key_hash, reason) VALUES (?, ?, ?, ?)",
      [id, reporterKind, reporterKeyHash, reason],
    );
    await connection.execute("UPDATE chat_conversations SET status = 'reported' WHERE id = ?", [id]);
  });
  chatEvents.publish([access.conversation.owner_key, access.conversation.interested_key], { type: "chat", conversationId: id });
  res.status(201).json({ ok: true });
}));

router.post("/conversations/:id/block", asyncHandler(async (req, res) => {
  if (rateLimited(req, res)) return;
  const id = parseId(req.params.id);
  if (!id) throw invalid("Conversation ID is invalid.");
  const access = await authorizeConversation(req, res, id);
  if (access.forbidden) return res.status(404).json({ error: "Conversation not found." });
  await pool.execute("UPDATE chat_conversations SET status = 'blocked' WHERE id = ?", [id]);
  chatEvents.publish([access.conversation.owner_key, access.conversation.interested_key], { type: "chat", conversationId: id });
  res.json({ ok: true });
}));

router.post("/conversations/:id/resolve", asyncHandler(async (req, res) => {
  if (rateLimited(req, res)) return;
  const id = parseId(req.params.id);
  if (!id) throw invalid("Conversation ID is invalid.");
  const access = await authorizeConversation(req, res, id);
  if (access.forbidden) return res.status(404).json({ error: "Conversation not found." });
  if (!access.management && access.conversation.owner_key !== access.identity.key) {
    return res.status(403).json({ error: "Only the listing owner can mark it resolved." });
  }

  const result = await transaction((connection) => resolveItem(connection, access.conversation.item_id));
  if (!result) throw conflict("Only an open published listing can be marked resolved.");
  chatEvents.publish(await chatEvents.chatKeysForItem(pool, access.conversation.item_id), { type: "listing", itemId: access.conversation.item_id });
  res.json({ item: { id: access.conversation.item_id, status: "resolved" } });
}));

router.post("/conversations/:id/reopen", asyncHandler(async (req, res) => {
  if (rateLimited(req, res)) return;
  const id = parseId(req.params.id);
  if (!id) throw invalid("Conversation ID is invalid.");
  const access = await authorizeConversation(req, res, id);
  if (access.forbidden) return res.status(404).json({ error: "Conversation not found." });
  if (!access.management && access.conversation.owner_key !== access.identity.key) {
    return res.status(403).json({ error: "Only the listing owner can reopen it." });
  }

  const result = await transaction((connection) => reopenItem(connection, access.conversation.item_id));
  if (!result) throw conflict("Only a resolved published listing can be reopened.");
  chatEvents.publish(await chatEvents.chatKeysForItem(pool, access.conversation.item_id), { type: "listing", itemId: access.conversation.item_id });
  res.json({ item: { id: access.conversation.item_id, status: "open" } });
}));

router.get("/moderation/reports", requireStaff, asyncHandler(async (req, res) => {
  const [reports] = await pool.execute(
    `SELECT r.id, r.conversation_id, r.reason, r.status, r.created_at, c.item_id, i.title,
            i.owner_uid, reporter_profile.account_uid AS reporter_uid
     FROM chat_reports r JOIN chat_conversations c ON c.id = r.conversation_id
     JOIN items i ON i.id = c.item_id
     LEFT JOIN user_profiles reporter_profile
       ON r.reporter_kind = 'account'
       AND SHA2(reporter_profile.account_uid, 256) = r.reporter_key_hash
     WHERE r.status = 'open' ORDER BY r.created_at DESC LIMIT 200`,
  );
  const conversationIds = reports.map((report) => report.conversation_id);
  let participants = [];
  if (conversationIds.length) {
    const placeholders = conversationIds.map(() => "?").join(", ");
    const [rows] = await pool.execute(
      `SELECT cp.conversation_id, p.account_uid
       FROM chat_participants cp
       JOIN user_profiles p
         ON cp.participant_kind = 'account'
         AND SHA2(p.account_uid, 256) = cp.participant_key_hash
       WHERE cp.conversation_id IN (${placeholders})`,
      conversationIds,
    );
    participants = rows;
  }
  const profileUids = [
    ...reports.flatMap((report) => [report.owner_uid, report.reporter_uid]),
    ...participants.map((participant) => participant.account_uid),
  ];
  const profilesByUid = await loadAccountProfiles(profileUids);
  const participantsByConversation = new Map();
  for (const participant of participants) {
    const accounts = participantsByConversation.get(participant.conversation_id) || [];
    const profile = profilesByUid.get(participant.account_uid);
    if (profile) accounts.push(profile);
    participantsByConversation.set(participant.conversation_id, accounts);
  }
  res.json({
    reports: reports.map((report) => ({
      ...report,
      ownerProfile: profilesByUid.get(report.owner_uid) || null,
      reporterProfile: profilesByUid.get(report.reporter_uid) || null,
      participantProfiles: participantsByConversation.get(report.conversation_id) || [],
    })),
  });
}));

router.patch("/moderation/reports/:reportId", requireStaff, asyncHandler(async (req, res) => {
  const reportId = parseId(req.params.reportId);
  if (!reportId) throw invalid("Report ID is invalid.");
  const action = req.body?.action;
  if (!["reviewed", "dismissed"].includes(action)) {
    throw invalid("Report action must be reviewed or dismissed.");
  }
  await transaction(async (connection) => {
    const [reports] = await connection.execute(
      "SELECT id, conversation_id, reason FROM chat_reports WHERE id = ? AND status = 'open' FOR UPDATE",
      [reportId],
    );
    const report = reports[0];
    if (!report) throw conflict("Open chat report not found.");
    await connection.execute(
      "UPDATE chat_reports SET status = ?, reviewed_at = CURRENT_TIMESTAMP WHERE id = ?",
      [action, reportId],
    );
    await connection.execute(
      "INSERT INTO moderation_actions (actor_user_uid, actor_username, target_type, target_id, action, reason) VALUES (?, ?, 'chat', ?, ?, ?)",
      [
        req.accountUser.uid,
        req.accountUser.username,
        String(report.conversation_id),
        action === "reviewed" ? "review_chat_report" : "dismiss_chat_report",
        report.reason,
      ],
    );
  });
  res.json({ report: { id: reportId, status: action } });
}));

router.get("/moderation/conversations/:id", requireStaff, asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) throw invalid("Conversation ID is invalid.");
  const messages = await transaction(async (connection) => {
    const [reports] = await connection.execute(
      "SELECT id, reason FROM chat_reports WHERE conversation_id = ? AND status = 'open' FOR UPDATE",
      [id],
    );
    if (!reports.length) return null;
    const [conversationMessages] = await connection.execute(
      `SELECT m.id, m.sender_kind, m.message, m.photo_url, m.created_at,
              sender.username AS sender_username
       FROM chat_messages m
       LEFT JOIN user_accounts sender
         ON m.sender_kind = 'account'
         AND SHA2(sender.uid, 256) = m.sender_key_hash
       WHERE m.conversation_id = ?
       ORDER BY m.created_at ASC LIMIT 500`,
      [id],
    );
    await connection.execute(
      "INSERT INTO moderation_actions (actor_user_uid, actor_username, target_type, target_id, action, reason) VALUES (?, ?, 'chat', ?, 'view_reported_conversation', ?)",
      [req.accountUser.uid, req.accountUser.username, String(id), reports[0].reason],
    );
    return conversationMessages;
  });
  if (!messages) return res.status(403).json({ error: "Moderator access requires an open chat report." });
  res.json({ messages });
}));

module.exports = router;
