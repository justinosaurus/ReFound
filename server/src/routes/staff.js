const express = require("express");
const pool = require("../config/db");
const { loadAccountProfiles } = require("../lib/userProfiles");
const { requireStaff } = require("../lib/localAuth");
const { isItemCategory } = require("../lib/itemCategories");

const router = express.Router();
const statuses = ["pending_review", "published", "rejected", "hidden", "removed"];

function asyncHandler(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function invalid(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

function parseId(value) {
  if (!/^[1-9]\d*$/.test(value)) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) ? id : null;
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

function validDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

async function attachAccountProfiles(records, profileFields, additionalUids = []) {
  const uids = [...additionalUids];
  for (const record of records) {
    for (const [uidField] of profileFields) {
      if (record[uidField]) uids.push(record[uidField]);
    }
  }
  const profilesByUid = await loadAccountProfiles(uids);
  return records.map((record) => ({
    ...record,
    ...Object.fromEntries(profileFields.map(([uidField, profileField]) => [
      profileField,
      profilesByUid.get(record[uidField]) || null,
    ])),
  }));
}

router.use(requireStaff);

router.get("/summary", asyncHandler(async (_req, res) => {
  const [rows] = await pool.execute(
    `SELECT
       (SELECT COUNT(*) FROM items WHERE moderation_status = 'pending_review') AS pending_listings,
       (SELECT COUNT(*) FROM listing_revisions r
        WHERE r.status = 'pending_review'
          AND r.id = (SELECT MAX(newer.id) FROM listing_revisions newer
                      WHERE newer.item_id = r.item_id AND newer.status = 'pending_review')) AS pending_edits,
       (SELECT COUNT(*) FROM listing_reports WHERE status = 'open') AS listing_reports,
       (SELECT COUNT(*) FROM chat_reports WHERE status = 'open') AS chat_reports`,
  );
  res.json({
    summary: {
      pendingListings: Number(rows[0]?.pending_listings || 0),
      pendingEdits: Number(rows[0]?.pending_edits || 0),
      listingReports: Number(rows[0]?.listing_reports || 0),
      chatReports: Number(rows[0]?.chat_reports || 0),
    },
  });
}));

router.get("/items", asyncHandler(async (req, res) => {
  const status = req.query.status || "pending_review";
  if (status !== "all" && !statuses.includes(status)) {
    throw invalid("Status filter is invalid.");
  }

  const conditions = status === "all" ? [] : ["moderation_status = ?"];
  const values = status === "all" ? [] : [status];

  const [items] = await pool.execute(
    `SELECT id, type, title, description, category, location, event_date, status, photo_url,
            public_name, public_contact, moderation_status, moderation_reason, owner_uid, created_at
     FROM items ${conditions.length ? `WHERE ${conditions.join(" AND ")}` : ""}
     ORDER BY created_at DESC LIMIT 300`,
    values,
  );
  res.json({ items: await attachAccountProfiles(items, [["owner_uid", "ownerProfile"]]) });
}));

router.patch("/items/:id/moderation", asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) throw invalid("Item ID is invalid.");
  const action = req.body?.action;
  const reason = typeof req.body?.reason === "string" && req.body.reason.trim()
    ? req.body.reason.trim().slice(0, 1000)
    : null;
  if (!["approve", "reject", "hide"].includes(action)) {
    throw invalid("Moderation action must be approve, reject, or hide.");
  }
  if (["reject", "hide"].includes(action) && !reason) {
    throw invalid("A reason is required to reject or hide a listing.");
  }
  const moderationStatus = action === "approve" ? "published" : action === "reject" ? "rejected" : "hidden";
  await transaction(async (connection) => {
    const [items] = await connection.execute(
      "SELECT id, status, moderation_status FROM items WHERE id = ? FOR UPDATE",
      [id],
    );
    const item = items[0];
    if (!item) throw conflict("Listing not found.");
    if (item.moderation_status === "removed") throw conflict("Removed listings cannot be restored by moderation.");
    if (action === "hide" && item.moderation_status !== "published") {
      throw conflict("Only a published listing can be hidden.");
    }
    if (action === "reject" && item.moderation_status !== "pending_review") {
      throw conflict("Only a pending listing can be rejected.");
    }
    if (action === "approve" && !["pending_review", "rejected", "hidden"].includes(item.moderation_status)) {
      throw conflict("This listing is not eligible for approval.");
    }
    if (action === "approve" && item.status !== "open") {
      throw conflict("Resolved listings cannot be published.");
    }
    await connection.execute(
      "UPDATE items SET moderation_status = ?, moderation_reason = ? WHERE id = ?",
      [moderationStatus, reason, id],
    );
    await connection.execute(
      "INSERT INTO moderation_actions (actor_user_uid, actor_username, target_type, target_id, action, reason) VALUES (?, ?, 'listing', ?, ?, ?)",
      [req.accountUser.uid, req.accountUser.username, String(id), action, reason],
    );
  });
  res.json({ item: { id, moderation_status: moderationStatus, moderation_reason: reason } });
}));

