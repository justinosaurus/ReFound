const crypto = require("node:crypto");
const { promisify } = require("node:util");
const express = require("express");
const pool = require("../config/db");
const firebaseAuth = require("../lib/firebaseAuth");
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
const resendLimits = new Map();
const resetLimits = new Map();
// Accounts managed by Firebase keep this marker instead of a local password hash.
// Older accounts with a "scrypt$..." hash still sign in locally (e.g. seeded staff accounts).
const firebaseMarker = "firebase";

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

function loginRateLimited(ip) {
  const previous = loginFailures.get(ip);
  if (previous && Date.now() - previous.startedAt >= loginWindow) {
    loginFailures.delete(ip);
    return false;
  }
  return Boolean(previous && previous.count >= maxLoginFailures);
}

function recordLoginFailure(ip) {
  const current = loginFailures.get(ip);
  const inWindow = current && Date.now() - current.startedAt < loginWindow;
  loginFailures.set(ip, {
    startedAt: inWindow ? current.startedAt : Date.now(),
    count: inWindow ? current.count + 1 : 1,
  });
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

// Checks the password for an account row. Returns:
//   { valid: false }                                  wrong credentials
//   { valid: true, idToken }                          Firebase account (idToken used for verification checks)
//   { valid: true, idToken: null }                    legacy local account
async function checkPassword(account, password) {
  const hash = account?.password_hash || "";

  if (hash === firebaseMarker && account.email) {
    try {
      const { idToken } = await firebaseAuth.signIn(account.email, password);
      return { valid: true, idToken };
    } catch (error) {
      if (error.badCredentials) return { valid: false };
      throw error;
    }
  }

  const [algorithm, salt, expectedHex] = hash.split("$");
  if (algorithm === "scrypt" && salt && /^[0-9a-f]{128}$/.test(expectedHex || "")) {
    const actual = await scrypt(password, salt, 64);
    return { valid: crypto.timingSafeEqual(actual, Buffer.from(expectedHex, "hex")), idToken: null };
  }

  await scrypt(password || "invalid-login", "refound-invalid-login-salt", 64);
  return { valid: false };
}

async function findAccount(identifier) {
  const normalized = identifier.trim().toLowerCase();
  const [accounts] = await pool.execute(
    "SELECT uid, username, email, password_hash, role FROM user_accounts WHERE username = ? OR email = ? LIMIT 1",
    [normalized, normalized],
  );
  return accounts[0];
}

function validCredentialsBody(body) {
  return typeof body.identifier === "string" && body.identifier.trim() &&
    body.identifier.length <= 254 && typeof body.password === "string" && body.password.length <= 128;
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

  // Check the database first so we don't create a Firebase user for a taken username/email.
  const [existing] = await pool.execute(
    "SELECT username, email FROM user_accounts WHERE username = ? OR email = ? LIMIT 1",
    [username, email],
  );
  if (existing[0]) {
    throw invalid(
      existing[0].username === username
        ? "That username is already in use."
        : "An account already uses this email. Sign in instead.",
      409,
    );
  }

  // Firebase receives only the email and password. Its uid becomes our account uid.
  const { uid, idToken } = await firebaseAuth.signUp(email, body.password);

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await connection.execute(
      "INSERT INTO user_accounts (uid, username, email, password_hash, role) VALUES (?, ?, ?, ?, 'user')",
      [uid, username, email, firebaseMarker],
    );
    await connection.execute(
      "INSERT INTO user_profiles (account_uid, first_name, last_name) VALUES (?, ?, ?)",
      [uid, body.firstName.trim(), body.lastName.trim()],
    );
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    await firebaseAuth.deleteUser(idToken);
    if (error.code === "ER_DUP_ENTRY") {
      throw invalid("That username or email is already in use.", 409);
    }
    throw error;
  } finally {
    connection.release();
  }

  let verificationEmailSent = true;
  try {
    await firebaseAuth.sendVerificationEmail(idToken);
  } catch (error) {
    verificationEmailSent = false;
    console.error("Could not send verification email.", error.firebaseCode || error.message);
  }

  // No session yet: the user must verify their email first, then sign in.
  res.status(201).json({ verificationRequired: true, verificationEmailSent, email });
}));

