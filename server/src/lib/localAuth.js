const crypto = require("node:crypto");

const sessions = new Map();
const sessionLifetime = 8 * 60 * 60 * 1000;

function createAccountSession(account) {
  const token = crypto.randomBytes(32).toString("base64url");
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  const expiresAt = Date.now() + sessionLifetime;
  sessions.set(tokenHash, {
    user: { uid: account.uid, email: account.email },
    expiresAt,
  });
  return { token, expiresAt };
}

function createOptionalAccountUser() {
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
    if (!session || session.expiresAt <= Date.now()) {
      sessions.delete(tokenHash);
      return res.status(401).json({ error: "Your sign-in has expired. Sign in again." });
    }
    req.accountUser = session.user;
    req.accountSessionTokenHash = tokenHash;
    return next();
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

function revokeAccountSession(tokenHash) {
  sessions.delete(tokenHash);
}

module.exports = {
  createAccountSession,
  createOptionalAccountUser,
  optionalAccountUser,
  requireAccountUser,
  revokeAccountSession,
};