router.patch("/items/:id", asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) throw invalid("Item ID is invalid.");
  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
    throw invalid("Request body must be a JSON object.");
  }

  const title = requiredText(req.body.title, "Title", 120);
  const description = requiredText(req.body.description, "Description", 2000);
  const category = requiredText(req.body.category, "Category", 60);
  if (!isItemCategory(category)) throw invalid("Choose a valid item category.");
  const location = requiredText(req.body.location, "Location", 160);
  if (!validDate(req.body.eventDate)) throw invalid("Enter a valid item date.");
  const publicContact = typeof req.body.publicContact === "string"
    ? req.body.publicContact.trim().slice(0, 254)
    : "";

  await transaction(async (connection) => {
    const [items] = await connection.execute(
      "SELECT id, status, moderation_status FROM items WHERE id = ? FOR UPDATE",
      [id],
    );
    const item = items[0];
    if (!item) throw conflict("Listing not found.");
    if (item.status === "resolved" || item.moderation_status === "removed") {
      throw conflict("Resolved or removed listings cannot be edited.");
    }

    const [pendingRevisions] = await connection.execute(
      "SELECT id FROM listing_revisions WHERE item_id = ? AND status = 'pending_review' FOR UPDATE",
      [id],
    );
    if (pendingRevisions.length) {
      const supersededReason = "Superseded by a staff edit.";
      await connection.execute(
        `UPDATE listing_revisions SET status = 'rejected', moderation_reason = ?
         WHERE item_id = ? AND status = 'pending_review'`,
        [supersededReason, id],
      );
      for (const revision of pendingRevisions) {
        await connection.execute(
          "INSERT INTO moderation_actions (actor_user_uid, actor_username, target_type, target_id, action, reason) VALUES (?, ?, 'listing_revision', ?, 'supersede', ?)",
          [req.accountUser.uid, req.accountUser.username, String(revision.id), supersededReason],
        );
      }
    }

    await connection.execute(
      `UPDATE items SET title = ?, description = ?, category = ?, location = ?, event_date = ?,
       public_contact = ? WHERE id = ?`,
      [title, description, category, location, req.body.eventDate, publicContact, id],
    );
    await connection.execute(
      "INSERT INTO moderation_actions (actor_user_uid, actor_username, target_type, target_id, action, reason) VALUES (?, ?, 'listing', ?, 'edit', NULL)",
      [req.accountUser.uid, req.accountUser.username, String(id)],
    );
  });

  res.json({
    item: {
      id,
      title,
      description,
      category,
      location,
      event_date: req.body.eventDate,
      public_contact: publicContact,
    },
  });
}));

router.get("/revisions", asyncHandler(async (req, res) => {
  const [revisions] = await pool.execute(
    `SELECT r.id, r.item_id, r.title, r.description, r.category, r.location, r.event_date,
            r.public_name, r.public_contact, r.photo_url, r.status, r.moderation_reason, r.created_at,
            i.title AS current_title, i.type, i.owner_uid
     FROM listing_revisions r JOIN items i ON i.id = r.item_id
     WHERE r.status = 'pending_review'
       AND r.id = (
         SELECT MAX(newer.id) FROM listing_revisions newer
         WHERE newer.item_id = r.item_id AND newer.status = 'pending_review'
       )
     ORDER BY r.created_at DESC LIMIT 300`,
  );
  res.json({ revisions: await attachAccountProfiles(revisions, [["owner_uid", "ownerProfile"]]) });
}));

router.get("/listing-reports", asyncHandler(async (_req, res) => {
  const [reports] = await pool.execute(
    `SELECT r.id, r.item_id, r.reason, r.created_at, i.title, i.type, i.category, i.location,
            i.description, i.photo_url, i.moderation_status, i.status AS item_status, i.owner_uid,
            reporter_profile.account_uid AS reporter_uid
     FROM listing_reports r JOIN items i ON i.id = r.item_id
     LEFT JOIN user_profiles reporter_profile
       ON r.reporter_kind = 'account'
       AND SHA2(reporter_profile.account_uid, 256) = r.reporter_key_hash
     WHERE r.status = 'open' ORDER BY r.created_at DESC LIMIT 200`,
  );
  res.json({
    reports: await attachAccountProfiles(reports, [
      ["owner_uid", "ownerProfile"],
      ["reporter_uid", "reporterProfile"],
    ]),
  });
}));

