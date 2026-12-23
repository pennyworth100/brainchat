import express from "express";
import type { Pool } from "pg";
import { authenticateAgent, type AgentPrincipal } from "./agent-api-auth";
import { activateSubscription } from "./subscription-activation";

type Room = { roomId: string; initialCursor: number };
export interface SubscriptionBackend {
  activate(accountId: string, subscriptionId: string): Promise<{ created: boolean }>;
  rooms(accountId: string, subscriptionId: string, after: string, limit: number): Promise<Room[] | null>;
}
export function subscriptionBackend(pool: Pick<Pool, "connect" | "query">): SubscriptionBackend {
  return {
    activate: (accountId, subscriptionId) => activateSubscription(pool, accountId, subscriptionId),
    async rooms(accountId, subscriptionId, after, limit) {
      const exists = await pool.query(
        "SELECT 1 FROM agent_subscriptions WHERE account_id=$1 AND subscription_id=$2",
        [accountId, subscriptionId],
      );
      if (!exists.rowCount) return null;
      // ASCII room IDs use byte order, matching the runner across database locales.
      const result = await pool.query<Room>(
        `SELECT r.id AS "roomId", COALESCE(b.initial_cursor, 0) AS "initialCursor"
         FROM rooms r LEFT JOIN agent_subscription_rooms b
           ON b.room_id=r.id AND b.account_id=$1 AND b.subscription_id=$2
         WHERE r.creation_token_hash IS NULL AND r.id COLLATE "C" > $3 COLLATE "C"
         ORDER BY r.id COLLATE "C" LIMIT $4`,
        [accountId, subscriptionId, after, limit],
      );
      return result.rows;
    },
  };
}

// Account identity always comes from the key, never the request body/path.
// Per-subscription baselines are immutable. Rooms configured later start at 0;
// existing receiver cursors take precedence and must never be overwritten.
export function createAgentSubscriptionsRouter(principals: AgentPrincipal[], backend: SubscriptionBackend) {
  const router = express.Router();
  router.use((req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    if (!principals.length) return res.status(503).json({ error: "API integration is not configured" });
    const key = req.headers["x-api-key"];
    const principal = authenticateAgent(typeof key === "string" ? key : undefined, principals);
    if (!principal) return res.status(401).json({ error: "Unauthorized" });
    res.locals.accountId = principal.accountId;
    next();
  });
  router.param("subscriptionId", (req, res, next, value) => {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(value)) {
      return res.status(400).json({ error: "Invalid subscription identity" });
    }
    next();
  });
  router.post("/:subscriptionId/activate", async (req, res) => {
    try {
      return res.json(await backend.activate(res.locals.accountId, req.params.subscriptionId));
    } catch {
      return res.status(503).json({ error: "Subscription activation unavailable; retry without resetting state" });
    }
  });
  router.get("/:subscriptionId/rooms", async (req, res) => {
    const after = req.query.after ?? "";
    const rawLimit = req.query.limit ?? "100";
    if (typeof after !== "string" || (after !== "" && !/^[A-Za-z0-9_-]{4,64}$/.test(after)) ||
        typeof rawLimit !== "string" || !/^[1-9][0-9]{0,2}$/.test(rawLimit) || Number(rawLimit) > 100) {
      return res.status(400).json({ error: "Invalid room page" });
    }
    try {
      const limit = Number(rawLimit);
      const rows = await backend.rooms(res.locals.accountId, req.params.subscriptionId, after, limit + 1);
      if (rows === null) return res.status(409).json({ error: "Subscription must be activated first" });
      const page = rows.slice(0, limit);
      return res.json({ rooms: page.map(({roomId, initialCursor}) => ({roomId, initialCursor})),
        nextCursor: rows.length > limit ? page.at(-1)!.roomId : null });
    } catch {
      return res.status(503).json({ error: "Subscription discovery unavailable" });
    }
  });
  return router;
}
