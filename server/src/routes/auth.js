const crypto = require("node:crypto");
const { promisify } = require("node:util");
const express = require("express");
const pool = require("../config/db");
const {
  createAccountSession,
  persistAccountSession,
  optionalAccountUser,
  requireAccountUser,
  revokeAccountSession,
} = require("../lib/localAuth");

const router = express.Router();
const scrypt = promisify(crypto.scrypt);
const loginFailures = new Map();
const loginWindow = 15 * 60 * 1000;
const maxLoginFailures = 10;

function asyncHandler(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function bodyObject(req) {
  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
    const error = new Error("Request body must be a JSON object.");
    error.status = 400;
    throw error;
  }
  return req.body;
}

function validEmail(value) {
  return typeof value === "string" && value.length <= 254 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

function validUsername(value) {
  return typeof value === "string" && /^[a-zA-Z0-9_.-]{3,30}$/.test(value.trim());
}

function invalid(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  return error;
}

async function createSessionResponse(res, account, status = 200) {
  const session = createAccountSession(account);
  await persistAccountSession(session);
  const { tokenHash, ...clientSession } = session;
  res.status(status).json({
    ...clientSession,
    user: {
      uid: account.uid,
      username: account.username,
      email: account.email,
      role: account.role,
    },
  });
}

router.post("/register", asyncHandler(async (req, res) => {
  const body = bodyObject(req);
  if (!validUsername(body.username)) {
    throw invalid("Username must be 3 to 30 characters and contain only letters, numbers, dots, underscores, or hyphens.");
  }
  if (!validEmail(body.email)) throw invalid("Enter a valid email address.");
  if (typeof body.password !== "string" || body.password.length < 6 || body.password.length > 128) {
    throw invalid("Password must be between 6 and 128 characters.");
  }
  if (typeof body.firstName !== "string" || !body.firstName.trim() || body.firstName.trim().length > 80 ||
      typeof body.lastName !== "string" || !body.lastName.trim() || body.lastName.trim().length > 80) {
    throw invalid("Enter a first and last name, each no longer than 80 characters.");
  }

  const email = body.email.trim().toLowerCase();
  const username = body.username.trim().toLowerCase();
  const uid = crypto.randomUUID();
  const salt = crypto.randomBytes(16).toString("hex");
  const derivedKey = await scrypt(body.password, salt, 64);
  const passwordHash = `scrypt$${salt}$${derivedKey.toString("hex")}`;
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await connection.execute(
      "INSERT INTO user_accounts (uid, username, email, password_hash, role) VALUES (?, ?, ?, ?, 'user')",
      [uid, username, email, passwordHash],
    );
    await connection.execute(
      "INSERT INTO user_profiles (account_uid, first_name, last_name) VALUES (?, ?, ?)",
      [uid, body.firstName.trim(), body.lastName.trim()],
    );
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    if (error.code === "ER_DUP_ENTRY") {
      const [matches] = await connection.execute(
        "SELECT username, email FROM user_accounts WHERE username = ? OR email = ? LIMIT 1",
        [username, email],
      );
      const match = matches[0];
      if (match?.username === username) {
        throw invalid("That username is already in use.", 409);
      }
      throw invalid("An account already uses this email. Sign in instead.", 409);
    }
    throw error;
  } finally {
    connection.release();
  }

  await createSessionResponse(res, { uid, username, email, role: "user" }, 201);
}));

router.post("/login", asyncHandler(async (req, res) => {
  const body = bodyObject(req);
  if (typeof body.identifier !== "string" || !body.identifier.trim() ||
      body.identifier.length > 254 || typeof body.password !== "string" || body.password.length > 128) {
    throw invalid("Enter a username or email address and password.");
  }

  const ip = req.ip;
  const previousFailures = loginFailures.get(ip);
  if (previousFailures && Date.now() - previousFailures.startedAt < loginWindow &&
      previousFailures.count >= maxLoginFailures) {
    return res.status(429).json({ error: "Too many sign-in attempts. Try again in 15 minutes." });
  }
  if (previousFailures && Date.now() - previousFailures.startedAt >= loginWindow) {
    loginFailures.delete(ip);
  }

  const identifier = body.identifier.trim().toLowerCase();
  const [accounts] = await pool.execute(
    "SELECT uid, username, email, password_hash, role FROM user_accounts WHERE username = ? OR email = ? LIMIT 1",
    [identifier, identifier],
  );
  const [algorithm, salt, expectedHex] = (accounts[0]?.password_hash || "").split("$");
  let valid = false;
  if (algorithm === "scrypt" && salt && /^[0-9a-f]{128}$/.test(expectedHex || "")) {
    const actual = await scrypt(body.password, salt, 64);
    valid = crypto.timingSafeEqual(actual, Buffer.from(expectedHex, "hex"));
  } else {
    await scrypt(body.password || "invalid-login", "refound-invalid-login-salt", 64);
  }
  if (!valid) {
    const current = loginFailures.get(ip);
    loginFailures.set(ip, {
      startedAt: current && Date.now() - current.startedAt < loginWindow ? current.startedAt : Date.now(),
      count: current && Date.now() - current.startedAt < loginWindow ? current.count + 1 : 1,
    });
    return res.status(401).json({ error: "Username, email, or password is incorrect." });
  }

  loginFailures.delete(ip);
  await createSessionResponse(res, accounts[0]);
}));

router.get("/session", requireAccountUser, (req, res) => {
  res.json({ user: req.accountUser });
});

router.post("/logout", optionalAccountUser, asyncHandler(async (req, res) => {
  if (req.accountSessionTokenHash) await revokeAccountSession(req.accountSessionTokenHash);
  res.status(204).end();
}));

module.exports = router;
