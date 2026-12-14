async function deleteItem(connection, id) {
  const [updated] = await connection.execute(
    "UPDATE items SET moderation_status = 'removed', status = 'resolved' WHERE id = ?",
    [id],
  );
  return Boolean(updated.affectedRows);
}

module.exports = deleteItem;
