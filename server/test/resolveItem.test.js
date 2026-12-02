const test = require("node:test");
const assert = require("node:assert/strict");
const resolveItem = require("../src/lib/resolveItem");

test("resolving an open published item rejects its pending edits", async () => {
  const statements = [];
  const connection = {
    async execute(sql, params) {
      statements.push({ sql, params });
      return [{ affectedRows: 1 }];
    },
  };

  assert.equal(await resolveItem(connection, 42), true);
  assert.equal(statements.length, 2);
  assert.deepEqual(statements[0].params, [42]);
  assert.match(statements[1].sql, /listing_revisions SET status = 'rejected'/);
  assert.deepEqual(statements[1].params, [42]);
});

test("an item that cannot be resolved leaves pending edits unchanged", async () => {
  const statements = [];
  const connection = {
    async execute(sql, params) {
      statements.push({ sql, params });
      return [{ affectedRows: 0 }];
    },
  };

  assert.equal(await resolveItem(connection, 42), false);
  assert.equal(statements.length, 1);
});
