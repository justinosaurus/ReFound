const test = require("node:test");
const assert = require("node:assert/strict");
const reopenItem = require("../src/lib/reopenItem");

test("reopens a resolved published item", async () => {
  const statements = [];
  const connection = {
    async execute(sql, params) {
      statements.push({ sql, params });
      return [{ affectedRows: 1 }];
    },
  };

  assert.equal(await reopenItem(connection, 42), true);
  assert.equal(statements.length, 1);
  assert.match(statements[0].sql, /SET status = 'open'/);
  assert.match(statements[0].sql, /status = 'resolved'/);
  assert.match(statements[0].sql, /moderation_status = 'published'/);
  assert.deepEqual(statements[0].params, [42]);
});

test("does not reopen an item that is not resolved and published", async () => {
  const connection = {
    async execute() {
      return [{ affectedRows: 0 }];
    },
  };

  assert.equal(await reopenItem(connection, 42), false);
});
