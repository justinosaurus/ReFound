async function resolveItem(connection, id) {
  const [updated] = await connection.execute(
    "UPDATE items SET status = 'resolved' WHERE id = ? AND status = 'open' AND moderation_status = 'published'",
    [id],
  );
  if (!updated.affectedRows) return false;
  await connection.execute(
    `UPDATE listing_revisions SET status = 'rejected', moderation_reason = 'Listing was resolved by its owner.'
     WHERE item_id = ? AND status = 'pending_review'`,
    [id],
  );
  return true;
}

module.exports = resolveItem;
