const crypto = require("node:crypto");

function canManageItem(item, accountUser, managementToken) {
  if (item.owner_uid !== null) {
    return Boolean(accountUser && accountUser.uid === item.owner_uid);
  }
  if (typeof managementToken !== "string" || managementToken.length !== 43) return false;
  if (typeof item.management_token_hash !== "string" || !item.management_token_hash) return false;
  const tokenHash = crypto.createHash("sha256").update(managementToken).digest("hex");
  const tokenBuffer = Buffer.from(tokenHash, "utf8");
  const expectedBuffer = Buffer.from(item.management_token_hash, "utf8");
  if (tokenBuffer.length !== expectedBuffer.length) return false;
  return crypto.timingSafeEqual(tokenBuffer, expectedBuffer);
}

module.exports = { canManageItem };
