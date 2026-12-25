CREATE TABLE `albums` (
	`character_id` text PRIMARY KEY NOT NULL,
	`enabled` integer NOT NULL,
	FOREIGN KEY (`character_id`) REFERENCES `characters`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `pictures` (
	`id` text PRIMARY KEY NOT NULL,
	`character_id` text NOT NULL,
	`memory_id` text,
	`kind` text NOT NULL,
	`person` text,
	`caption` text DEFAULT '' NOT NULL,
	`width` integer NOT NULL,
	`height` integer NOT NULL,
	`bytes` integer NOT NULL,
	`file` text NOT NULL,
	`preview_file` text NOT NULL,
	`revision` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`character_id`) REFERENCES `characters`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`memory_id`) REFERENCES `memories`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `pictures_character_id_idx` ON `pictures` (`character_id`);--> statement-breakpoint
CREATE INDEX `pictures_memory_id_idx` ON `pictures` (`memory_id`);