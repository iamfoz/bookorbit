ALTER TABLE "ai_usage" ADD COLUMN "cache_write_tokens" integer;--> statement-breakpoint
ALTER TABLE "ai_usage" ADD COLUMN "step" varchar(40);