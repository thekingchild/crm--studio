CREATE TABLE "security_audit_checkpoints" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"payload" text NOT NULL,
	"signature" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "security_audit_events" (
	"workspace_id" uuid NOT NULL,
	"sequence" integer NOT NULL,
	"payload" text NOT NULL,
	"digest" text NOT NULL,
	CONSTRAINT "security_audit_events_workspace_id_sequence_pk" PRIMARY KEY("workspace_id","sequence")
);
