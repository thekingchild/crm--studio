CREATE TABLE "media_files" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"owner_id" uuid NOT NULL,
	"team_id" uuid,
	"public_token" uuid,
	"name" text NOT NULL,
	"mime_type" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"storage_key" text NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "media_files_public_token_unique" UNIQUE("public_token"),
	CONSTRAINT "media_files_storage_key_unique" UNIQUE("storage_key")
);
--> statement-breakpoint
CREATE TABLE "media_limits" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"limit_bytes" bigint
);
--> statement-breakpoint
ALTER TABLE "media_files" ADD CONSTRAINT "media_files_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_files" ADD CONSTRAINT "media_files_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_files" ADD CONSTRAINT "media_files_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_limits" ADD CONSTRAINT "media_limits_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "media_workspace_date_idx" ON "media_files" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "media_owner_idx" ON "media_files" USING btree ("workspace_id","owner_id");--> statement-breakpoint
CREATE INDEX "media_team_idx" ON "media_files" USING btree ("workspace_id","team_id");
--> statement-breakpoint
UPDATE roles SET permissions = permissions || ARRAY(
 SELECT p FROM unnest(ARRAY['media:read','media:write','media:publish']) AS p WHERE NOT (p = ANY(permissions))
) WHERE is_system AND key IN ('owner','admin','member');
