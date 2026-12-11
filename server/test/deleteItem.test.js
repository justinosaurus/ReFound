const test = require("node:test");
const assert = require("node:assert/strict");
const deleteItem = require("../src/lib/deleteItem");

test("permanently deletes an item", async () => {
  const statements = [];
  const connection = {
    async execute(sql, params) {
      statements.push({ sql, params });
      return [{ affectedRows: 1 }];
    },
  };

  assert.equal(await deleteItem(connection, 42), true);
  assert.equal(statements.length, 1);
  assert.match(statements[0].sql, /^DELETE FROM items WHERE id = \?$/);
  assert.deepEqual(statements[0].params, [42]);
});

test("reports when an item has already been deleted", async () => {
  const connection = {
    async execute() {
      return [{ affectedRows: 0 }];
    },
  };

  assert.equal(await deleteItem(connection, 42), false);
});
