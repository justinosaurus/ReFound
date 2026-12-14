const express = require("express");
const pool = require("../config/db");
const { optionalAccountUser, requireAccountUser } = require("../lib/localAuth");
const { canManageItem } = require("../lib/managementAuthorization");
const { isItemCategory } = require("../lib/itemCategories");
const resolveItem = require("../lib/resolveItem");
const reopenItem = require("../lib/reopenItem");
const deleteItem = require("../lib/deleteItem");
const chatEvents = require("../lib/chatEvents");

const router = express.Router();
router.use(optionalAccountUser);

function asyncHandler(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function parseId(value) {
  if (!/^[1-9]\d*$/.test(value)) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) ? id : null;
}

async function findManagedItem(id, token, req) {
  const [items] = await pool.execute(
    `SELECT id, type, title, description, category, location, event_date, status, photo_url,
            contact_name, contact_email, public_name, public_contact, moderation_status, moderation_reason, created_at,
            owner_uid, management_token_hash
     FROM items WHERE id = ?`,
    [id],
  );
  const item = items[0];
  if (!item) return null;
  if (!canManageItem(item, req.accountUser, token)) return null;
  delete item.owner_uid;
  delete item.management_token_hash;
  return item;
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

function requiredText(value, field, maxLength) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > maxLength) {
    throw invalid(`${field} is required and must be at most ${maxLength} characters.`);
  }
  return value.trim();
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

function validDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

async function attachLatestRevisions(items) {
  if (!items.length) return items;
  const ids = items.map((item) => item.id);
  const placeholders = ids.map(() => "?").join(", ");
  const [revisions] = await pool.execute(
    `SELECT item_id, status, moderation_reason, updated_at
     FROM listing_revisions
     WHERE item_id IN (${placeholders})
       AND id IN (
         SELECT MAX(id) FROM listing_revisions WHERE item_id IN (${placeholders}) GROUP BY item_id
       )`,
    [...ids, ...ids],
  );
  const revisionByItem = new Map(revisions.map((revision) => [String(revision.item_id), revision]));
  return items.map((item) => ({ ...item, latest_revision: revisionByItem.get(String(item.id)) || null }));
}

router.patch("/:id/edit", asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) throw invalid("Item ID is invalid.");
  const item = await findManagedItem(id, req.get("x-management-token"), req);
  if (!item) return res.status(404).json({ error: "Managed item not found." });
  if (item.moderation_status === "removed") {
    return res.status(409).json({ error: "Removed listings cannot be edited." });
  }
  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) throw invalid("Request body must be a JSON object.");
  const title = requiredText(req.body.title, "Title", 120);
  const description = requiredText(req.body.description, "Description", 2000);
  const category = requiredText(req.body.category, "Category", 60);
  if (!isItemCategory(category)) throw invalid("Choose a valid item category.");
  const location = requiredText(req.body.location, "Location", 160);
  if (!validDate(req.body.eventDate)) throw invalid("Enter a valid item date.");
  const publicContact = typeof req.body.publicContact === "string" ? req.body.publicContact.trim().slice(0, 254) : "";
  const authorName = req.accountUser?.username || item.public_name || "Listing Owner";
  const currentItem = await transaction(async (connection) => {
    const [items] = await connection.execute(
      "SELECT status, moderation_status FROM items WHERE id = ? FOR UPDATE",
      [id],
    );
    if (!items.length || items[0].moderation_status === "removed") {
      throw conflict("Removed listings cannot be edited.");
    }
    const [pendingRevisions] = await connection.execute(
      "SELECT id FROM listing_revisions WHERE item_id = ? AND status = 'pending_review' LIMIT 1",
      [id],
    );
    if (pendingRevisions.length) {
      throw conflict("An edit is already waiting for moderator review.");
    }
    await connection.execute(
      `INSERT INTO listing_revisions
        (item_id, title, description, category, location, event_date, public_name, public_contact, photo_url)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, title, description, category, location, req.body.eventDate, authorName, publicContact, item.photo_url],
    );
    return items[0];
  });
  res.status(202).json({
    item: { id, status: currentItem.status, moderation_status: currentItem.moderation_status },
    revisionStatus: "pending_review",
  });
}));

router.patch("/:id/resolve", asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) throw invalid("Item ID is invalid.");
  const item = await findManagedItem(id, req.get("x-management-token"), req);
  if (!item) return res.status(404).json({ error: "Managed item not found." });
  const result = await transaction(async (connection) => {
    return resolveItem(connection, id);
  });
  if (!result) return res.status(409).json({ error: "Only an open published listing can be marked resolved." });
  chatEvents.publish(await chatEvents.chatKeysForItem(pool, id), { type: "listing", itemId: id });
  res.json({ item: { id, status: "resolved" } });
}));

router.patch("/:id/reopen", asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) throw invalid("Item ID is invalid.");
  const item = await findManagedItem(id, req.get("x-management-token"), req);
  if (!item) return res.status(404).json({ error: "Managed item not found." });
  const result = await transaction((connection) => reopenItem(connection, id));
  if (!result) return res.status(409).json({ error: "Only a resolved published listing can be reopened." });
  chatEvents.publish(await chatEvents.chatKeysForItem(pool, id), { type: "listing", itemId: id });
  res.json({ item: { id, status: "open" } });
}));

router.delete("/:id", asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) throw invalid("Item ID is invalid.");
  const item = await findManagedItem(id, req.get("x-management-token"), req);
  if (!item) return res.status(404).json({ error: "Managed item not found." });
  const chatKeys = await chatEvents.chatKeysForItem(pool, id);
  const deleted = await transaction((connection) => deleteItem(connection, id));
  if (!deleted) return res.status(404).json({ error: "Managed item not found." });
  chatEvents.publish(chatKeys, { type: "listing", itemId: id });
  res.status(204).end();
}));

router.get("/moderation", requireAccountUser, asyncHandler(async (req, res) => {
  const [warnings] = await pool.execute(
    `SELECT reason, created_at
     FROM moderation_actions
     WHERE target_type = 'user' AND BINARY target_id = BINARY ? AND action = 'warn'
     ORDER BY created_at DESC LIMIT 20`,
    [req.accountUser.uid],
  );
  res.json({ warnings });
}));

router.get("/owned", requireAccountUser, asyncHandler(async (req, res) => {
  const [items] = await pool.execute(
    `SELECT id, type, title, description, category, location, event_date, status, photo_url,
            contact_name, contact_email, public_name, public_contact, moderation_status, moderation_reason, created_at
     FROM items WHERE BINARY owner_uid = BINARY ? ORDER BY created_at DESC LIMIT 300`,
     [req.accountUser.uid],
  );
  res.json({ items: (await attachLatestRevisions(items)).map((item) => ({ item })) });
}));

router.get("/:id", asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) throw invalid("Item ID is invalid.");
  const item = await findManagedItem(id, req.get("x-management-token"), req);
  if (!item) return res.status(404).json({ error: "Managed item not found." });

  const [revisions] = await pool.execute(
    `SELECT status, moderation_reason, updated_at
     FROM listing_revisions WHERE item_id = ? ORDER BY id DESC LIMIT 1`,
    [id],
  );
  res.json({ item: { ...item, latest_revision: revisions[0] || null } });
}));

module.exports = router;
