DROP INDEX IF EXISTS "users_single_main_admin_idx";--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "main_admin_demoted" boolean DEFAULT false NOT NULL;