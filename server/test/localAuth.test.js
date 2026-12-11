const test = require("node:test");
const assert = require("node:assert/strict");
const {
  createAccountSession,
  createOptionalAccountUser,
  requireAccountUser,
  revokeAccountSession,
} = require("../src/lib/localAuth");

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

test("optional account auth continues as a guest when there is no bearer token", () => {
  const middleware = createOptionalAccountUser();
  const req = { get: () => undefined };
  const res = response();
  let continued = false;

  middleware(req, res, () => { continued = true; });

  assert.equal(continued, true);
  assert.equal(req.accountUser, null);
});

test("optional account auth attaches a user for a valid local session", () => {
  const user = { uid: "account-1", email: "person@example.com" };
  const { token } = createAccountSession(user);
  const middleware = createOptionalAccountUser();
  const req = { get: () => `Bearer ${token}` };
  const res = response();
  let continued = false;

  middleware(req, res, () => { continued = true; });

  assert.equal(continued, true);
  assert.deepEqual(req.accountUser, user);
  revokeAccountSession(req.accountSessionTokenHash);
});

test("required account auth rejects unauthenticated requests", () => {
  const req = { get: () => undefined };
  const res = response();
  let continued = false;

  requireAccountUser(req, res, () => { continued = true; });

  assert.equal(continued, false);
  assert.equal(res.statusCode, 401);
  assert.match(res.body.error, /sign in is required/i);
});

test("revoked local sessions are rejected rather than treated as guests", () => {
  const { token } = createAccountSession({ uid: "account-2", email: "person@example.com" });
  const req = { get: () => `Bearer ${token}` };
  const res = response();
  let continued = false;
  const middleware = createOptionalAccountUser();

  const revokeHash = require("node:crypto").createHash("sha256").update(token).digest("hex");
  revokeAccountSession(revokeHash);
  middleware(req, res, () => { continued = true; });

  assert.equal(continued, false);
  assert.equal(res.statusCode, 401);
  assert.match(res.body.error, /expired/i);
});
