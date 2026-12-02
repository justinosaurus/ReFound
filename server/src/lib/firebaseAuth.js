const { getAuth } = require("firebase-admin/auth");
const { getApps, initializeApp } = require("firebase-admin/app");
const pool = require("../config/db");

async function findUserSuspension(uid) {
  const [rows] = await pool.execute(
    "SELECT reason, suspended_at FROM user_suspensions WHERE firebase_uid = ?",
    [uid],
  );
  return rows[0] || null;
}

function projectAuth() {
  const projectId = process.env.FIREBASE_PROJECT_ID;
  if (!projectId) {
    const error = new Error("Firebase authentication is not configured on the server.");
    error.status = 503;
    throw error;
  }
  const app = getApps().find((candidate) => candidate.name === "refound-auth") ||
    initializeApp({ projectId }, "refound-auth");
  return getAuth(app);
}

function createOptionalFirebaseUser(verifyToken) {
  return async function optionalFirebaseUser(req, res, next) {
    if (req.firebaseUser) return next();
    const authorization = req.get("authorization");
    if (!authorization) {
      req.firebaseUser = null;
      return next();
    }

    const match = /^Bearer ([^\s]+)$/.exec(authorization);
    if (!match) return res.status(401).json({ error: "A valid Firebase sign-in is required." });

    try {
      req.firebaseUser = await verifyToken(match[1]);
      return next();
    } catch (error) {
      if (["auth/argument-error", "auth/invalid-id-token", "auth/id-token-expired", "auth/id-token-revoked", "auth/user-disabled"].includes(error.code)) {
        return res.status(401).json({ error: "Your sign-in is invalid or expired. Sign in again." });
      }
      return next(error);
    }
  };
}

const optionalFirebaseUser = createOptionalFirebaseUser((token) => projectAuth().verifyIdToken(token));

function createSuspensionGuard(loadSuspension = findUserSuspension) {
  return async function requireNotSuspendedIfPresent(req, res, next) {
    if (!req.firebaseUser) return next();
    try {
      const suspension = await loadSuspension(req.firebaseUser.uid);
      if (suspension) {
        return res.status(403).json({
          error: suspension.reason
            ? `This account is suspended: ${suspension.reason}`
            : "This account is suspended. Contact ReFound support.",
        });
      }
      return next();
    } catch (error) {
      return next(error);
    }
  };
}

const requireNotSuspendedIfPresent = createSuspensionGuard();

function createRequiredFirebaseUser(verifyToken, loadSuspension = findUserSuspension) {
  const optionalUser = createOptionalFirebaseUser(verifyToken);
  const requireActiveAccount = createSuspensionGuard(loadSuspension);
  return function requiredFirebaseUser(req, res, next) {
    return optionalUser(req, res, (error) => {
      if (error) return next(error);
      if (!req.firebaseUser) return res.status(401).json({ error: "Sign in is required to post a report." });
      return requireVerifiedEmailIfPresent(req, res, () => requireActiveAccount(req, res, next));
    });
  };
}

function requireVerifiedEmailIfPresent(req, res, next) {
  if (req.firebaseUser && req.firebaseUser.email_verified !== true) {
    return res.status(403).json({ error: "Verify your email address before posting or managing reports." });
  }
  return next();
}

const requireFirebaseUser = createRequiredFirebaseUser((token) => projectAuth().verifyIdToken(token));

module.exports = {
  createOptionalFirebaseUser,
  createRequiredFirebaseUser,
  createSuspensionGuard,
  optionalFirebaseUser,
  requireNotSuspendedIfPresent,
  requireFirebaseUser,
  requireVerifiedEmailIfPresent,
};
