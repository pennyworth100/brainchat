import {
  bigint,
  integer,
  pgTable,
  primaryKey,
  foreignKey,
  serial,
  text,
  timestamp,
  uniqueIndex,
  varchar,
} from "drizzle-orm/pg-core";

export const rooms = pgTable("rooms", {
  id: text("id").primaryKey(),
  passwordHash: text("password_hash"),
  creationTokenHash: text("creation_token_hash"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  lastActiveAt: timestamp("last_active_at").defaultNow().notNull(),
});

export const messages = pgTable(
  "messages",
  {
    id: serial("id").primaryKey(),
    roomId: text("room_id")
      .notNull()
      .references(() => rooms.id),
    username: text("username").notNull(),
    type: text("type").notNull().default("message"),
    content: text("content").notNull(),
    clientMessageId: varchar("client_message_id", { length: 128 }),
    ts: timestamp("ts").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("messages_agent_idempotency_idx").on(
      table.roomId,
      table.username,
      table.clientMessageId
    ),
  ]
);

export const rateLimits = pgTable("rate_limits", {
  key: varchar("key", { length: 255 }).primaryKey(),
  points: integer("points").default(0).notNull(),
  expire: bigint("expire", { mode: "number" }),
});

// Durable activation boundaries; existing runner cursors take precedence.
export const agentSubscriptions = pgTable("agent_subscriptions", {
  accountId: varchar("account_id", { length: 64 }).notNull(),
  subscriptionId: varchar("subscription_id", { length: 128 }).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, table => [primaryKey({ columns: [table.accountId, table.subscriptionId] })]);

export const agentSubscriptionRooms = pgTable("agent_subscription_rooms", {
  accountId: varchar("account_id", { length: 64 }).notNull(),
  subscriptionId: varchar("subscription_id", { length: 128 }).notNull(),
  roomId: text("room_id").notNull(),
  initialCursor: integer("initial_cursor").notNull(),
}, table => [
  primaryKey({ columns: [table.accountId, table.subscriptionId, table.roomId] }),
  foreignKey({ columns: [table.accountId, table.subscriptionId],
    foreignColumns: [agentSubscriptions.accountId, agentSubscriptions.subscriptionId] }),
]);
