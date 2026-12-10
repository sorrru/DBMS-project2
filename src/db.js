import pg from "pg";

export function createPool(connectionString = process.env.DATABASE_URL) {
  if (!connectionString) throw new Error("请设置 DATABASE_URL");
  return new pg.Pool({ connectionString });
}

export function lockWorkRecord(db, userId, workId) {
  return db.query("SELECT pg_advisory_xact_lock($1::int, $2::int)", [
    userId,
    workId,
  ]);
}

export async function transaction(pool, action) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await action(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
