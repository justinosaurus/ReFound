const test = require("node:test");
const assert = require("node:assert/strict");
const { itemCategories, isItemCategory } = require("../src/lib/itemCategories");

test("item categories expose the complete ReFound category list", () => {
  assert.deepEqual(itemCategories, [
    "Wallets",
    "Bags",
    "Clothing",
    "Electronics",
    "Keys",
    "ID & Cards",
    "Books & Stationery",
    "Personal Items",
    "Other",
  ]);
});

test("item category validation rejects unknown categories", () => {
  assert.equal(isItemCategory("Wallets"), true);
  assert.equal(isItemCategory("Accessories"), false);
  assert.equal(isItemCategory(""), false);
});
