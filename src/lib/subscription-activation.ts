export interface ActivationConnection {
  query(sql: string, values?: string[]): Promise<{ rowCount: number | null }>;
  release(): void;
}
export interface ActivationPool { connect(): Promise<ActivationConnection> }


// Not HTTP-wired yet. accountId must come from an authenticated principal, never
// a client-supplied identity. No saved runner cursor is changed by activation.
export async function activateSubscription(
  pool: ActivationPool, accountId: string, subscriptionId: string,
): Promise<{ created: boolean }> {
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(accountId) ||
      !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(subscriptionId)) {
    throw new Error("Invalid subscription identity");
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    await client.query("SET LOCAL lock_timeout = '3s'");
    await client.query("SET LOCAL statement_timeout = '10s'");
    // Unique key serializes concurrent retries. A rollback leaves neither the
    // subscription nor partial baselines; a lost COMMIT response can be retried.
    const inserted = await client.query(
      `INSERT INTO agent_subscriptions (account_id, subscription_id)
       VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING account_id`,
      [accountId, subscriptionId],
    );
    if (inserted.rowCount === 0) {
      await client.query("COMMIT");
      return { created: false };
    }
    // SHARE conflicts with row writes: wait for existing inserts/room setup,
    // then block new writers until the snapshot is committed. READ COMMITTED
    // gives the SELECT below a fresh snapshot AFTER lock acquisition.
    // This is deliberately bounded, one-time activation, not each polling round.
    await client.query("LOCK TABLE rooms, messages IN SHARE MODE");
    await client.query(
      `INSERT INTO agent_subscription_rooms (account_id, subscription_id, room_id, initial_cursor)
       SELECT $1, $2, r.id, COALESCE(MAX(m.id), 0)
       FROM rooms r LEFT JOIN messages m ON m.room_id = r.id
       WHERE r.creation_token_hash IS NULL GROUP BY r.id`,
      [accountId, subscriptionId],
    );
    await client.query("COMMIT");
    return { created: true };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
