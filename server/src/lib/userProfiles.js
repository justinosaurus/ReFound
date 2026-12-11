const pool = require("../config/db");

async function loadAccountProfiles(uids) {
  const uniqueUids = [...new Set(uids.filter((uid) => typeof uid === "string" && uid))];
  if (!uniqueUids.length) return new Map();

  const placeholders = uniqueUids.map(() => "?").join(", ");
  const [accounts] = await pool.execute(
    `SELECT a.uid, a.email, p.first_name, p.last_name
     FROM user_accounts a
     LEFT JOIN user_profiles p ON p.account_uid = a.uid
     WHERE a.uid IN (${placeholders})`,
    uniqueUids,
  );
  return new Map(accounts.map((account) => [account.uid, {
    uid: account.uid,
    firstName: account.first_name || "",
    lastName: account.last_name || "",
    email: account.email,
  }]));
}

module.exports = { loadAccountProfiles };
