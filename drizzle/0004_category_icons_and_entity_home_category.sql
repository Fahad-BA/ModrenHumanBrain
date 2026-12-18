ALTER TABLE categories ADD COLUMN icon TEXT;
--> statement-breakpoint
ALTER TABLE entities ADD COLUMN category_id INTEGER;
