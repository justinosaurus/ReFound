const express = require("express");
const pool = require("../config/db");
const { optionalFirebaseUser } = require("../lib/firebaseAuth");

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

router.put("/", optionalFirebaseUser, asyncHandler(async (req, res) => {
  if (!req.firebaseUser) throw invalid("Sign in to save your account details.", 401);
  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
    throw invalid("Request body must be a JSON object.");
  }
  if (typeof req.firebaseUser.email !== "string" || !req.firebaseUser.email) {
    throw invalid("A valid email address is required for this account.");
  }

  const firstName = requiredText(req.body.firstName, "First name", 80);
  const lastName = requiredText(req.body.lastName, "Last name", 80);

  await pool.execute(
    `INSERT INTO user_profiles (firebase_uid, first_name, last_name)
     VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE first_name = VALUES(first_name),
       last_name = VALUES(last_name)`,
    [req.firebaseUser.uid, firstName, lastName],
  );
  res.json({ profile: { firstName, lastName } });
}));

module.exports = router;
