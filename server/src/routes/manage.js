const express = require("express");
const pool = require("../config/db");
const { optionalFirebaseUser, requireFirebaseUser } = require("../lib/firebaseAuth");
const { canManageItem } = require("../lib/managementAuthorization");

const router = express.Router();
router.use(optionalFirebaseUser);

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
    `SELECT id, type, title, description, category, location, event_date, status, storage_location, photo_url,
            contact_name, contact_email, public_name, public_contact, moderation_status, moderation_reason, created_at,
            owner_uid, management_token_hash
     FROM items WHERE id = ?`,
    [id],
  );
  const item = items[0];
  if (!item) return null;
  if (!canManageItem(item, req.firebaseUser, token)) return null;
  delete item.owner_uid;
  delete item.management_token_hash;
  return item;
}

function invalid(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

function requiredText(value, field, maxLength) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > maxLength) {
    throw invalid(`${field} is required and must be at most ${maxLength} characters.`);
  }
  return value.trim();
}

function validDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

router.patch("/:id/edit", asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) throw invalid("Item ID is invalid.");
  const item = await findManagedItem(id, req.get("x-management-token"), req);
  if (!item) return res.status(404).json({ error: "Managed item not found." });
  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) throw invalid("Request body must be a JSON object.");
  const title = requiredText(req.body.title, "Title", 120);
  const description = requiredText(req.body.description, "Description", 2000);
  const category = requiredText(req.body.category, "Category", 60);
  const location = requiredText(req.body.location, "Location", 160);
  if (!validDate(req.body.eventDate)) throw invalid("Enter a valid item date.");
  const publicName = typeof req.body.publicName === "string" ? req.body.publicName.trim().slice(0, 100) : "";
  const publicContact = typeof req.body.publicContact === "string" ? req.body.publicContact.trim().slice(0, 254) : "";
  await pool.execute(
    `INSERT INTO listing_revisions
      (item_id, title, description, category, location, event_date, public_name, public_contact, photo_url)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, title, description, category, location, req.body.eventDate, publicName, publicContact, item.photo_url],
  );
  res.status(202).json({ item: { id, status: "pending_review", moderation_status: "published" }, revisionStatus: "pending_review" });
}));

router.patch("/:id/resolve", asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) throw invalid("Item ID is invalid.");
  const item = await findManagedItem(id, req.get("x-management-token"), req);
  if (!item) return res.status(404).json({ error: "Managed item not found." });
  await pool.execute(
    "UPDATE items SET status = 'resolved', status_before_resolved = status WHERE id = ?",
    [id],
  );
  res.json({ item: { id, status: "resolved" } });
}));

router.patch("/:id/remove", asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) throw invalid("Item ID is invalid.");
  const item = await findManagedItem(id, req.get("x-management-token"), req);
  if (!item) return res.status(404).json({ error: "Managed item not found." });
  await pool.execute("UPDATE items SET moderation_status = 'removed' WHERE id = ?", [id]);
  res.json({ item: { id, moderation_status: "removed" } });
}));

router.get("/owned", requireFirebaseUser, asyncHandler(async (req, res) => {
  const [items] = await pool.execute(
    `SELECT id, type, title, description, category, location, event_date, status, storage_location, photo_url,
            contact_name, contact_email, public_name, public_contact, moderation_status, moderation_reason, created_at
     FROM items WHERE owner_uid = ? ORDER BY created_at DESC LIMIT 300`,
    [req.firebaseUser.uid],
  );
  const ids = items.map((item) => item.id);
  let claims = [];
  if (ids.length) {
    const placeholders = ids.map(() => "?").join(", ");
    [claims] = await pool.execute(
      `SELECT id, item_id, claimant_name, claimant_email, message, status, created_at
       FROM claims WHERE item_id IN (${placeholders}) ORDER BY created_at DESC`,
      ids,
    );
  }
  const claimsByItem = new Map(items.map((item) => [String(item.id), []]));
  for (const claim of claims) claimsByItem.get(String(claim.item_id))?.push(claim);
  res.json({ items: items.map((item) => ({ item, claims: claimsByItem.get(String(item.id)) })) });
}));

router.get("/:id", asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) throw invalid("Item ID is invalid.");
  const item = await findManagedItem(id, req.get("x-management-token"), req);
  if (!item) return res.status(404).json({ error: "Managed item not found." });

  const [claims] = await pool.execute(
    `SELECT id, claimant_name, claimant_email, message, status, created_at
     FROM claims WHERE item_id = ? ORDER BY created_at DESC`,
    [id],
  );
  res.json({ item, claims });
}));

router.patch("/:id/status", (_req, res) => {
  res.status(403).json({ error: "Only staff can change item status." });
});

router.patch("/:id/claims/:claimId", (_req, res) => {
  res.status(403).json({ error: "Only staff can decide claims." });
});

module.exports = router;
