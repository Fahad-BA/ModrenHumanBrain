import { z } from "zod";
import { defineAction, type ActionsModule, type Ctx } from "./runtime";
import { and, asc, desc, eq } from "drizzle-orm";
import * as schema from "./schema";
import { mentionedEntityIds, normalizeArabic, parseMarkers } from "./markers";
import { CATEGORY_ICONS } from "./icons";

export { normalizeArabic };

const COLORS = ["#ffb020", "#4ade80", "#38bdf8", "#f472b6", "#a78bfa", "#f87171", "#2dd4bf", "#facc15"] as const;
const kindEnum = z.enum(["root", "branch"]);
const entityKindEnum = z.enum(["person", "place", "work", "org", "thing", "topic"]);

function parseAliases(raw: string): string[] {
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

const iconEnum = z.enum(CATEGORY_ICONS);
const categoryOut = z.object({
  id: z.number(), name: z.string(), color: z.string(), icon: z.string().nullable(),
});
const nodeOut = z.object({
  id: z.number(),
  ideaId: z.number(),
  kind: kindEnum,
  text: z.string(),
  done: z.boolean(),
  sort: z.number(),
});
const entityOut = z.object({
  id: z.number(),
  name: z.string(),
  kind: entityKindEnum,
  aliases: z.array(z.string()),
  // Home category taught once (قهوة → مشروبات); thoughts mentioning this
  // entity auto-categorize into it. Null = not taught yet.
  categoryId: z.number().nullable(),
});
const thoughtOut = z.object({
  id: z.number(),
  categoryId: z.number().nullable(),
  text: z.string(),
  pinned: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
  roots: z.array(nodeOut),
  branches: z.array(nodeOut),
  // Entities attached by hand (name may not appear in the text).
  // Entities whose name/alias appears in the text link automatically by
  // text matching on the client — no rows needed for those.
  manualEntityIds: z.array(z.number()),
});

async function touchThought(ctx: Ctx, ideaId: number) {
  await ctx.db<typeof schema>().update(schema.ideas)
    .set({ updatedAt: new Date() })
    .where(eq(schema.ideas.id, ideaId));
}

/** One entity a @/# marker in saved text defined or linked. */
const definedOut = z.object({
  id: z.number(),
  name: z.string(),
  kind: entityKindEnum,
  created: z.boolean(),
  aliasesAdded: z.array(z.string()),
});
type DefinedEntity = z.infer<typeof definedOut>;

/**
 * Register inline definitions in free text: @name is a person, #name is a
 * thing, and «(alias، alias)» right after the name registers aliases, so
 * later plain mentions of the name or any alias link automatically.
 * Returns the cleaned text to store (markers and parentheses removed, the
 * name kept) and what was defined. An alias already belonging to another
 * entity is skipped, never stolen — merging stays a manual choice. A
 * marker settles only person vs thing (@ on a thing/topic makes it a
 * person, # on a person makes it a thing); # on an existing topic and
 * any marker on a hand-classified place/work/org keeps the kind.
 */
async function applyMarkers(
  ctx: Ctx,
  text: string,
): Promise<{ text: string; defined: DefinedEntity[] }> {
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.entities).orderBy(asc(schema.entities.id));
  const knownForms = rows.flatMap((e) => [e.name, ...parseAliases(e.aliases)]);
  const parsed = parseMarkers(text, knownForms);
  if (parsed.defs.length === 0) return { text: parsed.text, defined: [] };

  type Row = (typeof rows)[number];
  const local: Row[] = [...rows];
  const ownerOf = (norm: string, exceptId?: number) =>
    local.find((e) => e.id !== exceptId &&
      (e.normalizedName === norm ||
        parseAliases(e.aliases).some((a) => normalizeArabic(a) === norm)));
  const defined = new Map<number, DefinedEntity>();

  for (const def of parsed.defs) {
    const norm = normalizeArabic(def.name);
    const existing = ownerOf(norm);
    let entity: Row;
    let created = false;
    let aliasesAdded: string[] = [];

    if (!existing) {
      aliasesAdded = def.aliases.filter((a) => !ownerOf(normalizeArabic(a)));
      const [row] = await db.insert(schema.entities).values({
        name: def.name,
        normalizedName: norm,
        kind: def.kind,
        aliases: JSON.stringify(aliasesAdded),
      }).returning();
      if (!row) continue;
      entity = row;
      created = true;
      local.push(entity);
    } else {
      entity = existing;
      const own = new Set([
        entity.normalizedName,
        ...parseAliases(entity.aliases).map(normalizeArabic),
      ]);
      aliasesAdded = def.aliases.filter((a) => {
        const n = normalizeArabic(a);
        return !own.has(n) && !ownerOf(n, entity.id);
      });
      const patch: Partial<typeof schema.entities.$inferInsert> = {};
      if (aliasesAdded.length > 0) {
        patch.aliases = JSON.stringify([...parseAliases(entity.aliases), ...aliasesAdded]);
      }
      if ((def.kind === "person" && (entity.kind === "thing" || entity.kind === "topic")) ||
          (def.kind === "thing" && entity.kind === "person")) {
        patch.kind = def.kind;
      }
      if (Object.keys(patch).length > 0) {
        await db.update(schema.entities).set(patch).where(eq(schema.entities.id, entity.id));
        Object.assign(entity, patch);
      }
    }

    const prior = defined.get(entity.id);
    defined.set(entity.id, {
      id: entity.id,
      name: entity.name,
      kind: entity.kind,
      created: created || (prior?.created ?? false),
      aliasesAdded: [...new Set([...(prior?.aliasesAdded ?? []), ...aliasesAdded])],
    });
  }

  return { text: parsed.text, defined: [...defined.values()] };
}

