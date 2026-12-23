import express from "express";
import { authenticateAgent, type AgentPrincipal } from "./agent-api-auth";

export type RoomPageReader = (after: string, limit: number) => Promise<{ id: string }[]>;

// Inventory only: not an activation boundary or permission to replay history.
// Scan from the beginning on each discovery round; concurrent inserts may sort
// behind a page cursor. The future durable subscription boundary handles replay.
export function createRoomDiscoveryRouter(principals: AgentPrincipal[], readPage: RoomPageReader) {
  const router = express.Router();
  router.get("/", async (req, res) => {
    if (principals.length === 0) return res.status(503).json({ error: "API integration is not configured" });
    const key = req.headers["x-api-key"];
    if (!authenticateAgent(typeof key === "string" ? key : undefined, principals)) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    const after = req.query.after ?? "";
    const rawLimit = req.query.limit ?? "100";
    if (typeof after !== "string" || (after !== "" && !/^[A-Za-z0-9_-]{4,64}$/.test(after)) ||
        typeof rawLimit !== "string" || !/^[1-9][0-9]{0,2}$/.test(rawLimit) || Number(rawLimit) > 100) {
      return res.status(400).json({ error: "Invalid room page" });
    }
    res.setHeader("Cache-Control", "no-store");
    try {
      const limit = Number(rawLimit);
      const rows = await readPage(after, limit + 1);
      const page = rows.slice(0, limit);
      return res.json({ rooms: page.map(({ id }) => ({ roomId: id })),
        nextCursor: rows.length > limit ? page.at(-1)!.id : null });
    } catch {
      return res.status(500).json({ error: "Room discovery unavailable" });
    }
  });
  return router;
}
