const crypto = require("node:crypto");
const pool = require("../config/db");

const sessions = new Map();
const sessionLifetime = 8 * 60 * 60 * 1000;

function createAccountSession(account) {
  const token = crypto.randomBytes(32).toString("base64url");
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  const expiresAt = Date.now() + sessionLifetime;
  const user = {
    uid: account.uid,
    username: account.username,
    email: account.email,
    role: account.role,
  };
  sessions.set(tokenHash, {
    user,
    expiresAt,
  });
  return { token, tokenHash, expiresAt, user };
}

async function persistAccountSession(session) {
  await pool.execute(
    `INSERT INTO account_sessions (token_hash, account_uid, expires_at)
     VALUES (?, ?, FROM_UNIXTIME(?))`,
    [session.tokenHash, session.user.uid, Math.floor(session.expiresAt / 1000)],
  );
}

function createOptionalAccountUser({ persistent = true } = {}) {
  return function optionalAccountUser(req, res, next) {
    if (req.accountUser) return next();
    const authorization = req.get("authorization");
    if (!authorization) {
      req.accountUser = null;
      return next();
    }

    const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(authorization);
    if (!match) return res.status(401).json({ error: "A valid account sign-in is required." });

    const tokenHash = crypto.createHash("sha256").update(match[1]).digest("hex");
    const session = sessions.get(tokenHash);
    if (session && session.expiresAt > Date.now()) {
      req.accountUser = session.user;
      req.accountSessionTokenHash = tokenHash;
      return next();
    }
    if (session) sessions.delete(tokenHash);
    if (!persistent) {
      return res.status(401).json({ error: "Your sign-in has expired. Sign in again." });
    }

    pool.execute(
      `SELECT s.expires_at, u.uid, u.username, u.email, u.role
       FROM account_sessions s
       JOIN user_accounts u ON u.uid = s.account_uid
       WHERE s.token_hash = ? AND s.expires_at > CURRENT_TIMESTAMP`,
      [tokenHash],
    ).then(([rows]) => {
      const storedSession = rows[0];
      if (!storedSession) {
        return res.status(401).json({ error: "Your sign-in has expired. Sign in again." });
      }
      const restoredSession = {
        user: {
          uid: storedSession.uid,
          username: storedSession.username,
          email: storedSession.email,
          role: storedSession.role,
        },
        expiresAt: new Date(storedSession.expires_at).getTime(),
      };
      sessions.set(tokenHash, restoredSession);
      req.accountUser = restoredSession.user;
      req.accountSessionTokenHash = tokenHash;
      return next();
    }).catch((error) => next(error));
    return undefined;
  };
}

const optionalAccountUser = createOptionalAccountUser();

function requireAccountUser(req, res, next) {
  return optionalAccountUser(req, res, (error) => {
    if (error) return next(error);
    if (!req.accountUser) return res.status(401).json({ error: "Sign in is required." });
    return next();
  });
}

function requireStaff(req, res, next) {
  return optionalAccountUser(req, res, (error) => {
    if (error) return next(error);
    if (!req.accountUser) return res.status(401).json({ error: "Sign in is required." });
    if (req.accountUser.role !== "staff") {
      return res.status(403).json({ error: "Staff access is required." });
    }
    return next();
  });
}

async function revokeAccountSession(tokenHash, { persistent = true } = {}) {
  sessions.delete(tokenHash);
  if (persistent) {
    await pool.execute("DELETE FROM account_sessions WHERE token_hash = ?", [tokenHash]);
  }
}

module.exports = {
  createAccountSession,
  persistAccountSession,
  createOptionalAccountUser,
  optionalAccountUser,
  requireAccountUser,
  requireStaff,
  revokeAccountSession,
};
