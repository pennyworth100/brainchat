import type { Pool } from "pg";

export class IdempotencyConflictError extends Error {}
export interface OrderedMessageInput {
  roomId: string; username: string; type: string; content: string;
  clientMessageId?: string;
}
export interface OrderedMessageRow {
  id: number; roomId: string; username: string; type: string; content: string;
  clientMessageId: string | null; ts: Date;
}
const columns = 'id, room_id AS "roomId", username, type, content, client_message_id AS "clientMessageId", ts AT TIME ZONE \'UTC\' AS ts';

// All application INSERT paths must use this protocol. Lock BEFORE INSERT,
// not in a row trigger (serial defaults are already evaluated by then).
// Current serial CACHE 1 and no external ID reservation/reset are required.
// Deployment must drain old writers before claiming ordered polling.
// Different rooms lock different rows; readers need no global table barrier.
export async function writeOrderedMessage(pool: Pick<Pool, "connect">, input: OrderedMessageInput) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    await client.query("SET LOCAL lock_timeout = '1s'");
    await client.query("SET LOCAL statement_timeout = '3s'");
    const room = await client.query(
      "SELECT id FROM rooms WHERE id = $1 FOR NO KEY UPDATE", [input.roomId],
    );
    if (!room.rowCount) throw new Error("Room does not exist");
    const result = await client.query<OrderedMessageRow>(
      `INSERT INTO messages(room_id, username, type, content, client_message_id, ts)
       VALUES ($1, $2, $3, $4, $5, CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
       ON CONFLICT (room_id, username, client_message_id) DO NOTHING
       RETURNING ${columns}`,
      [input.roomId, input.username, input.type, input.content, input.clientMessageId ?? null],
    );
    let row = result.rows[0];
    const deduplicated = !row;
    if (!row) {
      const existing = await client.query<OrderedMessageRow>(
        `SELECT ${columns} FROM messages
         WHERE room_id=$1 AND username=$2 AND client_message_id=$3`,
        [input.roomId, input.username, input.clientMessageId],
      );
      row = existing.rows[0];
      if (!row) throw new Error("Idempotent message conflict could not be resolved");
      if (row.type !== input.type || row.content !== input.content) {
        throw new IdempotencyConflictError("clientMessageId was already used for another payload");
      }
    }
    await client.query("COMMIT");
    return { row, deduplicated };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
