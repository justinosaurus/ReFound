const fs = require("node:fs/promises");
const path = require("node:path");
const pool = require("./db");

async function initializeDatabase() {
  const schemaPath = path.join(__dirname, "..", "db", "schema.sql");
  const schema = await fs.readFile(schemaPath, "utf8");
  const statements = schema
    .split(";")
    .map((statement) => statement.trim())
    .filter(Boolean);

  for (const statement of statements) {
    await pool.query(statement);
  }

  const [userProfileColumns] = await pool.execute(
    "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user_profiles'",
  );
  if (userProfileColumns.some((column) => column.COLUMN_NAME === "sex")) {
    await pool.query("ALTER TABLE user_profiles DROP COLUMN sex");
  }
  if (userProfileColumns.some((column) => column.COLUMN_NAME === "firebase_uid") &&
      !userProfileColumns.some((column) => column.COLUMN_NAME === "account_uid")) {
    await pool.query(
      "ALTER TABLE user_profiles CHANGE COLUMN firebase_uid account_uid VARCHAR(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL",
    );
  }

  await pool.query("DROP TABLE IF EXISTS user_suspensions");

  const [accountColumns] = await pool.execute(
    "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user_accounts'",
  );
  const accountColumnNames = new Set(accountColumns.map((column) => column.COLUMN_NAME));
  if (!accountColumnNames.has("username")) {
    await pool.query("ALTER TABLE user_accounts ADD COLUMN username VARCHAR(30) NULL AFTER uid");
  }
  if (!accountColumnNames.has("role")) {
    await pool.query("ALTER TABLE user_accounts ADD COLUMN role ENUM('user', 'staff') NOT NULL DEFAULT 'user' AFTER password_hash");
  }
  if (accountColumnNames.has("email")) {
    const [emailColumn] = await pool.execute(
      "SELECT IS_NULLABLE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user_accounts' AND COLUMN_NAME = 'email'",
    );
    if (emailColumn[0]?.IS_NULLABLE === "NO") {
      await pool.query("ALTER TABLE user_accounts MODIFY email VARCHAR(254) NULL");
    }
  }

  const [staffTable] = await pool.execute(
    "SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'staff_users'",
  );
  if (staffTable.length) {
    await pool.query(
      `INSERT INTO user_accounts (uid, username, email, password_hash, role)
       SELECT UUID(), username, NULL, password_hash, 'staff' FROM staff_users s
       WHERE NOT EXISTS (
         SELECT 1 FROM user_accounts u WHERE u.username = s.username
       )`,
    );
    await pool.query(
      `UPDATE user_accounts u JOIN staff_users s ON u.username = s.username SET u.role = 'staff'`,
    );
    await pool.query("DROP TABLE staff_users");
  }

  const [accountsWithoutUsernames] = await pool.execute(
    "SELECT uid FROM user_accounts WHERE username IS NULL OR username = ''",
  );
  for (const account of accountsWithoutUsernames) {
    await pool.query(
      "UPDATE user_accounts SET username = ? WHERE uid = ?",
      [`user-${account.uid.slice(-12).toLowerCase()}`, account.uid],
    );
  }
  await pool.query("ALTER TABLE user_accounts MODIFY username VARCHAR(30) NOT NULL");
  const [usernameIndex] = await pool.execute(
    "SELECT 1 FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user_accounts' AND INDEX_NAME = 'uq_user_accounts_username'",
  );
  if (!usernameIndex.length) {
    await pool.query("ALTER TABLE user_accounts ADD UNIQUE KEY uq_user_accounts_username (username)");
  }

  const [moderationActionColumns] = await pool.execute(
    "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'moderation_actions'",
  );
  if (moderationActionColumns.some((column) => column.COLUMN_NAME === "actor_staff_id")) {
    await pool.query("ALTER TABLE moderation_actions DROP COLUMN actor_staff_id");
  }
  if (!moderationActionColumns.some((column) => column.COLUMN_NAME === "actor_user_uid")) {
    await pool.query(
      "ALTER TABLE moderation_actions ADD COLUMN actor_user_uid VARCHAR(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL AFTER id",
    );
  }

  const [chatMessageColumns] = await pool.execute(
    "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'chat_messages'",
  );
  if (!chatMessageColumns.some((column) => column.COLUMN_NAME === "photo_url")) {
    await pool.query("ALTER TABLE chat_messages ADD COLUMN photo_url VARCHAR(255) NULL AFTER message");
  }

  const [chatParticipantColumns] = await pool.execute(
    "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'chat_participants'",
  );
  if (!chatParticipantColumns.some((column) => column.COLUMN_NAME === "last_read_at")) {
    await pool.query("ALTER TABLE chat_participants ADD COLUMN last_read_at TIMESTAMP NULL AFTER display_name");
  }

  const [itemColumns] = await pool.execute(
    "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'items'",
  );
  const itemColumnNames = new Set(itemColumns.map((column) => column.COLUMN_NAME));
  if (!itemColumnNames.has("photo_url")) {
    await pool.query("ALTER TABLE items ADD COLUMN photo_url VARCHAR(255) NULL");
  }
  if (!itemColumnNames.has("owner_uid")) {
    await pool.query("ALTER TABLE items ADD COLUMN owner_uid VARCHAR(128) NULL, ADD KEY idx_items_owner_uid (owner_uid)");
  }
  if (!itemColumnNames.has("public_name")) {
    await pool.query("ALTER TABLE items ADD COLUMN public_name VARCHAR(100) NOT NULL DEFAULT ''");
  }
  if (!itemColumnNames.has("public_contact")) {
    await pool.query("ALTER TABLE items ADD COLUMN public_contact VARCHAR(254) NOT NULL DEFAULT ''");
  }
  if (!itemColumnNames.has("moderation_status")) {
    await pool.query(
      "ALTER TABLE items ADD COLUMN moderation_status ENUM('pending_review','published','rejected','hidden','removed') NOT NULL DEFAULT 'published'",
    );
  } else {
    await pool.query("UPDATE items SET moderation_status = 'published' WHERE moderation_status IS NULL");
  }
  if (!itemColumnNames.has("moderation_reason")) {
    await pool.query("ALTER TABLE items ADD COLUMN moderation_reason TEXT NULL");
  }

  const [itemStatusColumns] = await pool.execute(
    "SELECT COLUMN_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'items' AND COLUMN_NAME = 'status'",
  );
  if (itemStatusColumns[0]?.COLUMN_TYPE !== "enum('open','resolved')") {
    await pool.query(
      `ALTER TABLE items MODIFY status ENUM(
        'open', 'resolved', 'lost_reported', 'with_finder', 'received_by_staff',
        'verified', 'awaiting_claim_review', 'approved_for_pickup'
      ) NOT NULL DEFAULT 'open'`,
    );
    await pool.query(
      "UPDATE items SET status = CASE WHEN status = 'resolved' THEN 'resolved' ELSE 'open' END",
    );
    await pool.query("ALTER TABLE items MODIFY status ENUM('open', 'resolved') NOT NULL DEFAULT 'open'");
  }

  const [actionColumns] = await pool.execute(
    "SELECT COLUMN_TYPE, COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'moderation_actions' AND COLUMN_NAME = 'target_id'",
  );
  if (actionColumns[0]?.COLUMN_TYPE !== "varchar(128)" || actionColumns[0]?.COLLATION_NAME !== "utf8mb4_bin") {
    await pool.query(
      "ALTER TABLE moderation_actions MODIFY target_id VARCHAR(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL",
    );
  }
  await pool.query(
    `UPDATE chat_conversations c
     JOIN items i ON i.id = c.item_id
     SET c.owner_key = CONCAT('account:', SHA2(i.owner_uid, 256))
     WHERE i.owner_uid IS NOT NULL
       AND c.owner_key LIKE 'management:%'
       AND c.owner_key <> CONCAT('account:', SHA2(i.owner_uid, 256))`,
  );

  await createInitialStaffUser();
}

