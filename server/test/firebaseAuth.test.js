const test = require("node:test");
const assert = require("node:assert/strict");
const {
  createOptionalFirebaseUser,
  createRequiredFirebaseUser,
  createSuspensionGuard,
  requireNotSuspendedIfPresent,
  requireVerifiedEmailIfPresent,
} = require("../src/lib/firebaseAuth");

function response() {
  return {
    statusCode: 200,
    body: null,
    status(statusCode) {
      this.statusCode = statusCode;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

test("optional Firebase auth continues as a guest when no bearer token is supplied", async () => {
  let verified = false;
  const middleware = createOptionalFirebaseUser(async () => { verified = true; });
  const req = { get: () => undefined };
  const res = response();
  let continued = false;

  await middleware(req, res, () => { continued = true; });

  assert.equal(continued, true);
  assert.equal(req.firebaseUser, null);
  assert.equal(verified, false);
});

test("optional Firebase auth attaches a verified user", async () => {
  const user = { uid: "firebase-user-1", email: "person@example.com" };
  const middleware = createOptionalFirebaseUser(async (token) => {
    assert.equal(token, "valid-token");
    return user;
  });
  const req = { get: () => "Bearer valid-token" };
  const res = response();
  let continued = false;

  await middleware(req, res, () => { continued = true; });

  assert.equal(continued, true);
  assert.equal(req.firebaseUser, user);
});

test("invalid Firebase tokens are rejected instead of becoming guest requests", async () => {
  const middleware = createOptionalFirebaseUser(async () => {
    const error = new Error("Expired token");
    error.code = "auth/id-token-expired";
    throw error;
  });
  const req = { get: () => "Bearer expired-token" };
  const res = response();
  let continued = false;

  await middleware(req, res, () => { continued = true; });

  assert.equal(continued, false);
  assert.equal(res.statusCode, 401);
  assert.match(res.body.error, /sign in again/i);
});

test("required Firebase auth rejects accounts with unverified email addresses", async () => {
  const middleware = createRequiredFirebaseUser(async () => ({
    uid: "firebase-user-1",
    email: "person@example.com",
    email_verified: false,
  }));
  const req = { get: () => "Bearer valid-token" };
  const res = response();
  let continued = false;

  await middleware(req, res, () => { continued = true; });

  assert.equal(continued, false);
  assert.equal(res.statusCode, 403);
  assert.match(res.body.error, /verify your email/i);
});

test("required Firebase auth continues for verified accounts", async () => {
  const middleware = createRequiredFirebaseUser(async () => ({
    uid: "firebase-user-1",
    email: "person@example.com",
    email_verified: true,
  }), async () => null);
  const req = { get: () => "Bearer valid-token" };
  const res = response();
  let continued = false;

  await middleware(req, res, () => { continued = true; });

  assert.equal(continued, true);
  assert.equal(req.firebaseUser.email_verified, true);
});

test("required Firebase auth rejects suspended accounts and includes the moderation reason", async () => {
  const middleware = createRequiredFirebaseUser(async () => ({
    uid: "firebase-user-1",
    email: "person@example.com",
    email_verified: true,
  }), async () => ({ reason: "Repeated abusive posts." }));
  const req = { get: () => "Bearer valid-token" };
  const res = response();
  let continued = false;

  await middleware(req, res, () => { continued = true; });

  assert.equal(continued, false);
  assert.equal(res.statusCode, 403);
  assert.match(res.body.error, /suspended/i);
  assert.match(res.body.error, /abusive posts/i);
});

test("optional auth suspension guard allows guests and active accounts", async () => {
  const guard = createSuspensionGuard(async () => null);
  const res = response();
  const guestReq = { firebaseUser: null };
  let guestContinued = false;

  await requireNotSuspendedIfPresent(guestReq, res, () => { guestContinued = true; });

  assert.equal(guestContinued, true);

  const activeReq = { firebaseUser: { uid: "active-user" } };
  let activeContinued = false;
  await guard(activeReq, res, () => { activeContinued = true; });
  assert.equal(activeContinued, true);
});

test("management auth rejects signed-in users with unverified emails", () => {
  const req = { firebaseUser: { email_verified: false } };
  const res = response();
  let continued = false;

  requireVerifiedEmailIfPresent(req, res, () => { continued = true; });

  assert.equal(continued, false);
  assert.equal(res.statusCode, 403);
  assert.match(res.body.error, /verify your email/i);
});

test("management auth allows guests using their management token", () => {
  const req = { firebaseUser: null };
  const res = response();
  let continued = false;

  requireVerifiedEmailIfPresent(req, res, () => { continued = true; });

  assert.equal(continued, true);
});
