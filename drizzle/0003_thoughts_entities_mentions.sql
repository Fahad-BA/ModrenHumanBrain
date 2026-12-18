ALTER TABLE ideas ADD COLUMN text TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
UPDATE ideas SET text = CASE WHEN body = '' THEN title ELSE title || char(10) || body END;
--> statement-breakpoint
CREATE TABLE entities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  normalized_name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'topic',
  aliases TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX entities_normalized_name_idx ON entities (normalized_name);
--> statement-breakpoint
CREATE TABLE mentions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  idea_id INTEGER NOT NULL,
  entity_id INTEGER NOT NULL,
  surface TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'auto',
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX mentions_unique_idx ON mentions (idea_id, entity_id, surface);