async function createInitialStaffUser() {
  const username = process.env.STAFF_USERNAME?.trim().toLowerCase();
  const password = process.env.STAFF_PASSWORD;
  if (!username && !password) {
    console.warn("Staff login is not configured. Set STAFF_USERNAME and STAFF_PASSWORD to create the initial staff account.");
    return;
  }
  if (!username || !password || password.length < 12) {
    throw new Error("Set both STAFF_USERNAME and STAFF_PASSWORD; the staff password must be at least 12 characters.");
  }

  const crypto = require("node:crypto");
  const { promisify } = require("node:util");
  const scrypt = promisify(crypto.scrypt);
  const [existingUsers] = await pool.execute(
    "SELECT uid FROM user_accounts WHERE username = ?",
    [username],
  );
  if (existingUsers.length) {
    await pool.execute("UPDATE user_accounts SET role = 'staff' WHERE username = ?", [username]);
    return;
  }

  const salt = crypto.randomBytes(16).toString("hex");
  const derivedKey = await scrypt(password, salt, 64);
  const passwordHash = `scrypt$${salt}$${derivedKey.toString("hex")}`;
  await pool.execute(
    "INSERT INTO user_accounts (uid, username, email, password_hash, role) VALUES (?, ?, NULL, ?, 'staff')",
    [crypto.randomUUID(), username, passwordHash],
  );
}

module.exports = initializeDatabase;
