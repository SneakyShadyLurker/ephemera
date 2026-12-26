CREATE TABLE `figure_profiles` (
	`character_id` text PRIMARY KEY NOT NULL,
	`appearance_hash` text NOT NULL,
	`subjects` text NOT NULL,
	`revision` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`character_id`) REFERENCES `characters`(`id`) ON UPDATE no action ON DELETE cascade
);
