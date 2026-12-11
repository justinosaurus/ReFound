const express = require("express");
const pool = require("../config/db");
const { requireAccountUser } = require("../lib/localAuth");

const router = express.Router();

function asyncHandler(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function invalid(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function requiredText(value, field, maxLength) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > maxLength) {
    throw invalid(`${field} is required and must be at most ${maxLength} characters.`);
  }
  return value.trim();
}

router.put("/", requireAccountUser, asyncHandler(async (req, res) => {
  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
    throw invalid("Request body must be a JSON object.");
  }
  const firstName = requiredText(req.body.firstName, "First name", 80);
  const lastName = requiredText(req.body.lastName, "Last name", 80);

  await pool.execute(
    `INSERT INTO user_profiles (account_uid, first_name, last_name)
     VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE first_name = VALUES(first_name),
       last_name = VALUES(last_name)`,
    [req.accountUser.uid, firstName, lastName],
  );
  res.json({ profile: { firstName, lastName } });
}));

module.exports = router;
