import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const categories = sqliteTable("categories", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  color: text("color").notNull(),
  // Classification icon key (see icons.ts); null = guessed from the name.
  icon: text("icon"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// One row = one thought (خاطرة) you dump. `text` is the thought itself;
// title/body/status/energy are legacy columns from the first version, kept
// so existing rows survive, no longer surfaced in the UI.
export const ideas = sqliteTable("ideas", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  categoryId: integer("category_id"),
  title: text("title").notNull().default(""),
  body: text("body").notNull().default(""),
  text: text("text").notNull().default(""),
  status: text("status", { enum: ["seed", "growing", "mature", "archived"] })
    .notNull()
    .default("seed"),
  energy: integer("energy").notNull().default(3),
  pinned: integer("pinned", { mode: "boolean" }).notNull().default(false),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Roots (أصول: where the thought came from) and branches (فروع: where it
// might go) attached to a thought.
export const nodes = sqliteTable("nodes", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ideaId: integer("idea_id").notNull(),
  kind: text("kind", { enum: ["root", "branch"] }).notNull(),
  text: text("text").notNull(),
  done: integer("done", { mode: "boolean" }).notNull().default(false),
  sort: integer("sort").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// A person / place / work / thing / topic mentioned across thoughts.
// Clicking its name inside any thought opens everything written about it.
export const entities = sqliteTable("entities", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  normalizedName: text("normalized_name").notNull(),
  kind: text("kind", {
    enum: ["person", "place", "work", "org", "thing", "topic"],
  })
    .notNull()
    .default("topic"),
  // JSON array of other surface forms that should link here (from merges).
  aliases: text("aliases").notNull().default("[]"),
  // Home category taught once (قهوة → مشروبات): future thoughts
  // mentioning this entity auto-categorize into it. Null = not taught yet.
  categoryId: integer("category_id"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// One occurrence of an entity inside one thought. `surface` is the exact
// substring as written; `source` is auto (extracted) or manual (added by hand).
export const mentions = sqliteTable("mentions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ideaId: integer("idea_id").notNull(),
  entityId: integer("entity_id").notNull(),
  surface: text("surface").notNull(),
  source: text("source", { enum: ["auto", "manual"] })
    .notNull()
    .default("auto"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
