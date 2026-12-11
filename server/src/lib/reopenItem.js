async function reopenItem(connection, id) {
  const [updated] = await connection.execute(
    "UPDATE items SET status = 'open' WHERE id = ? AND status = 'resolved' AND moderation_status = 'published'",
    [id],
  );
  return Boolean(updated.affectedRows);
}

module.exports = reopenItem;