export const Actions = {
  getState: defineAction({
    description: "Returns all categories, thoughts (with roots, branches, and manually attached entity ids), and linkable entities (people, places, works, things, topics you turned into links). An entity also links to every thought whose text mentions its name or an alias.",
    request: z.object({}),
    response: z.object({
      categories: z.array(categoryOut),
      thoughts: z.array(thoughtOut),
      entities: z.array(entityOut),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const cats = await db.select().from(schema.categories).orderBy(asc(schema.categories.id));
      const thoughtRows = await db.select().from(schema.ideas)
        .orderBy(desc(schema.ideas.pinned), desc(schema.ideas.updatedAt));
      const nodeRows = await db.select().from(schema.nodes)
        .orderBy(asc(schema.nodes.sort), asc(schema.nodes.id));
      const entityRows = await db.select().from(schema.entities).orderBy(asc(schema.entities.id));
      const mentionRows = await db.select().from(schema.mentions);
      return {
        categories: cats.map((c) => ({ id: c.id, name: c.name, color: c.color, icon: c.icon })),
        entities: entityRows.map((e) => ({
          id: e.id, name: e.name, kind: e.kind, aliases: parseAliases(e.aliases),
          categoryId: e.categoryId,
        })),
        thoughts: thoughtRows.map((i) => {
          const mine = nodeRows.filter((n) => n.ideaId === i.id)
            .map((n) => ({ id: n.id, ideaId: n.ideaId, kind: n.kind, text: n.text, done: n.done, sort: n.sort }));
          return {
            id: i.id,
            categoryId: i.categoryId,
            text: i.text || i.title,
            pinned: i.pinned,
            createdAt: i.createdAt.toISOString(),
            updatedAt: i.updatedAt.toISOString(),
            roots: mine.filter((n) => n.kind === "root"),
            branches: mine.filter((n) => n.kind === "branch"),
            manualEntityIds: mentionRows.filter((m) => m.ideaId === i.id).map((m) => m.entityId),
          };
        }),
      };
    },
  }),

  /* ---------- categories ---------- */

  createCategory: defineAction({
    description: "Creates a new thought category with an icon (guessed from the name when omitted) and a color for the brain view.",
    request: z.object({
      name: z.string().trim().min(1, "اكتب اسم التصنيف").max(40),
      color: z.enum(COLORS).default("#ffb020"),
      icon: iconEnum.nullable().default(null),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const [row] = await ctx.db<typeof schema>().insert(schema.categories)
        .values({ name: args.name, color: args.color, icon: args.icon }).returning();
      if (!row) throw new Error("ما انحفظ التصنيف، جرّب مرة ثانية");
      ctx.invalidateQueries();
      return { id: row.id };
    },
  }),

  updateCategory: defineAction({
    description: "Renames a category or changes its icon or color.",
    request: z.object({
      id: z.number().int(),
      name: z.string().trim().min(1, "اكتب اسم التصنيف").max(40),
      color: z.enum(COLORS),
      icon: iconEnum.nullable().default(null),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      await ctx.db<typeof schema>().update(schema.categories)
        .set({ name: args.name, color: args.color, icon: args.icon })
        .where(eq(schema.categories.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteCategory: defineAction({
    description: "Deletes a category; its thoughts stay uncategorized and entities taught into it forget that home category.",
    request: z.object({ id: z.number().int() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await db.batch([
        db.update(schema.ideas).set({ categoryId: null }).where(eq(schema.ideas.categoryId, args.id)),
        db.update(schema.entities).set({ categoryId: null }).where(eq(schema.entities.categoryId, args.id)),
        db.delete(schema.categories).where(eq(schema.categories.id, args.id)),
      ]);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  /* ---------- thoughts ---------- */

  createThought: defineAction({
    description: "Saves a new free-text thought, optionally in a category and manually attached to entities. Inline @name defines/links a person and #name a thing, with optional aliases in parentheses right after the name (@شخص(بديل١، بديل٢), #شيء(بديل)); the stored text keeps just the name, and later plain mentions of the name or any alias link automatically. When no category is chosen and autoCategory is on, the thought is categorized from the home category of the entities it mentions (taught once, e.g. قهوة → مشروبات); the response says which category and via which entity.",
    request: z.object({
      text: z.string().trim().min(1, "اكتب الخاطرة أول").max(4000),
      categoryId: z.number().int().nullable().default(null),
      autoCategory: z.boolean().default(true),
      entityIds: z.array(z.number().int()).max(20).default([]),
    }),
    response: z.object({
      id: z.number(),
      defined: z.array(definedOut),
      categoryId: z.number().nullable(),
      autoCategory: z.object({ categoryId: z.number(), via: z.string() }).nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const { text, defined } = await applyMarkers(ctx, args.text);

      // Manual first, then automatic: an explicitly chosen category wins;
      // otherwise the entities this thought talks about vote with the
      // home category taught for them (majority, first mention breaks ties).
      let categoryId = args.categoryId;
      let auto: { categoryId: number; via: string } | null = null;
      if (categoryId === null && args.autoCategory) {
        const entityRows = await db.select().from(schema.entities);
        const matchable = entityRows.map((e) => ({
          id: e.id, name: e.name, aliases: parseAliases(e.aliases),
        }));
        const involved: number[] = [];
        for (const id of [
          ...defined.map((d) => d.id),
          ...mentionedEntityIds(text, matchable),
          ...args.entityIds,
        ]) {
          if (!involved.includes(id)) involved.push(id);
        }
        const votes = new Map<number, { count: number; firstAt: number; via: string }>();
        involved.forEach((id, at) => {
          const entity = entityRows.find((e) => e.id === id);
          if (!entity || entity.categoryId === null) return;
          const vote = votes.get(entity.categoryId);
          if (vote) vote.count += 1;
          else votes.set(entity.categoryId, { count: 1, firstAt: at, via: entity.name });
        });
        const winner = [...votes.entries()]
          .sort((a, b) => b[1].count - a[1].count || a[1].firstAt - b[1].firstAt)[0];
        if (winner) {
          categoryId = winner[0];
          auto = { categoryId: winner[0], via: winner[1].via };
        }
      }

      const [row] = await db.insert(schema.ideas).values({
        text,
        title: text.slice(0, 200),
        categoryId,
      }).returning();
      if (!row) throw new Error("ما انحفظت الخاطرة، جرّب مرة ثانية");
      if (args.entityIds.length) {
        const ents = await db.select().from(schema.entities);
        const values = args.entityIds
          .map((eid) => ents.find((e) => e.id === eid))
          .filter((e) => e !== undefined)
          .map((e) => ({ ideaId: row.id, entityId: e.id, surface: e.name, source: "manual" as const }));
        if (values.length) await db.insert(schema.mentions).values(values);
      }
      ctx.invalidateQueries();
      return { id: row.id, defined, categoryId, autoCategory: auto };
    },
  }),

  updateThought: defineAction({
    description: "Updates a thought's text, category, or pinned state. New text goes through the same inline @person / #thing definitions with optional parenthesized aliases as createThought.",
    request: z.object({
      id: z.number().int(),
      text: z.string().trim().min(1, "الخاطرة ما تصير فاضية").max(4000).optional(),
      categoryId: z.number().int().nullable().optional(),
      pinned: z.boolean().optional(),
    }),
    response: z.object({ ok: z.boolean(), defined: z.array(definedOut) }),
    async handler(ctx, args) {
      const { id, ...patch } = args;
      let defined: DefinedEntity[] = [];
      if (patch.text !== undefined) {
        const applied = await applyMarkers(ctx, patch.text);
        patch.text = applied.text;
        defined = applied.defined;
      }
      await ctx.db<typeof schema>().update(schema.ideas)
        .set({
          ...patch,
          ...(patch.text !== undefined ? { title: patch.text.slice(0, 200) } : {}),
          updatedAt: new Date(),
        })
        .where(eq(schema.ideas.id, id));
      ctx.invalidateQueries();
      return { ok: true, defined };
    },
  }),

  deleteThought: defineAction({
    description: "Deletes a thought together with its roots, branches, and manual entity attachments.",
    request: z.object({ id: z.number().int() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await db.batch([
        db.delete(schema.nodes).where(eq(schema.nodes.ideaId, args.id)),
        db.delete(schema.mentions).where(eq(schema.mentions.ideaId, args.id)),
        db.delete(schema.ideas).where(eq(schema.ideas.id, args.id)),
      ]);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  /* ---------- entities (links) ---------- */

  createEntity: defineAction({
    description: "Turns a word or phrase into a linkable entity, optionally with aliases and a home category taught in the same step (قهوة → مشروبات). From then on, every thought mentioning that name (or an alias) links to it automatically, past and future, and auto-categorizes into its home category. If the name is already known, returns that entity after folding in any new aliases and the taught category.",
    request: z.object({
      name: z.string().trim().min(1, "اكتب الاسم أو العبارة").max(80),
      kind: entityKindEnum.default("topic"),
      aliases: z.array(z.string().trim().min(1).max(80)).max(20).default([]),
      categoryId: z.number().int().nullable().default(null),
    }),
    response: z.object({ id: z.number(), existed: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const normalized = normalizeArabic(args.name);
      if (!normalized) throw new Error("اكتب الاسم أو العبارة");
      const existing = await db.select().from(schema.entities);
      const ownerOf = (norm: string, exceptId?: number) =>
        existing.find((e) => e.id !== exceptId &&
          (e.normalizedName === norm ||
            parseAliases(e.aliases).some((a) => normalizeArabic(a) === norm)));
      const match = ownerOf(normalized);
      if (match) {
        // Already known: fold in new aliases (never steal another
        // entity's), the taught home category, and a person/thing
        // correction from the @/# picker — same rules as applyMarkers.
        const own = new Set([
          match.normalizedName,
          ...parseAliases(match.aliases).map(normalizeArabic),
        ]);
        const aliasesAdded = args.aliases.filter((a) => {
          const n = normalizeArabic(a);
          return n && !own.has(n) && !ownerOf(n, match.id);
        });
        const patch: Partial<typeof schema.entities.$inferInsert> = {};
        if (aliasesAdded.length > 0) {
          patch.aliases = JSON.stringify([...parseAliases(match.aliases), ...aliasesAdded]);
        }
        if (args.categoryId !== null) patch.categoryId = args.categoryId;
        if ((args.kind === "person" && (match.kind === "thing" || match.kind === "topic")) ||
            (args.kind === "thing" && match.kind === "person")) {
          patch.kind = args.kind;
        }
        if (Object.keys(patch).length > 0) {
          await db.update(schema.entities).set(patch).where(eq(schema.entities.id, match.id));
          ctx.invalidateQueries();
        }
        return { id: match.id, existed: true };
      }
      const aliases = args.aliases.filter((a) => {
        const n = normalizeArabic(a);
        return n && n !== normalized && !ownerOf(n);
      });
      const [row] = await db.insert(schema.entities).values({
        name: args.name, normalizedName: normalized, kind: args.kind,
        aliases: JSON.stringify([...new Map(aliases.map((a) => [normalizeArabic(a), a])).values()]),
        categoryId: args.categoryId,
      }).returning();
      if (!row) throw new Error("ما انحفظ الرابط، جرّب مرة ثانية");
      ctx.invalidateQueries();
      return { id: row.id, existed: false };
    },
  }),

  updateEntity: defineAction({
    description: "Renames an entity, changes its kind, replaces its aliases (other surface forms that should link to it), or teaches/clears its home category (قهوة → مشروبات) so future thoughts mentioning it auto-categorize there.",
    request: z.object({
      id: z.number().int(),
      name: z.string().trim().min(1, "اكتب الاسم أو العبارة").max(80).optional(),
      kind: entityKindEnum.optional(),
      aliases: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
      categoryId: z.number().int().nullable().optional(),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const patch: Partial<typeof schema.entities.$inferInsert> = {};
      if (args.kind !== undefined) patch.kind = args.kind;
      if (args.categoryId !== undefined) patch.categoryId = args.categoryId;
      if (args.aliases !== undefined) {
        const seen = new Set<string>();
        patch.aliases = JSON.stringify(args.aliases.filter((a) => {
          const n = normalizeArabic(a);
          if (!n || seen.has(n)) return false;
          seen.add(n);
          return true;
        }));
      }
      if (args.name !== undefined) {
        const normalized = normalizeArabic(args.name);
        const others = (await db.select().from(schema.entities)).filter((e) => e.id !== args.id);
        if (others.some((e) => e.normalizedName === normalized)) {
          throw new Error("فيه رابط بنفس الاسم — ادمجهم بدل التسمية");
        }
        patch.name = args.name;
        patch.normalizedName = normalized;
      }
      await db.update(schema.entities).set(patch).where(eq(schema.entities.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteEntity: defineAction({
    description: "Deletes an entity link; the thoughts themselves stay, the name just stops being clickable.",
    request: z.object({ id: z.number().int() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await db.batch([
        db.delete(schema.mentions).where(eq(schema.mentions.entityId, args.id)),
        db.delete(schema.entities).where(eq(schema.entities.id, args.id)),
      ]);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  mergeEntities: defineAction({
    description: "Merges one entity into another: the source name and its aliases become aliases of the target, and manual attachments move over.",
    request: z.object({ sourceId: z.number().int(), targetId: z.number().int() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      if (args.sourceId === args.targetId) return { ok: false };
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.entities);
      const source = rows.find((e) => e.id === args.sourceId);
      const target = rows.find((e) => e.id === args.targetId);
      if (!source || !target) throw new Error("أحد الرابطين ما عاد موجود");
      const aliases = [...parseAliases(target.aliases), source.name, ...parseAliases(source.aliases)]
        .filter((a) => normalizeArabic(a) !== target.normalizedName);
      const deduped = [...new Map(aliases.map((a) => [normalizeArabic(a), a])).values()];
      const sourceMentions = await db.select().from(schema.mentions)
        .where(eq(schema.mentions.entityId, args.sourceId));
      const targetMentions = await db.select().from(schema.mentions)
        .where(eq(schema.mentions.entityId, args.targetId));
      const attached = new Set(targetMentions.map((m) => m.ideaId));
      const statements = [
        db.update(schema.entities).set({
          aliases: JSON.stringify(deduped),
          // The merged entity keeps its taught home category if the
          // target never learned one.
          ...(target.categoryId === null && source.categoryId !== null
            ? { categoryId: source.categoryId }
            : {}),
        }).where(eq(schema.entities.id, args.targetId)),
        db.delete(schema.mentions).where(eq(schema.mentions.entityId, args.sourceId)),
        db.delete(schema.entities).where(eq(schema.entities.id, args.sourceId)),
        ...sourceMentions
          .filter((m) => !attached.has(m.ideaId))
          .map((m) => db.insert(schema.mentions).values({
            ideaId: m.ideaId, entityId: args.targetId, surface: target.name, source: "manual" as const,
          })),
      ];
      const [first, ...rest] = statements;
      if (first) await db.batch([first, ...rest]);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  attachEntity: defineAction({
    description: "Manually attaches an entity to a thought, for when the thought is about it without naming it.",
    request: z.object({ thoughtId: z.number().int(), entityId: z.number().int() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [entity] = await db.select().from(schema.entities)
        .where(eq(schema.entities.id, args.entityId));
      if (!entity) throw new Error("الرابط ما عاد موجود");
      const existing = await db.select().from(schema.mentions).where(and(
        eq(schema.mentions.ideaId, args.thoughtId),
        eq(schema.mentions.entityId, args.entityId),
      ));
      if (existing.length === 0) {
        await db.insert(schema.mentions).values({
          ideaId: args.thoughtId, entityId: args.entityId,
          surface: entity.name, source: "manual",
        });
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  detachEntity: defineAction({
    description: "Removes a manual entity attachment from a thought. Mentions in the text itself still link by name matching.",
    request: z.object({ thoughtId: z.number().int(), entityId: z.number().int() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.mentions).where(and(
        eq(schema.mentions.ideaId, args.thoughtId),
        eq(schema.mentions.entityId, args.entityId),
      ));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  /* ---------- roots & branches ---------- */

  addNode: defineAction({
    description: "Adds a root (أصل: where the thought came from) or a branch (فرع: where it might go) to a thought. Inline @person / #thing definitions with optional parenthesized aliases work here too.",
    request: z.object({
      ideaId: z.number().int(),
      kind: kindEnum,
      text: z.string().trim().min(1, "اكتب النص أول").max(300),
    }),
    response: z.object({ id: z.number(), defined: z.array(definedOut) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const { text, defined } = await applyMarkers(ctx, args.text);
      const siblings = await db.select().from(schema.nodes).where(eq(schema.nodes.ideaId, args.ideaId));
      const maxSort = siblings.filter((n) => n.kind === args.kind)
        .reduce((m, n) => Math.max(m, n.sort), -1);
      const [row] = await db.insert(schema.nodes).values({
        ideaId: args.ideaId, kind: args.kind, text, sort: maxSort + 1,
      }).returning();
      if (!row) throw new Error("ما انحفظ، جرّب مرة ثانية");
      await touchThought(ctx, args.ideaId);
      ctx.invalidateQueries();
      return { id: row.id, defined };
    },
  }),

  updateNode: defineAction({
    description: "Edits a root or branch text, or marks it done/undone. Edited text goes through the same inline @person / #thing definitions as addNode.",
    request: z.object({
      id: z.number().int(),
      text: z.string().trim().min(1, "اكتب النص أول").max(300).optional(),
      done: z.boolean().optional(),
    }),
    response: z.object({ ok: z.boolean(), defined: z.array(definedOut) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [node] = await db.select().from(schema.nodes).where(eq(schema.nodes.id, args.id));
      const { id, ...patch } = args;
      let defined: DefinedEntity[] = [];
      if (patch.text !== undefined) {
        const applied = await applyMarkers(ctx, patch.text);
        patch.text = applied.text;
        defined = applied.defined;
      }
      await db.update(schema.nodes).set(patch).where(eq(schema.nodes.id, id));
      if (node) await touchThought(ctx, node.ideaId);
      ctx.invalidateQueries();
      return { ok: true, defined };
    },
  }),

  deleteNode: defineAction({
    description: "Deletes one root or branch from a thought.",
    request: z.object({ id: z.number().int() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [node] = await db.select().from(schema.nodes).where(eq(schema.nodes.id, args.id));
      await db.delete(schema.nodes).where(eq(schema.nodes.id, args.id));
      if (node) await touchThought(ctx, node.ideaId);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  moveNode: defineAction({
    description: "Moves a root or branch one step up or down within its list.",
    request: z.object({ id: z.number().int(), direction: z.enum(["up", "down"]) }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [node] = await db.select().from(schema.nodes).where(eq(schema.nodes.id, args.id));
      if (!node) return { ok: false };
      const siblings = (await db.select().from(schema.nodes).where(eq(schema.nodes.ideaId, node.ideaId)))
        .filter((n) => n.kind === node.kind)
        .sort((a, b) => a.sort - b.sort || a.id - b.id);
      const idx = siblings.findIndex((n) => n.id === node.id);
      const swapIdx = args.direction === "up" ? idx - 1 : idx + 1;
      const other = siblings[swapIdx];
      if (idx < 0 || !other) return { ok: false };
      const statements = siblings.map((n, i) => {
        const pos = i === idx ? swapIdx : i === swapIdx ? idx : i;
        return db.update(schema.nodes).set({ sort: pos }).where(eq(schema.nodes.id, n.id));
      });
      const [first, ...rest] = statements;
      if (first) await db.batch([first, ...rest]);
      await touchThought(ctx, node.ideaId);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  promoteBranch: defineAction({
    description: "Turns a branch into its own standalone thought, keeping the branch in place.",
    request: z.object({ nodeId: z.number().int() }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [node] = await db.select().from(schema.nodes).where(eq(schema.nodes.id, args.nodeId));
      if (!node) throw new Error("الفرع ما عاد موجود");
      const [parent] = await db.select().from(schema.ideas).where(eq(schema.ideas.id, node.ideaId));
      const [row] = await db.insert(schema.ideas).values({
        text: node.text,
        title: node.text.slice(0, 200),
        categoryId: parent?.categoryId ?? null,
      }).returning();
      if (!row) throw new Error("ما انحفظت الخاطرة، جرّب مرة ثانية");
      if (parent) {
        await db.insert(schema.nodes).values({
          ideaId: row.id, kind: "root", text: `تفرّعت من: ${parent.text || parent.title}`, sort: 0,
        });
      }
      ctx.invalidateQueries();
      return { id: row.id };
    },
  }),
} satisfies ActionsModule;

export type Actions = typeof Actions;
