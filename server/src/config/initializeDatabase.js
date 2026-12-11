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

  const [chatMessageColumns] = await pool.execute(
    "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'chat_messages'",
  );
  if (!chatMessageColumns.some((column) => column.COLUMN_NAME === "photo_url")) {
    await pool.query("ALTER TABLE chat_messages ADD COLUMN photo_url VARCHAR(255) NULL AFTER message");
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
  const [existingUsers] = await pool.execute("SELECT id FROM staff_users WHERE username = ?", [username]);
  if (existingUsers.length) return;

  const salt = crypto.randomBytes(16).toString("hex");
  const derivedKey = await scrypt(password, salt, 64);
  const passwordHash = `scrypt$${salt}$${derivedKey.toString("hex")}`;
  await pool.execute("INSERT INTO staff_users (username, password_hash) VALUES (?, ?)", [username, passwordHash]);
}

module.exports = initializeDatabase;