router.post("/login", asyncHandler(async (req, res) => {
  const body = bodyObject(req);
  if (!validCredentialsBody(body)) throw invalid("Enter a username or email address and password.");

  const ip = req.ip;
  if (loginRateLimited(ip)) {
    return res.status(429).json({ error: "Too many sign-in attempts. Try again in 15 minutes." });
  }

  const account = await findAccount(body.identifier);
  const result = await checkPassword(account, body.password);
  if (!result.valid) {
    recordLoginFailure(ip);
    return res.status(401).json({ error: "Username, email, or password is incorrect." });
  }

  if (result.idToken && !(await firebaseAuth.isEmailVerified(result.idToken))) {
    return res.status(403).json({
      error: "Verify your email address before signing in. Check your inbox for the verification link.",
      code: "email_not_verified",
      email: account.email,
    });
  }

  loginFailures.delete(ip);
  await createSessionResponse(res, account);
}));

// Sends the verification email again. Requires the password so it can't be used to spam other people's inboxes.
router.post("/resend-verification", asyncHandler(async (req, res) => {
  const body = bodyObject(req);
  if (!validCredentialsBody(body)) throw invalid("Enter a username or email address and password.");

  const ip = req.ip;
  const now = Date.now();
  const entry = resendLimits.get(ip);
  if (entry && now - entry.startedAt < 60 * 1000) {
    if (entry.count >= 3) return res.status(429).json({ error: "Too many requests. Try again in a minute." });
    entry.count += 1;
  } else {
    resendLimits.set(ip, { startedAt: now, count: 1 });
  }
  if (loginRateLimited(ip)) {
    return res.status(429).json({ error: "Too many sign-in attempts. Try again in 15 minutes." });
  }

  const account = await findAccount(body.identifier);
  const result = await checkPassword(account, body.password);
  if (!result.valid) {
    recordLoginFailure(ip);
    return res.status(401).json({ error: "Username, email, or password is incorrect." });
  }
  if (!result.idToken || await firebaseAuth.isEmailVerified(result.idToken)) {
    return res.json({ ok: true, alreadyVerified: true });
  }

  await firebaseAuth.sendVerificationEmail(result.idToken);
  res.json({ ok: true, alreadyVerified: false });
}));

// Always answers the same way so it can't be used to find out which emails or usernames have accounts.
router.post("/forgot-password", asyncHandler(async (req, res) => {
  const body = bodyObject(req);
  if (typeof body.identifier !== "string" || !body.identifier.trim() || body.identifier.length > 254) {
    throw invalid("Enter your username or email address.");
  }

  const now = Date.now();
  const entry = resetLimits.get(req.ip);
  if (entry && now - entry.startedAt < 60 * 1000) {
    if (entry.count >= 5) return res.status(429).json({ error: "Too many requests. Try again in a minute." });
    entry.count += 1;
  } else {
    resetLimits.set(req.ip, { startedAt: now, count: 1 });
  }

  const account = await findAccount(body.identifier);
  // Only Firebase-managed accounts can be reset; older local-password accounts have no Firebase user.
  if (account?.password_hash === firebaseMarker && account.email) {
    try {
      await firebaseAuth.sendPasswordReset(account.email);
    } catch (error) {
      console.error("Could not send password reset email.", error.firebaseCode || error.message);
    }
  }
  res.json({ ok: true });
}));

router.get("/session", requireAccountUser, (req, res) => {
  res.json({ user: req.accountUser });
});

router.post("/logout", optionalAccountUser, asyncHandler(async (req, res) => {
  if (req.accountSessionTokenHash) await revokeAccountSession(req.accountSessionTokenHash);
  res.status(204).end();
}));

module.exports = router;
