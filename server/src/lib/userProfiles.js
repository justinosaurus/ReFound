const pool = require("../config/db");
const { getFirebaseAuth } = require("./firebaseAuth");

async function loadAccountProfiles(uids) {
  const uniqueUids = [...new Set(uids.filter((uid) => typeof uid === "string" && uid))];
  if (!uniqueUids.length) return new Map();

  const placeholders = uniqueUids.map(() => "?").join(", ");
  const [profiles] = await pool.execute(
    `SELECT firebase_uid, first_name, last_name
     FROM user_profiles WHERE firebase_uid IN (${placeholders})`,
    uniqueUids,
  );
  const profilesByUid = new Map(profiles.map((profile) => [profile.firebase_uid, profile]));
  const firebaseUsers = [];
  const auth = getFirebaseAuth();
  for (let index = 0; index < uniqueUids.length; index += 100) {
    const identifiers = uniqueUids.slice(index, index + 100).map((uid) => ({ uid }));
    const result = await auth.getUsers(identifiers);
    firebaseUsers.push(...result.users);
  }

  const usersByUid = new Map();
  for (const user of firebaseUsers) {
    const storedProfile = profilesByUid.get(user.uid);
    const displayNameParts = (user.displayName || "").trim().split(/\s+/);
    usersByUid.set(user.uid, {
      uid: user.uid,
      firstName: storedProfile?.first_name || displayNameParts[0] || "",
      lastName: storedProfile?.last_name || displayNameParts.slice(1).join(" "),
      email: user.email || "",
      emailVerified: user.emailVerified,
    });
  }
  return usersByUid;
}

module.exports = { loadAccountProfiles };
