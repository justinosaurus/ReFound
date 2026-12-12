// In-memory hub for live chat updates (Server-Sent Events).
// Works for a single server process. For several instances, replace with Redis pub/sub.
const clientsByKey = new Map();
const maxStreamsPerKey = 10;

function subscribe(keys, res) {
  const uniqueKeys = [...new Set(keys)];
  for (const key of uniqueKeys) {
    let clients = clientsByKey.get(key);
    if (!clients) {
      clients = new Set();
      clientsByKey.set(key, clients);
    }
    if (clients.size >= maxStreamsPerKey) {
      const oldest = clients.values().next().value;
      clients.delete(oldest);
      oldest.end();
    }
    clients.add(res);
  }
  return function unsubscribe() {
    for (const key of uniqueKeys) {
      const clients = clientsByKey.get(key);
      if (!clients) continue;
      clients.delete(res);
      if (!clients.size) clientsByKey.delete(key);
    }
  };
}

function publish(keys, event) {
  const payload = `data: ${JSON.stringify(event)}\n\n`;
  const delivered = new Set();
  for (const key of new Set(keys.filter(Boolean))) {
    for (const res of clientsByKey.get(key) || []) {
      if (delivered.has(res)) continue;
      delivered.add(res);
      res.write(payload);
    }
  }
}

async function chatKeysForItem(pool, itemId) {
  const [rows] = await pool.execute(
    "SELECT owner_key, interested_key FROM chat_conversations WHERE item_id = ?",
    [itemId],
  );
  return rows.flatMap((row) => [row.owner_key, row.interested_key]);
}

module.exports = { subscribe, publish, chatKeysForItem };
