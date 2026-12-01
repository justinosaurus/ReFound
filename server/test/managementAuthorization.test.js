const crypto = require("node:crypto");
const test = require("node:test");
const assert = require("node:assert/strict");
const { canManageItem } = require("../src/lib/managementAuthorization");

test("only the Firebase account that owns a new report can manage it", () => {
  const item = { owner_uid: "owner-1", management_token_hash: "legacy-hash" };
  const token = "A".repeat(43);

  assert.equal(canManageItem(item, { uid: "owner-1" }, null), true);
  assert.equal(canManageItem(item, { uid: "other-user" }, token), false);
  assert.equal(canManageItem(item, null, token), false);
});

test("legacy reports remain manageable with their management token", () => {
  const token = "A".repeat(43);
  const item = {
    owner_uid: null,
    management_token_hash: crypto.createHash("sha256").update(token).digest("hex"),
  };

  assert.equal(canManageItem(item, null, token), true);
  assert.equal(canManageItem(item, null, "B".repeat(43)), false);
});
