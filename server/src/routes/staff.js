const express = require("express");
const pool = require("../config/db");
const { requireStaff } = require("./staffAuth");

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

function conflict(message) {
  const error = new Error(message);
  error.status = 409;
  return error;
}

router.use(requireStaff);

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
  res.json({ items });
}));

router.patch("/items/:id/moderation", asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) throw invalid("Item ID is invalid.");
  const action = req.body?.action;
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim().slice(0, 1000) : null;
  if (!["approve", "reject", "hide", "remove"].includes(action)) {
    throw invalid("Moderation action must be approve, reject, hide, or remove.");
  }
  if (["reject", "hide", "remove"].includes(action) && !reason) {
    throw invalid("A moderation reason is required.");
  }
  const moderationStatus = action === "approve" ? "published"
    : action === "reject" ? "rejected"
      : action === "hide" ? "hidden" : "removed";
  await transaction(async (connection) => {
    const [items] = await connection.execute(
      "SELECT id, status, moderation_status FROM items WHERE id = ? FOR UPDATE",
      [id],
    );
    const item = items[0];
    if (!item) throw conflict("Listing not found.");
    if (item.moderation_status === "removed" && action !== "remove") {
      throw conflict("Removed listings cannot be restored by moderation.");
    }
    if (action === "reject" && item.moderation_status !== "pending_review") {
      throw conflict("Only a new listing pending review can be rejected.");
    }
    if (action === "hide" && item.moderation_status !== "published") {
      throw conflict("Only a published listing can be hidden.");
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
      "INSERT INTO moderation_actions (actor_staff_id, actor_username, target_type, target_id, action, reason) VALUES (?, ?, 'listing', ?, ?, ?)",
      [req.staffSession.session.userId, req.staffSession.session.username, String(id), action, reason],
    );
  });
  res.json({ item: { id, moderation_status: moderationStatus, moderation_reason: reason } });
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
  res.json({ revisions });
}));

router.get("/listing-reports", asyncHandler(async (_req, res) => {
  const [reports] = await pool.execute(
    `SELECT r.id, r.item_id, r.reason, r.created_at, i.title, i.type, i.category, i.location,
            i.description, i.photo_url, i.moderation_status
     FROM listing_reports r JOIN items i ON i.id = r.item_id
     WHERE r.status = 'open' ORDER BY r.created_at DESC LIMIT 200`,
  );
  res.json({ reports });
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
      "INSERT INTO moderation_actions (actor_staff_id, actor_username, target_type, target_id, action, reason) VALUES (?, ?, 'listing', ?, ?, ?)",
      [
        req.staffSession.session.userId,
        req.staffSession.session.username,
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
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim().slice(0, 1000) : null;
  if (!["approve", "reject"].includes(action)) throw invalid("Revision action must be approve or reject.");
  if (action === "reject" && !reason) throw invalid("A moderation reason is required.");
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
          "INSERT INTO moderation_actions (actor_staff_id, actor_username, target_type, target_id, action, reason) VALUES (?, ?, 'listing_revision', ?, 'supersede', ?)",
          [req.staffSession.session.userId, req.staffSession.session.username, String(older.id), supersededReason],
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
      "INSERT INTO moderation_actions (actor_staff_id, actor_username, target_type, target_id, action, reason) VALUES (?, ?, 'listing_revision', ?, ?, ?)",
      [req.staffSession.session.userId, req.staffSession.session.username, String(revisionId), action, reason],
    );
  });
  res.json({ revision: { id: revisionId, status: action === "approve" ? "approved" : "rejected" } });
}));

router.post("/users/:uid/moderation", asyncHandler(async (req, res) => {
  const uid = req.params.uid;
  if (typeof uid !== "string" || !uid || uid.length > 128 || /[\u0000-\u001f\u007f/]/.test(uid)) {
    throw invalid("User ID is invalid.");
  }
  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
    throw invalid("Request body must be a JSON object.");
  }
  const { action } = req.body;
  const reason = requiredText(req.body.reason, "Reason", 1000);
  if (!["warn", "suspend", "unsuspend"].includes(action)) {
    throw invalid("User action must be warn, suspend, or unsuspend.");
  }
  await transaction(async (connection) => {
    if (action === "warn") {
      await connection.execute(
        "INSERT INTO moderation_actions (actor_staff_id, actor_username, target_type, target_id, action, reason) VALUES (?, ?, 'user', ?, ?, ?)",
        [req.staffSession.session.userId, req.staffSession.session.username, uid, action, reason],
      );
      return;
    }
    if (action === "suspend") {
      await connection.execute(
        `INSERT INTO user_suspensions (firebase_uid, reason, actor_staff_id, actor_username)
         VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE reason = VALUES(reason), actor_staff_id = VALUES(actor_staff_id),
         actor_username = VALUES(actor_username), suspended_at = CURRENT_TIMESTAMP`,
        [uid, reason, req.staffSession.session.userId, req.staffSession.session.username],
      );
    } else {
      const [result] = await connection.execute("DELETE FROM user_suspensions WHERE firebase_uid = ?", [uid]);
      if (!result.affectedRows) throw conflict("This account is not suspended.");
    }
    await connection.execute(
      "INSERT INTO moderation_actions (actor_staff_id, actor_username, target_type, target_id, action, reason) VALUES (?, ?, 'user', ?, ?, ?)",
      [req.staffSession.session.userId, req.staffSession.session.username, uid, action, reason],
    );
  });
  res.json({ user: { uid, action } });
}));

module.exports = router;
