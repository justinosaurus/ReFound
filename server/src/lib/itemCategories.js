const itemCategories = [
  "Wallets",
  "Bags",
  "Clothing",
  "Electronics",
  "Keys",
  "ID & Cards",
  "Books & Stationery",
  "Personal Items",
  "Other",
];

function isItemCategory(value) {
  return itemCategories.includes(value);
}

module.exports = { itemCategories, isItemCategory };
