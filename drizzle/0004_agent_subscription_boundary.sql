CREATE TABLE "agent_subscription_rooms" (
	"account_id" varchar(64) NOT NULL,
	"subscription_id" varchar(128) NOT NULL,
	"room_id" text NOT NULL,
	"initial_cursor" integer NOT NULL,
	CONSTRAINT "agent_subscription_rooms_account_id_subscription_id_room_id_pk" PRIMARY KEY("account_id","subscription_id","room_id")
);
--> statement-breakpoint
CREATE TABLE "agent_subscriptions" (
	"account_id" varchar(64) NOT NULL,
	"subscription_id" varchar(128) NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "agent_subscriptions_account_id_subscription_id_pk" PRIMARY KEY("account_id","subscription_id")
);
--> statement-breakpoint
ALTER TABLE "agent_subscription_rooms" ADD CONSTRAINT "agent_subscription_rooms_account_id_subscription_id_agent_subscriptions_account_id_subscription_id_fk" FOREIGN KEY ("account_id","subscription_id") REFERENCES "public"."agent_subscriptions"("account_id","subscription_id") ON DELETE no action ON UPDATE no action;