router.patch("/listing-reports/:reportId", asyncHandler(async (req, res) => {
  const reportId = parseId(req.params.reportId);
  if (!reportId) throw invalid("Report ID is invalid.");
  const action = req.body?.action;
  if (!["reviewed", "dismissed"].includes(action)) {
    throw invalid("Report action must be reviewed or dismissed.");
  }
  await transaction(async (connection) => {
    const [reports] = await connection.execute(
      "SELECT id, item_id, reason FROM listing_reports WHERE id = ? AND status = 'open' FOR UPDATE",
      [reportId],
    );
    const report = reports[0];
    if (!report) throw conflict("Open listing report not found.");
    await connection.execute(
      "UPDATE listing_reports SET status = ?, reviewed_at = CURRENT_TIMESTAMP WHERE id = ?",
      [action, reportId],
    );
    await connection.execute(
      "INSERT INTO moderation_actions (actor_user_uid, actor_username, target_type, target_id, action, reason) VALUES (?, ?, 'listing', ?, ?, ?)",
      [
        req.accountUser.uid,
        req.accountUser.username,
        String(report.item_id),
        action === "reviewed" ? "review_listing_report" : "dismiss_listing_report",
        report.reason,
      ],
    );
  });
  res.json({ report: { id: reportId, status: action } });
}));

router.patch("/revisions/:id/moderation", asyncHandler(async (req, res) => {
  const revisionId = parseId(req.params.id);
  if (!revisionId) throw invalid("Revision ID is invalid.");
  const action = req.body?.action;
  const reason = null;
  if (action !== "approve") throw invalid("Revision action must be approve.");
  await transaction(async (connection) => {
    const [revisions] = await connection.execute(
      "SELECT * FROM listing_revisions WHERE id = ? AND status = 'pending_review' FOR UPDATE",
      [revisionId],
    );
    const revision = revisions[0];
    if (!revision) throw conflict("Pending revision not found.");
    const [items] = await connection.execute(
      "SELECT id, status, moderation_status, moderation_reason FROM items WHERE id = ? FOR UPDATE",
      [revision.item_id],
    );
    const item = items[0];
    if (!item || item.status === "resolved" || item.moderation_status === "removed") {
      throw conflict("The listing is resolved or removed and cannot accept this edit.");
    }
    const [olderRevisions] = await connection.execute(
      "SELECT id FROM listing_revisions WHERE item_id = ? AND id < ? AND status = 'pending_review' FOR UPDATE",
      [revision.item_id, revisionId],
    );
    if (olderRevisions.length) {
      const supersededReason = "Superseded by a newer owner edit.";
      await connection.execute(
        `UPDATE listing_revisions SET status = 'rejected', moderation_reason = ?
         WHERE item_id = ? AND id < ? AND status = 'pending_review'`,
        [supersededReason, revision.item_id, revisionId],
      );
      for (const older of olderRevisions) {
        await connection.execute(
          "INSERT INTO moderation_actions (actor_user_uid, actor_username, target_type, target_id, action, reason) VALUES (?, ?, 'listing_revision', ?, 'supersede', ?)",
          [req.accountUser.uid, req.accountUser.username, String(older.id), supersededReason],
        );
      }
    }
    if (action === "approve") {
      const nextModerationStatus = item.moderation_status === "hidden" ? "hidden" : "published";
      const nextModerationReason = nextModerationStatus === "hidden" ? item.moderation_reason : null;
      await connection.execute(
        `UPDATE items SET title = ?, description = ?, category = ?, location = ?, event_date = ?,
         public_name = ?, public_contact = ?, photo_url = ?, moderation_status = ?, moderation_reason = ?
         WHERE id = ?`,
        [revision.title, revision.description, revision.category, revision.location, revision.event_date,
         revision.public_name, revision.public_contact, revision.photo_url, nextModerationStatus,
         nextModerationReason, revision.item_id],
      );
    }
    await connection.execute(
      "UPDATE listing_revisions SET status = ?, moderation_reason = ? WHERE id = ?",
      [action === "approve" ? "approved" : "rejected", reason, revisionId],
    );
    await connection.execute(
      "INSERT INTO moderation_actions (actor_user_uid, actor_username, target_type, target_id, action, reason) VALUES (?, ?, 'listing_revision', ?, ?, ?)",
      [req.accountUser.uid, req.accountUser.username, String(revisionId), action, reason],
    );
  });
}));

module.exports = router;
