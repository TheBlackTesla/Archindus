CREATE TABLE `research_checks` (
	`id` text PRIMARY KEY NOT NULL,
	`schedule_id` text NOT NULL,
	`user_id` text NOT NULL,
	`question` text NOT NULL,
	`due` integer NOT NULL,
	`status` text NOT NULL,
	`started` integer,
	`result` text
);
--> statement-breakpoint
CREATE INDEX `idx_research_due` ON `research_checks` (`status`,`due`);--> statement-breakpoint
CREATE INDEX `idx_research_owner` ON `research_checks` (`user_id`,`due`);