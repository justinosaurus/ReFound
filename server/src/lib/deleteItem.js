async function deleteItem(connection, id) {
  const [deleted] = await connection.execute("DELETE FROM items WHERE id = ?", [id]);
  return Boolean(deleted.affectedRows);
}

module.exports = deleteItem;
