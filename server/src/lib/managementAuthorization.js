const crypto = require("node:crypto");

function canManageItem(item, firebaseUser, managementToken) {
  if (item.owner_uid !== null) {
    return Boolean(firebaseUser && firebaseUser.uid === item.owner_uid);
  }
  if (typeof managementToken !== "string" || managementToken.length !== 43) return false;
  const tokenHash = crypto.createHash("sha256").update(managementToken).digest("hex");
  return tokenHash === item.management_token_hash;
}

module.exports = { canManageItem };
