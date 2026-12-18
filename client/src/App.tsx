import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "./ui";
import {
  findEntityMatches, mentionedEntityIds, normalizeArabic, parseMarkers,
} from "../../server/src/markers";
import {
  CATEGORY_ICONS, CATEGORY_ICON_LABELS, categoryIcon, type CategoryIcon,
} from "../../server/src/icons";
import { api, type ApiResponse } from "./api";
import { BrainView } from "./Brain";

// Input limits mirroring the server action schemas (server/src/actions.ts).
const FIELDS = {
  createCategory: { name: { maxLength: 40, required: true } },
  createEntity: { name: { maxLength: 80, required: true } },
  createThought: { text: { maxLength: 4000, required: true } },
  updateThought: { text: { maxLength: 4000, required: true } },
  addNode: { text: { maxLength: 300, required: true } },
  updateNode: { text: { maxLength: 300, required: true } },
} as const;

type State = ApiResponse<typeof api, "getState">;
type Category = State["categories"][number];
type Thought = State["thoughts"][number];
type NodeItem = Thought["roots"][number];
type Entity = State["entities"][number];
type EntityKind = Entity["kind"];
type EntityWithCount = Entity & { count: number };

const COLORS = ["#ffb020", "#4ade80", "#38bdf8", "#f472b6", "#a78bfa", "#f87171", "#2dd4bf", "#facc15"] as const;
type LampColor = (typeof COLORS)[number];

/** Entity kinds classify by icon first (Capacities-style), color is just a tint. */
const KINDS: { value: EntityKind; label: string; color: string; icon: string }[] = [
  { value: "person", label: "شخص", color: "#38bdf8", icon: "user" },
  { value: "place", label: "مكان", color: "#4ade80", icon: "map-pin" },
  { value: "work", label: "عمل", color: "#f472b6", icon: "book" },
  { value: "org", label: "جهة", color: "#a78bfa", icon: "building" },
  { value: "thing", label: "شيء", color: "#2dd4bf", icon: "box" },
  { value: "topic", label: "موضوع", color: "#ffb020", icon: "hash" },
];
const kindOf = (k: EntityKind) => KINDS.find((x) => x.value === k) ?? KINDS[5]!;

type DefinedEntity = ApiResponse<typeof api, "createThought">["defined"][number];

/** «تعرّف: شخص (شخص؛ بدائل: بديل١، بديل٢)، شيء (شيء)» — null when nothing was defined. */
function definedNotice(defined: DefinedEntity[]): string | null {
  const fresh = defined.filter((d) => d.created);
  const enriched = defined.filter((d) => !d.created && d.aliasesAdded.length > 0);
  const parts: string[] = [];
  if (fresh.length > 0) {
    parts.push(`تعرّف: ${fresh.map((d) =>
      `${d.name} (${kindOf(d.kind).label}${d.aliasesAdded.length ? `؛ بدائل: ${d.aliasesAdded.join("، ")}` : ""})`,
    ).join("، ")}`);
  }
  for (const d of enriched) {
    parts.push(`انضافت بدائل لـ${d.name}: ${d.aliasesAdded.join("، ")}`);
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

function fmtDate(iso: string) {
  const d = new Date(iso);
  return d.toLocaleDateString("ar-SA-u-ca-gregory", { day: "numeric", month: "short" });
}
function fmtDateTime(iso: string) {
  const d = new Date(iso);
  const day = d.toLocaleDateString("ar-SA-u-ca-gregory", { day: "numeric", month: "short" });
  const time = d.toLocaleTimeString("ar-SA-u-ca-gregory", { hour: "numeric", minute: "2-digit" });
  return `${day} · ${time}`;
}

/* ---------- glyphs: one stroke-icon set for classification and controls ---------- */

const GLYPHS: Record<string, string[]> = {
  user: ["M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2", "M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z"],
  users: [
    "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2", "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z",
    "M22 21v-2a4 4 0 0 0-3-3.9", "M16 3.1a4 4 0 0 1 0 7.8",
  ],
  "map-pin": ["M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 0 1 16 0z", "M12 13a3 3 0 1 0 0-6 3 3 0 0 0 0 6z"],
  book: ["M4 19.5A2.5 2.5 0 0 1 6.5 17H20V2H6.5A2.5 2.5 0 0 0 4 4.5v15z", "M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5"],
  building: ["M6 22V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v18", "M2 22h20", "M9 6h1M9 10h1M9 14h1M14 6h1M14 10h1M14 14h1", "M10 22v-3h4v3"],
  box: ["M21 8l-9-5-9 5v8l9 5 9-5V8z", "M3 8l9 5 9-5", "M12 13v8"],
  hash: ["M4 9h16M4 15h16M10 3L8 21M16 3l-2 18"],
  film: ["M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5z", "M3 9h18M3 15h18M8 3v18M16 3v18"],
  activity: ["M22 12h-4l-3 9L9 3l-3 9H2"],
  briefcase: ["M3 8a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8z", "M9 6V5a3 3 0 0 1 3-3 3 3 0 0 1 3 3v1", "M3 13h18"],
  wallet: ["M21 12V7H5a2 2 0 0 1 0-4h14v4", "M3 5v14a2 2 0 0 0 2 2h16v-5", "M18 12a2 2 0 0 0 0 4h4v-4h-4z"],
  cpu: ["M6 6h12v12H6z", "M10 10h4v4h-4z", "M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"],
  utensils: ["M5 2v7a2 2 0 0 0 2 2 2 2 0 0 0 2-2V2", "M7 2v20", "M17 15V2a5 5 0 0 0-3 5v6a2 2 0 0 0 2 2h1zm0 0v7"],
  car: ["M5 16l1.6-6A2 2 0 0 1 8.5 8.5h7a2 2 0 0 1 1.9 1.5L19 16", "M3 16h18v4h-2.2M3 20h2.2", "M7.5 20a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6z", "M16.5 20a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6z", "M9.3 18h5.4"],
  home: ["M3 10.5L12 3l9 7.5", "M5 9.5V21h14V9.5", "M10 21v-6h4v6"],
  music: ["M9 18V5l12-2v13", "M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0z", "M21 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0z"],
  gamepad: ["M6 12h4M8 10v4M15 13h.01M18 11h.01", "M17.3 5H6.7a4.7 4.7 0 0 0-4.6 5.6l.9 4.6A3 3 0 0 0 7.8 17l1.7-1.7h5L16.2 17a3 3 0 0 0 4.8-1.8l.9-4.6A4.7 4.7 0 0 0 17.3 5z"],
  plane: ["M22 2L11 13", "M22 2l-7 20-4-9-9-4 20-7z"],
  coffee: ["M17 9h1a4 4 0 0 1 0 8h-1", "M3 9h14v5a5 5 0 0 1-5 5H8a5 5 0 0 1-5-5V9z", "M6 2v3M10 2v3M14 2v3"],
  shopping: ["M5 8h14l-1.2 12.2a1 1 0 0 1-1 .8H7.2a1 1 0 0 1-1-.8L5 8z", "M8.5 11V6a3.5 3.5 0 0 1 7 0v5"],
  smartphone: ["M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z", "M12 18h.01"],
  pen: ["M17 3a2.8 2.8 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z"],
  folder: ["M3 7a2 2 0 0 1 2-2h4l2 3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"],
  star: ["M12 3l2.7 5.6 6.1.8-4.5 4.2 1.1 6-5.4-3-5.4 3 1.1-6L3.2 9.4l6.1-.8L12 3z"],
  heart: ["M19.5 12.6L12 20l-7.5-7.4A5 5 0 1 1 12 6.2a5 5 0 1 1 7.5 6.4z"],
  dumbbell: ["M6.5 6.5v11M3.5 9v6M17.5 6.5v11M20.5 9v6M6.5 12h11"],
  tag: ["M12.6 2.6A2 2 0 0 0 11.2 2H4a2 2 0 0 0-2 2v7.2a2 2 0 0 0 .6 1.4l8.7 8.7a2 2 0 0 0 2.8 0l7.3-7.3a2 2 0 0 0 0-2.8l-8.8-8.6z", "M7 7h.01"],
  lightbulb: ["M9 18h6M10 22h4", "M12 2a7 7 0 0 0-4 12.7c.6.5 1 1.3 1 2.3h6c0-1 .4-1.8 1-2.3A7 7 0 0 0 12 2z"],
  pin: ["M12 21v-7", "M5 3h14l-1.5 7L20 13H4l2.5-3L5 3z"],
  plus: ["M12 5v14M5 12h14"],
  x: ["M6 6l12 12M18 6L6 18"],
  trash: ["M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"],
  copy: ["M9 9h11v11H9z", "M5 15H4V4h11v1"],
  check: ["M4 12.5l5 5L20 6.5"],
  up: ["M6 15l6-6 6 6"],
  down: ["M6 9l6 6 6-6"],
  search: ["M11 5a6 6 0 1 0 0 12 6 6 0 0 0 0-12z", "M16 16l5 5"],
  branch: ["M6 3v12", "M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6z", "M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6z", "M18 9a9 9 0 0 1-9 9"],
  sprout: ["M12 22v-8", "M12 14c0-4-3-7-7-7 0 4 3 7 7 7z", "M12 11c0-4 3-7 7-7 0 4-3 7-7 7z"],
  link: ["M10 14a4 4 0 0 0 6 0l3-3a4 4 0 1 0-6-6l-1.5 1.5", "M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 1 0 6 6L12.5 17.5"],
  back: ["M9 6l6 6-6 6"],
  dump: ["M12 3v10", "M7 9l5 5 5-5", "M4 17v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"],
  grid: ["M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z"],
  sliders: ["M4 6h9M19 6h1M4 12h3M13 12h7M4 18h11M21 18h-1", "M16 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6z", "M10 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z", "M18 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6z"],
  sparkles: ["M12 4l1.6 4.4L18 10l-4.4 1.6L12 16l-1.6-4.4L6 10l4.4-1.6L12 4z", "M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15z"],
  clock: ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z", "M12 7v5l3 2"],
};

function Glyph({ name, size = 16, className = "" }: { name: string; size?: number; className?: string }) {
  const paths = GLYPHS[name] ?? GLYPHS.tag!;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden
      className={`flex-none ${className}`}>
      {paths.map((d) => <path key={d} d={d} />)}
    </svg>
  );
}

const catGlyph = (cat: Category) => categoryIcon(cat.name, cat.icon);

/* ---------- small pieces ---------- */

/** Thought text with every known name as a quiet pressable link. */
function LinkedText({
  text, entities, onEntity, className = "",
}: {
  text: string;
  entities: Entity[];
  onEntity: (id: number) => void;
  className?: string;
}) {
  const matches = useMemo(() => findEntityMatches(text, entities), [text, entities]);
  const byId = useMemo(() => new Map(entities.map((e) => [e.id, e])), [entities]);
  const parts: ReactNode[] = [];
  let cursor = 0;
  matches.forEach((m, i) => {
    if (m.start > cursor) parts.push(text.slice(cursor, m.start));
    const entity = byId.get(m.entityId);
    parts.push(
      <button key={`${m.start}-${i}`} type="button" className="entity-link"
        style={{ ["--link" as string]: entity ? kindOf(entity.kind).color : undefined }}
        aria-label={`كل ما كتبته عن ${entity?.name ?? text.slice(m.start, m.end)}`}
        onClick={(e) => { e.stopPropagation(); onEntity(m.entityId); }}>
        {text.slice(m.start, m.end)}
      </button>,
    );
    cursor = m.end;
  });
  if (cursor < text.length) parts.push(text.slice(cursor));
  return <span className={`whitespace-pre-wrap break-words ${className}`}>{parts}</span>;
}

/** Category as icon + name; the icon is the classification, color only tints it. */
function CatChip({
  cat, selected, count, onClick,
}: {
  cat: Category | null;
  selected: boolean;
  count?: number;
  onClick: () => void;
}) {
  return (
    <button type="button" aria-pressed={selected} onClick={onClick}
      className={`key flex items-center gap-1.5 px-2.5 py-1.5 text-sm ${selected ? "key-on" : ""}`}>
      <span style={{ color: cat?.color ?? "var(--dim)" }}>
        <Glyph name={cat ? catGlyph(cat) : "tag"} size={15} />
      </span>
      <span>{cat?.name ?? "بدون تصنيف"}</span>
      {count !== undefined && <span className="mono text-xs text-[var(--dim)]">{count}</span>}
    </button>
  );
}

function KindPicker({ value, onChange }: { value: EntityKind; onChange: (k: EntityKind) => void }) {
  return (
    <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="نوع الرابط">
      {KINDS.map((k) => (
        <button key={k.value} type="button" role="radio" aria-checked={value === k.value}
          onClick={() => onChange(k.value)}
          className={`key flex items-center gap-1.5 px-2.5 py-1.5 text-sm ${value === k.value ? "key-on" : ""}`}>
          <span style={{ color: k.color }}><Glyph name={k.icon} size={15} /></span> {k.label}
        </button>
      ))}
    </div>
  );
}

/**
 * Pick a category by icon, or create one inline (name only; its icon is
 * guessed from the name and can be changed later in إدارة).
 */
function CategoryPicker({
  categories, value, onChange, onCreateCategory, allowNone = true, noneLabel = "بدون تصنيف",
}: {
  categories: Category[];
  value: number | null;
  onChange: (id: number | null) => void;
  onCreateCategory?: (name: string) => Promise<number>;
  allowNone?: boolean;
  noneLabel?: string;
}) {
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [nameError, setNameError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!name.trim()) { setNameError("اكتب اسم التصنيف"); return; }
    if (!onCreateCategory) return;
    setNameError("");
    setBusy(true);
    try {
      const id = await onCreateCategory(name.trim());
      onChange(id);
      setName("");
      setCreating(false);
    } catch {
      setNameError("ما انحفظ التصنيف، جرّب مرة ثانية");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="اختر تصنيفًا">
        {allowNone && (
          <button type="button" aria-pressed={value === null} onClick={() => onChange(null)}
            className={`key flex items-center gap-1.5 px-2.5 py-1.5 text-sm ${value === null ? "key-on" : ""}`}>
            <Glyph name="tag" size={15} className="text-[var(--dim)]" /> {noneLabel}
          </button>
        )}
        {categories.map((c) => (
          <CatChip key={c.id} cat={c} selected={value === c.id}
            onClick={() => onChange(value === c.id && allowNone ? null : c.id)} />
        ))}
        {onCreateCategory && !creating && (
          <button type="button" onClick={() => setCreating(true)}
            className="key flex items-center gap-1 px-2.5 py-1.5 text-sm" aria-label="تصنيف جديد">
            <Glyph name="plus" size={14} /> جديد
          </button>
        )}
      </div>
      {creating && (
        <div className="mt-2">
          <div className="flex gap-2">
            <div className="well flex-1 px-3 py-0.5">
              <input aria-label="اسم التصنيف الجديد" {...FIELDS.createCategory.name}
                className="field py-2" placeholder="اسم التصنيف… مثال: طعام"
                value={name} autoFocus autoComplete="off"
                onChange={(e) => { setName(e.target.value); setNameError(""); }}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void submit(); } }} />
            </div>
            <button type="button" disabled={busy} onClick={() => void submit()}
              className="key key-amber px-3 py-2 text-sm">
              {busy ? "ينحفظ…" : "أضفه"}
            </button>
            <button type="button" className="key px-3 py-2 text-sm"
              onClick={() => { setCreating(false); setName(""); setNameError(""); }}>
              إلغاء
            </button>
          </div>
          {name.trim() && (
            <p className="mt-1.5 flex items-center gap-1.5 text-sm text-[var(--dim)]">
              أيقونته بتكون
              <Glyph name={categoryIcon(name.trim(), null)} size={16} className="text-[var(--accent)]" />
              {CATEGORY_ICON_LABELS[categoryIcon(name.trim(), null)]}
            </p>
          )}
          {nameError && <p role="alert" className="mt-1.5 text-sm font-medium text-red-500">{nameError}</p>}
        </div>
      )}
    </div>
  );
}

type CreateEntityOpts = { aliases?: string[]; categoryId?: number | null };

type Shared = {
  entities: EntityWithCount[];
  categories: Category[];
  catById: Map<number, Category>;
  onNotice: (text: string, undo?: () => void) => void;
  onError: (e: unknown) => void;
  invalidate: () => void;
  createEntity: (
    name: string, kind: EntityKind, opts?: CreateEntityOpts,
  ) => Promise<{ id: number; existed: boolean }>;
  teachCategory: (entityId: number, categoryId: number | null) => void;
  createCategory: (name: string) => Promise<number>;
};

/**
 * Panel that turns a selected word/phrase into a linkable entity,
 * with its kind and (optionally) the home category taught right there.
 */
function ConvertPanel({
  initialName, entities, categories, onCreate, onCreateCategory, onDone,
}: {
  initialName: string;
  entities: Entity[];
  categories: Category[];
  onCreate: Shared["createEntity"];
  onCreateCategory: Shared["createCategory"];
  onDone: () => void;
}) {
  const [name, setName] = useState(initialName.trim());
  const [kind, setKind] = useState<EntityKind>("person");
  const [categoryId, setCategoryId] = useState<number | null>(null);
  const [nameError, setNameError] = useState("");
  const [busy, setBusy] = useState(false);
  const existing = entities.find(
    (e) => normalizeArabic(e.name) === normalizeArabic(name) ||
      e.aliases.some((a) => normalizeArabic(a) === normalizeArabic(name)),
  );

  const submit = async () => {
    if (!name.trim()) { setNameError("اكتب الاسم أو العبارة"); return; }
    setNameError("");
    setBusy(true);
    try {
      await onCreate(name.trim(), kind, { categoryId });
      onDone();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="plate picker-in mt-2 p-3" role="group" aria-label="تحويل إلى رابط">
      <p className="silk flex items-center gap-2">
        <span className="text-[var(--accent)]"><Glyph name="link" size={14} /></span>
        يصير رابطًا: كل خاطرة تذكره — قديمة أو جاية — تنربط به وحده
      </p>
      <div className="well mt-2 px-3 py-0.5">
        <input aria-label="اسم الرابط" {...FIELDS.createEntity.name} className="field py-2 font-semibold"
          value={name} autoComplete="off"
          onChange={(e) => { setName(e.target.value); setNameError(""); }} />
      </div>
      {nameError && <p role="alert" className="mt-1.5 text-sm font-medium text-red-500">{nameError}</p>}
      {existing ? (
        <p className="mt-2 flex items-center gap-2 text-sm">
          <span style={{ color: kindOf(existing.kind).color }}>
            <Glyph name={kindOf(existing.kind).icon} size={16} />
          </span>
          «{existing.name}» معروف أصلًا وينربط وحده بكل خواطرك.
        </p>
      ) : (
        <>
          <div className="mt-2.5"><KindPicker value={kind} onChange={setKind} /></div>
          <p className="silk mt-3">تصنيفه الأساسي — علّمه مرة وحدة ويتصنف وحده بعدها</p>
          <div className="mt-1.5">
            <CategoryPicker categories={categories} value={categoryId} onChange={setCategoryId}
              onCreateCategory={onCreateCategory} noneLabel="بعدين" />
          </div>
        </>
      )}
      <div className="mt-3 flex gap-2">
        {!existing && (
          <button type="button" disabled={busy} onClick={() => void submit()}
            className="key key-amber flex flex-1 items-center justify-center gap-2 px-4 py-2.5">
            <Glyph name="link" size={15} /> {busy ? "ينربط…" : "حوّله لرابط"}
          </button>
        )}
        <button type="button" className="key px-4 py-2.5" onClick={onDone}>
          {existing ? "تمام" : "إلغاء"}
        </button>
      </div>
    </div>
  );
}

/**
 * Free-text thought input with classification during writing.
 *
 * Typing @ or # opens an inline picker right under the box: pick someone
 * known, or add a new person/thing on the spot — kind, aliases, and the
 * home category it should auto-classify into (قهوة → مشروبات) are set
 * there, mid-sentence, no admin screens. The picked/added name lands in
 * the text as plain writing (no hashtag clutter); from then on plain
 * mentions link by themselves. Typed definitions still work too
 * (@شخص(بديل١، بديل٢), #شيء(بديل)), plain typing suggests
 * known names, and selecting any phrase offers to turn it into a link.
 */
function ThoughtInput({
  value, onChange, entities, categories, placeholder, ariaLabel, rows = 3,
  autoFocus = false, big = false, hint = false, fieldProps,
  onCreateEntity, onTeachCategory, onCreateCategory,
}: {
  value: string;
  onChange: (v: string) => void;
  entities: EntityWithCount[];
  categories: Category[];
  placeholder: string;
  ariaLabel: string;
  rows?: number;
  autoFocus?: boolean;
  big?: boolean;
  hint?: boolean;
  fieldProps?: Record<string, unknown>;
  onCreateEntity: Shared["createEntity"];
  onTeachCategory: Shared["teachCategory"];
  onCreateCategory: Shared["createCategory"];
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [cursor, setCursor] = useState(0);
  const [selection, setSelection] = useState("");
  const [converting, setConverting] = useState<string | null>(null);
  const [dismissedPicker, setDismissedPicker] = useState("");
  const [highlight, setHighlight] = useState<number | null>(null);
  const [addAliases, setAddAliases] = useState("");
  const [addKind, setAddKind] = useState<EntityKind>("thing");
  const [addCatId, setAddCatId] = useState<number | null>(null);
  const [addBusy, setAddBusy] = useState(false);
  const [pickedIds, setPickedIds] = useState<number[]>([]);
  const [teachDismissed, setTeachDismissed] = useState<number[]>([]);

  const catById = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);

  // What the @/# definitions typed in the draft will do on save, parsed
  // with the exact server logic; plain mentions come from the cleaned
  // text so alias parentheses don't count as mentions.
  const parsed = useMemo(
    () => parseMarkers(value, entities.flatMap((e) => [e.name, ...e.aliases])),
    [value, entities],
  );
  const previewDefs = useMemo(() => {
    const byKey = new Map<string, {
      marker: "@" | "#"; name: string; kind: EntityKind;
      aliases: string[]; existing: EntityWithCount | null;
    }>();
    for (const def of parsed.defs) {
      const norm = normalizeArabic(def.name);
      const existing = entities.find((e) =>
        normalizeArabic(e.name) === norm ||
        e.aliases.some((a) => normalizeArabic(a) === norm)) ?? null;
      const key = existing ? `id:${existing.id}` : norm;
      const prior = byKey.get(key);
      byKey.set(key, {
        marker: def.marker,
        name: existing?.name ?? def.name,
        kind: existing && (existing.kind === "place" || existing.kind === "work" ||
            existing.kind === "org" || (existing.kind === "topic" && def.kind === "thing"))
          ? existing.kind
          : def.kind,
        aliases: [...new Set([...(prior?.aliases ?? []), ...def.aliases])],
        existing,
      });
    }
    return [...byKey.values()];
  }, [parsed, entities]);

  const detected = useMemo(() => {
    const ids = new Set(mentionedEntityIds(parsed.text, entities));
    for (const d of previewDefs) if (d.existing) ids.delete(d.existing.id);
    return entities.filter((e) => ids.has(e.id));
  }, [parsed, previewDefs, entities]);

  // Typing @ or #: the marker and fragment right before the cursor.
  // Opens the moment the marker lands, fragment still empty.
  const markerContext = useMemo(() => {
    if (selection || converting !== null) return null;
    const before = value.slice(0, cursor);
    const at = Math.max(before.lastIndexOf("@"), before.lastIndexOf("#"));
    if (at === -1) return null;
    const frag = before.slice(at + 1);
    if (!/^[\p{L}\p{N}_-]*$/u.test(frag)) return null;
    const prev = before[at - 1];
    const boundary = (ch: string | undefined) =>
      ch === undefined || /[\s(\[{"'«“‘:;،؛؟!.…\-—]/u.test(ch);
    const beforeOk = boundary(prev) ||
      (prev !== undefined && "وفبل".includes(prev) && boundary(before[at - 2])) ||
      (prev === "ـ" && "لب".includes(before[at - 2] ?? "") && boundary(before[at - 3]));
    if (!beforeOk) return null;
    return { marker: before[at] as "@" | "#", at, frag };
  }, [value, cursor, selection, converting]);

  const pickerKey = markerContext ? `${markerContext.at}:${markerContext.marker}` : "";
  const pickerOpen = markerContext !== null && dismissedPicker !== pickerKey;

  // Fresh add-form each time a new @/# starts.
  const lastPickerKey = useRef("");
  useEffect(() => {
    if (pickerKey && pickerKey !== lastPickerKey.current) {
      lastPickerKey.current = pickerKey;
      setHighlight(null);
      setAddAliases("");
      setAddKind(markerContext?.marker === "@" ? "person" : "thing");
      setAddCatId(null);
    }
    if (!pickerKey) lastPickerKey.current = "";
  }, [pickerKey, markerContext?.marker]);

  const fragName = markerContext ? markerContext.frag.replace(/_/g, " ").trim() : "";
  const exactMatch = useMemo(() => {
    if (!fragName) return null;
    const norm = normalizeArabic(fragName);
    return entities.find((e) =>
      normalizeArabic(e.name) === norm ||
      e.aliases.some((a) => normalizeArabic(a) === norm)) ?? null;
  }, [fragName, entities]);

  const pickerMatches = useMemo(() => {
    if (!markerContext) return [];
    const fragNorm = normalizeArabic(fragName);
    const wantPerson = markerContext.marker === "@";
    const rank = (e: EntityWithCount) => ((e.kind === "person") === wantPerson ? 0 : 1);
    return entities
      .map((entity) => {
        const form = [entity.name, ...entity.aliases]
          .find((f) => {
            const n = normalizeArabic(f);
            // @قهوة finds القهوة too.
            return n.startsWith(fragNorm) ||
              (n.startsWith("ال") && n.slice(2).startsWith(fragNorm));
          });
        return form ? { entity, form } : null;
      })
      .filter((x): x is { entity: EntityWithCount; form: string } => x !== null)
      .sort((a, b) => rank(a.entity) - rank(b.entity) || b.entity.count - a.entity.count)
      .slice(0, 5);
  }, [markerContext, fragName, entities]);

  const showAdd = pickerOpen && fragName.length > 0 && !exactMatch;
  const rowCount = pickerMatches.length + (showAdd ? 1 : 0);
  const defaultHighlight = exactMatch || (pickerMatches.length > 0 && fragName.length >= 2)
    ? 0
    : pickerMatches.length;
  const activeRow = highlight !== null && highlight < rowCount ? highlight : defaultHighlight;

  // Plain-typing autocomplete: last 1–3 words before the cursor as a
  // normalized prefix of a known name or alias.
  const suggestions = useMemo(() => {
    if (selection || converting !== null || markerContext) return [];
    const before = value.slice(0, cursor);
    if (!before || /\s$/.test(before)) return [];
    const tailStart = Math.max(
      before.lastIndexOf("\n"), before.lastIndexOf("."), before.lastIndexOf("،"),
      before.lastIndexOf("؛"), before.lastIndexOf("؟"), before.lastIndexOf("!"),
    ) + 1;
    const tail = before.slice(tailStart);
    const tokens = [...tail.matchAll(/\S+/g)];
    for (let k = Math.min(3, tokens.length); k >= 1; k -= 1) {
      const first = tokens[tokens.length - k];
      if (!first || first.index === undefined) continue;
      const rawStart = tailStart + first.index;
      const rawFrag = normalizeArabic(value.slice(rawStart, cursor));
      const variants = [{ frag: rawFrag, fragStart: rawStart }];
      if (rawFrag.length >= 3 && "وفبلك".includes(rawFrag[0] ?? "")) {
        variants.push({ frag: rawFrag.slice(1), fragStart: rawStart + 1 });
      }
      for (const { frag, fragStart } of variants) {
        if (frag.length < 2) continue;
        const hits = entities.filter((e) =>
          [e.name, ...e.aliases].some((form) => {
            const n = normalizeArabic(form);
            return n.startsWith(frag) && n !== frag;
          }),
        );
        if (hits.length) {
          return hits
            .sort((a, b) => b.count - a.count)
            .slice(0, 5)
            .map((entity) => ({ entity, fragStart }));
        }
      }
    }
    return [];
  }, [value, cursor, selection, converting, markerContext, entities]);

  // Teach-once row: an entity picked/defined in this draft that has no
  // home category yet. One at a time, dismissible, never for plain
  // mentions (those would nag on every old name).
  const teachTarget = useMemo(() => {
    if (converting !== null || pickerOpen) return null;
    const candidates = [
      ...previewDefs.filter((d) => d.existing).map((d) => d.existing!),
      ...pickedIds
        .map((id) => entities.find((e) => e.id === id))
        .filter((e): e is EntityWithCount => e !== undefined),
    ];
    return candidates.find((e) =>
      e.categoryId === null && !teachDismissed.includes(e.id)) ?? null;
  }, [converting, pickerOpen, previewDefs, pickedIds, entities, teachDismissed]);

  const syncSelection = () => {
    const el = ref.current;
    if (!el) return;
    setCursor(el.selectionStart ?? 0);
    const sel = value.slice(el.selectionStart ?? 0, el.selectionEnd ?? 0).trim();
    setSelection(sel.length >= 1 && sel.length <= 80 && !sel.includes("\n") ? sel : "");
  };

  const replaceRange = (start: number, end: number, insert: string) => {
    const after = value.slice(end);
    const needsSpace = after.length > 0 && !/^[\s.,،؛؟!…:)\]]/.test(after);
    const text = needsSpace ? `${insert} ` : insert;
    onChange(`${value.slice(0, start)}${text}${after}`);
    const pos = start + text.length;
    requestAnimationFrame(() => {
      ref.current?.focus();
      ref.current?.setSelectionRange(pos, pos);
      setCursor(pos);
      setSelection("");
      setHighlight(null);
    });
  };

  const pickExisting = (entity: EntityWithCount) => {
    if (!markerContext) return;
    setPickedIds((ids) => (ids.includes(entity.id) ? ids : [...ids, entity.id]));
    // Plain name in the text — the link lives in the matching, not in a hashtag.
    replaceRange(markerContext.at, cursor, entity.name);
  };

  const addNew = async () => {
    if (!markerContext || !fragName || addBusy) return;
    setAddBusy(true);
    try {
      const aliases = addAliases.split(/[,،]/).map((a) => a.trim()).filter(Boolean);
      const kind = markerContext.marker === "@" ? "person" : addKind;
      const { id } = await onCreateEntity(fragName, kind, { aliases, categoryId: addCatId });
      setPickedIds((ids) => (ids.includes(id) ? ids : [...ids, id]));
      replaceRange(markerContext.at, cursor, fragName);
    } catch {
      // createEntity already surfaced the error as a notice.
    } finally {
      setAddBusy(false);
    }
  };

  const chooseRow = (row: number) => {
    const match = pickerMatches[row];
    if (match) pickExisting(match.entity);
    else if (showAdd && row === pickerMatches.length) void addNew();
  };

  return (
    <div>
      <div className="well px-3 py-1">
        <textarea
          ref={ref}
          {...fieldProps}
          aria-label={ariaLabel}
          className={`field resize-y py-2 leading-relaxed ${big ? "text-xl" : "text-lg"}`}
          placeholder={placeholder}
          rows={rows}
          value={value}
          autoFocus={autoFocus}
          autoComplete="off"
          onChange={(e) => {
            onChange(e.target.value);
            setCursor(e.target.selectionStart ?? 0);
            setSelection("");
            setHighlight(null);
          }}
          onSelect={syncSelection}
          onKeyDown={(e) => {
            if (pickerOpen && rowCount > 0) {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setHighlight((activeRow + 1) % rowCount);
                return;
              }
              if (e.key === "ArrowUp") {
                e.preventDefault();
                setHighlight((activeRow - 1 + rowCount) % rowCount);
                return;
              }
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                chooseRow(activeRow);
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                setDismissedPicker(pickerKey);
                return;
              }
            }
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
              const el = ref.current;
              const sel = el ? value.slice(el.selectionStart ?? 0, el.selectionEnd ?? 0).trim() : "";
              if (sel && sel.length <= 80 && !sel.includes("\n")) {
                e.preventDefault();
                setConverting(sel);
              }
            }
          }}
        />
      </div>

      {hint && !pickerOpen && (
        <p className="mt-1.5 text-xs leading-relaxed text-[var(--dim)]">
          <bdi className="mono">@</bdi> لشخص و<bdi className="mono">#</bdi> لشيء —
          يطلع لك منتقي بنفس اللحظة، تصنّف وتكمّل كتابة.
        </p>
      )}

      {pickerOpen && markerContext && (
        <div className="plate picker-in mt-2 p-2" role="listbox"
          aria-label={markerContext.marker === "@" ? "اختر شخصًا أو أضف جديدًا" : "اختر شيئًا أو أضف جديدًا"}>
          <p className="silk flex items-center gap-1.5 px-1.5 pb-1.5 pt-1">
            <span style={{ color: kindOf(markerContext.marker === "@" ? "person" : "thing").color }}>
              <Glyph name={markerContext.marker === "@" ? "user" : "box"} size={14} />
            </span>
            {markerContext.marker === "@" ? "شخص" : "شيء"}
            {fragName ? <> — <bdi>{markerContext.marker}{fragName}</bdi></> : " — اكتب الاسم، أو اختر من معروفينك"}
          </p>

          {pickerMatches.map(({ entity, form }, i) => {
            const kind = kindOf(entity.kind);
            const home = entity.categoryId !== null ? catById.get(entity.categoryId) : undefined;
            return (
              <button key={entity.id} type="button" role="option" aria-selected={activeRow === i}
                aria-label={`اختر ${entity.name}`}
                onMouseEnter={() => setHighlight(i)}
                onClick={() => pickExisting(entity)}
                className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-start ${
                  activeRow === i ? "bg-[var(--well)]" : ""}`}>
                <span style={{ color: kind.color }}><Glyph name={kind.icon} size={17} /></span>
                <span className="min-w-0 flex-1 truncate font-semibold">
                  {entity.name}
                  {form !== entity.name && <span className="silk"> · {form}</span>}
                </span>
                {home && (
                  <span className="flex items-center gap-1 text-sm text-[var(--dim)]">
                    <span style={{ color: home.color }}><Glyph name={catGlyph(home)} size={14} /></span>
                    {home.name}
                  </span>
                )}
                <span className="silk">{kind.label}</span>
                <span className="mono text-xs text-[var(--dim)]">{entity.count}</span>
              </button>
            );
          })}

          {showAdd && (
            <div className={`mt-1 rounded-lg px-2.5 py-2 ${
              activeRow === pickerMatches.length ? "bg-[var(--well)]" : ""}`}
              onMouseEnter={() => setHighlight(pickerMatches.length)}>
              <p className="flex items-center gap-2 font-semibold">
                <span className="text-[var(--accent)]"><Glyph name="plus" size={16} /></span>
                إضافة {markerContext.marker === "@" ? "شخص" : kindOf(addKind).label}:
                <span>«{fragName}»</span>
              </p>

              {markerContext.marker === "#" && (
                <div className="mt-2">
                  <KindPicker value={addKind} onChange={setAddKind} />
                </div>
              )}

              <div className="well mt-2 px-3 py-0.5">
                <input aria-label="أسماء بديلة" className="field py-1.5 text-sm"
                  placeholder="أسماء بديلة تنربط به (اختياري) — مثال: بديل١، بديل٢"
                  value={addAliases} autoComplete="off" maxLength={200}
                  onChange={(e) => setAddAliases(e.target.value)} />
              </div>

              <p className="silk mt-2.5">تصنيفه — علّمه مرة وحدة، وبعدها خواطره تتصنف وحدها</p>
              <div className="mt-1.5">
                <CategoryPicker categories={categories} value={addCatId} onChange={setAddCatId}
                  onCreateCategory={onCreateCategory} noneLabel="بعدين" />
              </div>

              <button type="button" disabled={addBusy} onClick={() => void addNew()}
                className="key key-amber mt-2.5 flex w-full items-center justify-center gap-2 px-4 py-2.5"
                aria-label={`أضف ${fragName} وكمّل كتابة`}>
                <Glyph name="check" size={15} />
                {addBusy ? "ينضاف…" : `أضف «${fragName}» وكمّل كتابة`}
              </button>
            </div>
          )}

          {pickerMatches.length === 0 && !showAdd && (
            <p className="px-2.5 py-2 text-sm text-[var(--dim)]">
              {fragName
                ? "ما فيه معروف بهالاسم."
                : `اكتب الاسم بعد ${markerContext.marker} وبيطلع لك زر الإضافة بتصنيفه.`}
            </p>
          )}
        </div>
      )}

      {suggestions.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5" role="group" aria-label="إكمال من روابطك المعروفة">
          <span className="silk">إكمال:</span>
          {suggestions.map(({ entity, fragStart }) => (
            <button key={entity.id} type="button"
              aria-label={`إكمال باسم ${entity.name}`}
              className="key flex items-center gap-1.5 px-2.5 py-1.5 text-sm"
              onClick={() => {
                setPickedIds((ids) => (ids.includes(entity.id) ? ids : [...ids, entity.id]));
                replaceRange(fragStart, cursor, entity.name);
              }}>
              <span style={{ color: kindOf(entity.kind).color }}>
                <Glyph name={kindOf(entity.kind).icon} size={14} />
              </span>
              <span className="font-semibold">{entity.name}</span>
              <span className="mono text-xs text-[var(--dim)]">{entity.count}</span>
            </button>
          ))}
        </div>
      )}

      {selection && converting === null && (
        <button type="button" onClick={() => setConverting(selection)}
          className="key mt-2 flex w-full items-center justify-center gap-2 px-4 py-2.5"
          aria-label={`حوّل «${selection}» إلى رابط`}>
          <Glyph name="link" size={15} className="text-[var(--accent)]" />
          حوّل «{selection}» لرابط
        </button>
      )}

      {converting !== null && (
        <ConvertPanel
          key={converting}
          initialName={converting}
          entities={entities}
          categories={categories}
          onCreate={onCreateEntity}
          onCreateCategory={onCreateCategory}
          onDone={() => { setConverting(null); setSelection(""); ref.current?.focus(); }}
        />
      )}

      {(previewDefs.length > 0 || detected.length > 0) && converting === null && !pickerOpen && (
        <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-[var(--dim)]">
          <span className="silk">بينربط بـ</span>
          {previewDefs.map((d) => (
            <span key={`${d.marker}${d.name}`} className="flex items-center gap-1 font-medium text-[var(--text)]">
              <span style={{ color: kindOf(d.kind).color }}>
                <Glyph name={kindOf(d.kind).icon} size={14} />
              </span>
              {d.name}
              {!d.existing && <span className="silk">جديد</span>}
              {d.aliases.length > 0 && <span className="text-[var(--dim)]">({d.aliases.join("، ")})</span>}
            </span>
          ))}
          {detected.map((e) => (
            <span key={e.id} className="flex items-center gap-1 font-medium text-[var(--text)]">
              <span style={{ color: kindOf(e.kind).color }}>
                <Glyph name={kindOf(e.kind).icon} size={14} />
              </span>
              {e.name}
            </span>
          ))}
        </p>
      )}

      {teachTarget && (
        <div className="well picker-in mt-2 px-3 py-2.5">
          <p className="flex flex-wrap items-center gap-1.5 text-sm">
            <span style={{ color: kindOf(teachTarget.kind).color }}>
              <Glyph name={kindOf(teachTarget.kind).icon} size={15} />
            </span>
            <span>
              علّم <b>«{teachTarget.name}»</b> تصنيفه مرة وحدة، وبعدها خواطره تتصنف وحدها:
            </span>
            <span className="flex-1" />
            <button type="button" className="silk px-1 py-0.5 underline"
              aria-label={`تخطَّ تعليم تصنيف ${teachTarget.name}`}
              onClick={() => setTeachDismissed((ids) => [...ids, teachTarget.id])}>
              تخطَّ
            </button>
          </p>
          <div className="mt-2">
            <CategoryPicker categories={categories} value={null} allowNone={false}
              onCreateCategory={onCreateCategory}
              onChange={(id) => { if (id !== null) onTeachCategory(teachTarget.id, id); }} />
          </div>
        </div>
      )}
    </div>
  );
}

/* ---------- app shell: write first, everything else behind the dock ---------- */

type View = "write" | "browse" | "links" | "manage";

export function App() {
  const queryClient = useQueryClient();
  const state = useQuery({ queryKey: ["state"], queryFn: () => api.getState({}) });
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["state"] });

  const [notice, setNotice] = useState<{ text: string; undo?: () => void } | null>(null);
  const onNotice = (text: string, undo?: () => void) => setNotice({ text, undo });
  const onError = (e: unknown) =>
    onNotice(e instanceof Error ? e.message : "صار خطأ، جرّب مرة ثانية");
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 8000);
    return () => clearTimeout(t);
  }, [notice]);

  const [view, setView] = useState<View>("write");
  const [brainOpen, setBrainOpen] = useState(false);
  const [openThoughtId, setOpenThoughtId] = useState<number | null>(null);
  const [openEntityId, setOpenEntityId] = useState<number | null>(null);

  const [draft, setDraft] = useState("");
  const [draftError, setDraftError] = useState("");
  const [catMode, setCatMode] = useState<"auto" | "set" | "none">("auto");
  const [composerCat, setComposerCat] = useState<number | null>(null);
  const [catRowOpen, setCatRowOpen] = useState(false);

  const data = state.data;
  const categories = useMemo(() => data?.categories ?? [], [data]);
  const thoughts = useMemo(() => data?.thoughts ?? [], [data]);
  const rawEntities = useMemo(() => data?.entities ?? [], [data]);
  const catById = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);

  // Which thoughts belong to each entity: name/alias mentioned in the
  // text, or attached by hand. Pure text matching, recomputed from rows.
  const entityThoughts = useMemo(() => {
    const map = new Map<number, Thought[]>();
    for (const t of thoughts) {
      const ids = new Set(mentionedEntityIds(t.text, rawEntities));
      for (const id of t.manualEntityIds) ids.add(id);
      for (const id of ids) {
        const list = map.get(id) ?? [];
        list.push(t);
        map.set(id, list);
      }
    }
    return map;
  }, [thoughts, rawEntities]);

  const entities = useMemo<EntityWithCount[]>(
    () => rawEntities
      .map((e) => ({ ...e, count: entityThoughts.get(e.id)?.length ?? 0 }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "ar")),
    [rawEntities, entityThoughts],
  );
  const entityById = useMemo(() => new Map(entities.map((e) => [e.id, e])), [entities]);
  const brainEntities = useMemo(
    () => entities.map((e) => ({
      ...e,
      thoughtIds: (entityThoughts.get(e.id) ?? []).map((t) => t.id),
    })),
    [entities, entityThoughts],
  );

  const createEntity: Shared["createEntity"] = async (name, kind, opts) => {
    try {
      const r = await api.createEntity({
        name, kind, aliases: opts?.aliases ?? [], categoryId: opts?.categoryId ?? null,
      });
      invalidate();
      const home = opts?.categoryId != null ? catById.get(opts.categoryId) : undefined;
      onNotice(r.existed
        ? `«${name}» معروف أصلًا وينربط وحده بكل خواطرك`
        : `انضاف «${name}» ${kindOf(kind).label}${home ? ` في «${home.name}»` : ""} — أي ذكر له ينربط به وحده`);
      return r;
    } catch (e) {
      onError(e);
      throw e;
    }
  };

  const teachCategory: Shared["teachCategory"] = (entityId, categoryId) => {
    const entity = entityById.get(entityId);
    const cat = categoryId !== null ? catById.get(categoryId) : undefined;
    api.updateEntity({ id: entityId, categoryId })
      .then(() => {
        invalidate();
        onNotice(cat
          ? `تعلّم: «${entity?.name ?? ""}» ← «${cat.name}»، وخواطره الجاية تتصنف وحدها`
          : `انمسح تصنيف «${entity?.name ?? ""}» الأساسي`);
      })
      .catch(onError);
  };

  const createCategory: Shared["createCategory"] = async (name) => {
    const color = COLORS[categories.length % COLORS.length] ?? "#ffb020";
    const { id } = await api.createCategory({ name, color, icon: null });
    invalidate();
    onNotice(`انضاف تصنيف «${name}»`);
    return id;
  };

  // While writing: which category would this draft land in by itself?
  // Same vote the server runs on save, so the line under the box never lies.
  const autoSuggestion = useMemo(() => {
    if (!draft.trim()) return null;
    const cleaned = parseMarkers(draft, entities.flatMap((e) => [e.name, ...e.aliases])).text;
    const involved = mentionedEntityIds(cleaned, entities);
    const votes = new Map<number, { count: number; firstAt: number; via: string }>();
    involved.forEach((id, at) => {
      const entity = entityById.get(id);
      if (!entity || entity.categoryId === null) return;
      const vote = votes.get(entity.categoryId);
      if (vote) vote.count += 1;
      else votes.set(entity.categoryId, { count: 1, firstAt: at, via: entity.name });
    });
    const winner = [...votes.entries()]
      .sort((a, b) => b[1].count - a[1].count || a[1].firstAt - b[1].firstAt)[0];
    if (!winner) return null;
    const cat = catById.get(winner[0]);
    return cat ? { cat, via: winner[1].via } : null;
  }, [draft, entities, entityById, catById]);

  const createThought = useMutation({
    mutationFn: () => api.createThought({
      text: draft.trim(),
      categoryId: catMode === "set" ? composerCat : null,
      autoCategory: catMode === "auto",
      entityIds: [],
    }),
    onSuccess: ({ id, defined, autoCategory }) => {
      const definedIds = new Set(defined.map((d) => d.id));
      const cleaned = parseMarkers(draft, entities.flatMap((e) => [e.name, ...e.aliases])).text;
      const linked = entities.filter((e) =>
        !definedIds.has(e.id) && mentionedEntityIds(cleaned, entities).includes(e.id));
      const autoCat = autoCategory ? catById.get(autoCategory.categoryId) : undefined;
      const parts = [
        autoCat && autoCategory ? `تصنّفت «${autoCat.name}» وحدها عشان ${autoCategory.via}` : null,
        definedNotice(defined),
        linked.length ? `انربطت بـ: ${linked.map((e) => e.name).join("، ")}` : null,
      ].filter(Boolean);
      setDraft("");
      setCatMode("auto");
      setComposerCat(null);
      setCatRowOpen(false);
      onNotice(
        parts.length ? `انحفظت الخاطرة · ${parts.join(" · ")}` : "انحفظت الخاطرة",
        () => {
          api.deleteThought({ id })
            .then(() => { invalidate(); onNotice("تراجعت عنها، انحذفت"); })
            .catch(onError);
        },
      );
      invalidate();
    },
    onError,
  });

  const submitComposer = (e: FormEvent) => {
    e.preventDefault();
    if (!draft.trim()) { setDraftError("اكتب الخاطرة أول، حتى لو سطر واحد"); return; }
    setDraftError("");
    createThought.mutate();
  };

  const openThought = openThoughtId !== null
    ? thoughts.find((t) => t.id === openThoughtId) ?? null : null;
  const openEntity = openEntityId !== null ? entityById.get(openEntityId) ?? null : null;

  const shared: Shared = {
    entities, categories, catById, onNotice, onError, invalidate,
    createEntity, teachCategory, createCategory,
  };

  const goView = (v: View) => { setOpenEntityId(null); setView(v); };

  if (brainOpen) {
    return (
      <div className="min-h-dvh-safe bg-[var(--bg)] text-[var(--text)]">
        <SafeAreaTopScrim backgroundColor="var(--bg)" />
        <BrainView
          thoughts={thoughts}
          categories={categories}
          entities={brainEntities}
          onClose={() => setBrainOpen(false)}
          onOpenThought={(id) => { setBrainOpen(false); setOpenEntityId(null); setOpenThoughtId(id); }}
          onOpenEntity={(id) => { setBrainOpen(false); setOpenEntityId(id); }}
        />
      </div>
    );
  }

  return (
    <div className="min-h-dvh-safe bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto w-full max-w-3xl px-3 pb-32 pt-3 sm:px-5">
        {openEntity ? (
          <EntityView
            key={openEntity.id}
            entity={openEntity}
            thoughts={entityThoughts.get(openEntity.id) ?? []}
            entityThoughts={entityThoughts}
            onBack={() => setOpenEntityId(null)}
            onEntity={setOpenEntityId}
            onOpenThought={setOpenThoughtId}
            {...shared}
          />
        ) : view === "write" ? (
          /* The opening screen: empty-feeling, the writing box is the hero. */
          <section aria-label="اكتب خاطرة" className="flex min-h-[calc(100dvh-11rem)] flex-col">
            <div className="flex items-center justify-end">
              <button type="button" onClick={() => goView("manage")}
                className="key px-2.5 py-2 text-[var(--dim)]" aria-label="الإدارة والإعدادات">
                <Glyph name="sliders" size={17} />
              </button>
            </div>

            <div className="flex flex-1 flex-col justify-center py-6">
              <form onSubmit={submitComposer} aria-label="فرّغ خاطرة جديدة">
                <div className="plate p-3 sm:p-4">
                  <ThoughtInput
                    value={draft}
                    onChange={(v) => { setDraft(v); setDraftError(""); }}
                    entities={entities}
                    categories={categories}
                    placeholder="وش يدور براسك؟"
                    ariaLabel="خاطرة جديدة"
                    rows={5}
                    big
                    hint
                    onCreateEntity={createEntity}
                    onTeachCategory={teachCategory}
                    onCreateCategory={createCategory}
                    fieldProps={FIELDS.createThought.text}
                  />
                  {draftError && (
                    <p role="alert" className="mt-2 text-sm font-medium text-red-500">{draftError}</p>
                  )}

                  {draft.trim() && (
                    <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
                      {catMode === "auto" && autoSuggestion ? (
                        <span className="flex items-center gap-1.5 text-[var(--dim)]">
                          <span style={{ color: autoSuggestion.cat.color }}>
                            <Glyph name={catGlyph(autoSuggestion.cat)} size={16} />
                          </span>
                          بتتصنف «{autoSuggestion.cat.name}» وحدها عشان {autoSuggestion.via}
                        </span>
                      ) : catMode === "set" && composerCat !== null && catById.get(composerCat) ? (
                        <span className="flex items-center gap-1.5 text-[var(--dim)]">
                          <span style={{ color: catById.get(composerCat)!.color }}>
                            <Glyph name={catGlyph(catById.get(composerCat)!)} size={16} />
                          </span>
                          تصنيفها «{catById.get(composerCat)!.name}»
                        </span>
                      ) : catMode === "none" ? (
                        <span className="flex items-center gap-1.5 text-[var(--dim)]">
                          <Glyph name="tag" size={15} /> بدون تصنيف
                        </span>
                      ) : (
                        <span className="flex items-center gap-1.5 text-[var(--dim)]">
                          <Glyph name="sparkles" size={15} /> التصنيف تلقائي
                        </span>
                      )}
                      <button type="button" aria-expanded={catRowOpen}
                        onClick={() => setCatRowOpen((v) => !v)}
                        className="silk px-1 py-0.5 underline">
                        {catRowOpen ? "سكّر" : "غيّر"}
                      </button>
                    </div>
                  )}

                  {catRowOpen && (
                    <div className="picker-in mt-2 flex flex-wrap items-center gap-1.5">
                      <button type="button" aria-pressed={catMode === "auto"}
                        onClick={() => { setCatMode("auto"); setComposerCat(null); }}
                        className={`key flex items-center gap-1.5 px-2.5 py-1.5 text-sm ${catMode === "auto" ? "key-on" : ""}`}>
                        <Glyph name="sparkles" size={15} className="text-[var(--accent)]" /> تلقائي
                      </button>
                      <CategoryPicker
                        categories={categories}
                        value={catMode === "set" ? composerCat : catMode === "none" ? null : -1}
                        onCreateCategory={createCategory}
                        onChange={(id) => {
                          if (id === null) { setCatMode("none"); setComposerCat(null); }
                          else { setCatMode("set"); setComposerCat(id); }
                        }}
                      />
                    </div>
                  )}

                  <button type="submit" disabled={createThought.isPending}
                    className="key key-amber mt-4 flex w-full items-center justify-center gap-2 px-4 py-3.5 text-lg">
                    <Glyph name="dump" size={19} />
                    {createThought.isPending ? "تنحفظ…" : "فرّغها"}
                  </button>
                </div>
              </form>

              {state.isPending && (
                <p className="mt-4 text-center text-sm text-[var(--dim)]">تتحمّل خواطرك…</p>
              )}
              {state.isError && (
                <p className="mt-4 text-center text-sm">
                  ما قدرت أقرأ خواطرك{" "}
                  <button type="button" className="key ms-1 px-3 py-1" onClick={() => state.refetch()}>
                    جرّب مرة ثانية
                  </button>
                </p>
              )}
              {data && thoughts.length > 0 && (
                <button type="button" onClick={() => goView("browse")}
                  className="mx-auto mt-5 flex items-center gap-1.5 px-2 py-1 text-sm text-[var(--dim)]"
                  aria-label={`تصفح خواطرك، ${thoughts.length} خاطرة`}>
                  <Glyph name="grid" size={15} />
                  خواطرك <span className="mono">{thoughts.length}</span>
                </button>
              )}
              {data && thoughts.length === 0 && (
                <p className="mx-auto mt-5 max-w-sm text-center text-sm leading-relaxed text-[var(--dim)]">
                  أول خاطرة تنكتب من فوق، مثل ما هي براسك.
                  عرّف الأسماء بـ<bdi> @ </bdi>و<bdi> # </bdi>أثناء الكتابة،
                  وبعدها كل ذكر لها ينربط وحده.
                </p>
              )}
            </div>
          </section>
        ) : view === "browse" ? (
          <BrowseView
            thoughts={thoughts}
            entities={entities}
            entityThoughts={entityThoughts}
            categories={categories}
            catById={catById}
            onEntity={setOpenEntityId}
            onOpenThought={setOpenThoughtId}
            onManage={() => goView("manage")}
            onNotice={onNotice}
            onError={onError}
            invalidate={invalidate}
          />
        ) : view === "links" ? (
          <LinksView
            entities={entities}
            catById={catById}
            onEntity={setOpenEntityId}
            onManage={() => goView("manage")}
          />
        ) : (
          <ManageView
            thoughts={thoughts}
            onEntity={setOpenEntityId}
            {...shared}
          />
        )}
      </main>

      {/* Dock: writing first, browsing and the brain one thumb-tap away. */}
      <nav aria-label="التنقل" className="fixed inset-x-0 bottom-0 z-30 pb-safe">
        <div className="mx-auto w-full max-w-3xl px-3 pb-3 sm:px-5">
          <div className="plate flex gap-1.5 p-1.5">
            {([
              ["write", "pen", "اكتب"],
              ["browse", "grid", "خواطري"],
              ["links", "link", "روابطي"],
            ] as const).map(([v, icon, label]) => (
              <button key={v} type="button" aria-pressed={view === v && !openEntity}
                onClick={() => goView(v)}
                className={`key flex flex-1 flex-col items-center gap-0.5 px-2 py-2 text-sm ${
                  view === v && !openEntity ? "key-on" : ""}`}>
                <Glyph name={icon} size={19} />
                {label}
              </button>
            ))}
            <button type="button" onClick={() => setBrainOpen(true)}
              className="key flex flex-1 flex-col items-center gap-0.5 px-2 py-2 text-sm"
              aria-label="افتح العقل ثلاثي الأبعاد">
              <span aria-hidden className="text-[19px] leading-none">🧠</span>
              العقل
            </button>
          </div>
        </div>
      </nav>

      {notice && (
        <div role="status" className="fixed inset-x-0 bottom-24 z-40 px-3 pb-safe sm:px-5">
          <p className="toast-in plate mx-auto flex w-full max-w-3xl items-center gap-2 px-3.5 py-2.5 text-sm font-medium">
            <Glyph name="check" size={16} className="text-[#4ade80]" />
            <span className="min-w-0 flex-1">{notice.text}</span>
            {notice.undo && (
              <button type="button" className="key px-2.5 py-1 text-xs"
                onClick={() => { notice.undo?.(); setNotice(null); }}>
                تراجع
              </button>
            )}
            <button type="button" className="key px-2.5 py-1 text-xs" aria-label="إخفاء التنبيه"
              onClick={() => setNotice(null)}>
              تمام
            </button>
          </p>
        </div>
      )}

      {openThought && (
        <ThoughtDetail key={openThought.id} thought={openThought}
          onClose={() => setOpenThoughtId(null)}
          onOpenThought={setOpenThoughtId}
          onEntity={(id) => { setOpenThoughtId(null); setOpenEntityId(id); }}
          {...shared} />
      )}
    </div>
  );
}

function ViewHeader({ title, onManage }: { title: string; onManage?: () => void }) {
  return (
    <div className="flex items-center justify-between gap-2 pb-1 pt-1">
      <h2 className="text-xl font-bold">{title}</h2>
      {onManage && (
        <button type="button" onClick={onManage}
          className="key px-2.5 py-2 text-[var(--dim)]" aria-label="الإدارة والإعدادات">
          <Glyph name="sliders" size={17} />
        </button>
      )}
    </div>
  );
}

/* ---------- browse: search, filter by category icon, the stream ---------- */

function BrowseView({
  thoughts, entities, entityThoughts, categories, catById,
  onEntity, onOpenThought, onManage, onNotice, onError, invalidate,
}: {
  thoughts: Thought[];
  entities: EntityWithCount[];
  entityThoughts: Map<number, Thought[]>;
  categories: Category[];
  catById: Map<number, Category>;
  onEntity: (id: number) => void;
  onOpenThought: (id: number) => void;
  onManage: () => void;
  onNotice: Shared["onNotice"];
  onError: Shared["onError"];
  invalidate: () => void;
}) {
  const [search, setSearch] = useState("");
  const [catFilter, setCatFilter] = useState<number | "all" | "none">("all");

  const visible = useMemo(() => {
    const q = normalizeArabic(search);
    return thoughts.filter((t) => {
      if (catFilter === "none" && t.categoryId !== null) return false;
      if (typeof catFilter === "number" && t.categoryId !== catFilter) return false;
      if (!q) return true;
      const linkedNames = entities
        .filter((e) => (entityThoughts.get(e.id) ?? []).some((x) => x.id === t.id))
        .flatMap((e) => [e.name, ...e.aliases]);
      const hay = normalizeArabic([
        t.text, ...linkedNames,
        ...t.roots.map((n) => n.text), ...t.branches.map((n) => n.text),
        t.categoryId !== null ? catById.get(t.categoryId)?.name ?? "" : "",
      ].join(" "));
      return hay.includes(q);
    });
  }, [thoughts, search, catFilter, entities, entityThoughts, catById]);

  return (
    <section aria-label="خواطرك">
      <ViewHeader title="خواطري" onManage={onManage} />
      <div className="well flex items-center gap-2 px-3 py-1">
        <Glyph name="search" size={16} className="text-[var(--dim)]" />
        <input aria-label="ابحث في خواطرك" className="field py-2"
          placeholder="ابحث بنص أو اسم أو تصنيف…"
          value={search} onChange={(e) => setSearch(e.target.value)} autoComplete="off" />
        {search && (
          <button type="button" aria-label="مسح البحث" className="key px-2 py-1" onClick={() => setSearch("")}>
            <Glyph name="x" size={14} />
          </button>
        )}
      </div>

      {categories.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="تصفية بالتصنيف">
          <button type="button" aria-pressed={catFilter === "all"} onClick={() => setCatFilter("all")}
            className={`key flex items-center gap-1.5 px-2.5 py-1.5 text-sm ${catFilter === "all" ? "key-on" : ""}`}>
            <Glyph name="grid" size={15} className="text-[var(--accent)]" /> الكل
            <span className="mono text-xs text-[var(--dim)]">{thoughts.length}</span>
          </button>
          {categories.map((c) => (
            <CatChip key={c.id} cat={c} selected={catFilter === c.id}
              count={thoughts.filter((t) => t.categoryId === c.id).length}
              onClick={() => setCatFilter(catFilter === c.id ? "all" : c.id)} />
          ))}
          {thoughts.some((t) => t.categoryId === null) && (
            <CatChip cat={null} selected={catFilter === "none"}
              count={thoughts.filter((t) => t.categoryId === null).length}
              onClick={() => setCatFilter(catFilter === "none" ? "all" : "none")} />
          )}
        </div>
      )}

      {thoughts.length === 0 ? (
        <div className="plate mt-4 p-6 text-center">
          <Glyph name="pen" size={22} className="mx-auto text-[var(--dim)]" />
          <p className="mt-2 font-semibold">ما كتبت شي بعد</p>
          <p className="mt-1 text-sm text-[var(--dim)]">أول خاطرة من تبويب «اكتب».</p>
        </div>
      ) : visible.length === 0 ? (
        <div className="plate mt-4 p-6 text-center">
          <p className="font-semibold">ما فيه شي يطابق</p>
          <p className="mt-1 text-sm text-[var(--dim)]">غيّر البحث أو التصنيف.</p>
          <button type="button" className="key mt-3 px-4 py-2"
            onClick={() => { setSearch(""); setCatFilter("all"); }}>
            صفِّ كل الفلاتر
          </button>
        </div>
      ) : (
        <div className="mt-4 grid gap-3 md:grid-cols-2">
          {visible.map((t) => (
            <ThoughtCard key={t.id} thought={t}
              cat={t.categoryId !== null ? catById.get(t.categoryId) ?? null : null}
              entities={entities}
              onEntity={onEntity}
              onOpen={() => onOpenThought(t.id)}
              onNotice={onNotice} onError={onError} invalidate={invalidate} />
          ))}
        </div>
      )}
    </section>
  );
}

/* ---------- links: everyone and everything, grouped by kind icon ---------- */

function LinksView({
  entities, catById, onEntity, onManage,
}: {
  entities: EntityWithCount[];
  catById: Map<number, Category>;
  onEntity: (id: number) => void;
  onManage: () => void;
}) {
  const [kindFilter, setKindFilter] = useState<EntityKind | "all">("all");
  const shown = entities.filter((e) => kindFilter === "all" || e.kind === kindFilter);

  return (
    <section aria-label="روابطك">
      <ViewHeader title="روابطي" onManage={onManage} />
      <p className="text-sm text-[var(--dim)]">
        كل اسم عرّفته. اضغط أي واحد يجيك كل ما كتبته عنه.
      </p>
      {entities.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="تصفية الروابط بالنوع">
          <button type="button" aria-pressed={kindFilter === "all"}
            onClick={() => setKindFilter("all")}
            className={`key px-2.5 py-1.5 text-sm ${kindFilter === "all" ? "key-on" : ""}`}>
            الكل <span className="mono text-xs text-[var(--dim)]">{entities.length}</span>
          </button>
          {KINDS.filter((k) => entities.some((e) => e.kind === k.value)).map((k) => (
            <button key={k.value} type="button" aria-pressed={kindFilter === k.value}
              onClick={() => setKindFilter(kindFilter === k.value ? "all" : k.value)}
              className={`key flex items-center gap-1.5 px-2.5 py-1.5 text-sm ${kindFilter === k.value ? "key-on" : ""}`}>
              <span style={{ color: k.color }}><Glyph name={k.icon} size={15} /></span>
              {k.label}
              <span className="mono text-xs text-[var(--dim)]">
                {entities.filter((e) => e.kind === k.value).length}
              </span>
            </button>
          ))}
        </div>
      )}

      {entities.length === 0 ? (
        <div className="plate mt-4 p-6 text-center">
          <Glyph name="link" size={22} className="mx-auto text-[var(--dim)]" />
          <p className="mt-2 font-semibold">ما عرّفت أسماء بعد</p>
          <p className="mx-auto mt-1 max-w-sm text-sm leading-relaxed text-[var(--dim)]">
            أثناء الكتابة حط <bdi className="mono">@</bdi> قبل اسم شخص
            أو <bdi className="mono">#</bdi> قبل شيء، وبيصير رابطًا من نفسه.
          </p>
        </div>
      ) : (
        <ul className="mt-4 space-y-2">
          {shown.map((e) => {
            const kind = kindOf(e.kind);
            const home = e.categoryId !== null ? catById.get(e.categoryId) : undefined;
            return (
              <li key={e.id}>
                <button type="button" onClick={() => onEntity(e.id)}
                  aria-label={`كل ما كتبته عن ${e.name}`}
                  className={`plate flex w-full items-center gap-3 p-3 text-start ${e.count === 0 ? "opacity-60" : ""}`}>
                  <span className="flex h-10 w-10 flex-none items-center justify-center rounded-full border border-[var(--border)]"
                    style={{
                      color: kind.color,
                      background: `color-mix(in srgb, ${kind.color} 12%, transparent)`,
                    }}>
                    <Glyph name={kind.icon} size={19} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold">{e.name}</span>
                    <span className="silk flex items-center gap-1.5">
                      {kind.label}
                      {e.aliases.length > 0 && <>· يُذكر بـ{e.aliases.join("، ")}</>}
                    </span>
                  </span>
                  {home && (
                    <span className="flex items-center gap-1 text-sm text-[var(--dim)]">
                      <span style={{ color: home.color }}><Glyph name={catGlyph(home)} size={15} /></span>
                      {home.name}
                    </span>
                  )}
                  <span className="mono text-sm text-[var(--dim)]">{e.count}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/* ---------- manage: the discreet back room (categories, icons, links) ---------- */

function ManageView({
  thoughts, onEntity,
  entities, categories, catById, onNotice, onError, invalidate, teachCategory,
}: {
  thoughts: Thought[];
  onEntity: (id: number) => void;
} & Shared) {
  return (
    <section aria-label="الإدارة">
      <ViewHeader title="الإدارة" />
      <dl className="lcd flex items-center justify-around px-4 py-3 text-center" dir="ltr">
        {([
          ["THOUGHTS", thoughts.length],
          ["LINKS", entities.length],
          ["CATEGORIES", categories.length],
          ["BRANCHES", thoughts.reduce((s, t) => s + t.branches.length, 0)],
        ] as const).map(([label, n]) => (
          <div key={label} className="flex flex-col leading-tight">
            <dd className="mono text-lg font-semibold">{String(n).padStart(2, "0")}</dd>
            <dt className="text-[9px] tracking-[0.18em] opacity-70">{label}</dt>
          </div>
        ))}
      </dl>

      <CategoriesAdmin categories={categories} thoughts={thoughts}
        onNotice={onNotice} onError={onError} invalidate={invalidate} />

      <h3 className="mt-7 flex items-center gap-2 font-semibold">
        <Glyph name="link" size={16} className="text-[var(--accent)]" /> الروابط وتصنيفاتها
      </h3>
      <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
        التصنيف الأساسي لكل رابط: علّمه مرة وحدة هنا أو أثناء الكتابة،
        وبعدها أي خاطرة تذكره تتصنف وحدها. الدمج والبدائل داخل صفحة كل رابط، تحت «إدارة».
      </p>
      {entities.length === 0 ? (
        <p className="well mt-3 px-3 py-3 text-center text-sm text-[var(--dim)]">
          ما فيه روابط بعد.
        </p>
      ) : (
        <ul className="mt-3 space-y-2">
          {entities.map((e) => {
            const kind = kindOf(e.kind);
            const home = e.categoryId !== null ? catById.get(e.categoryId) : undefined;
            return (
              <li key={e.id} className="plate p-3">
                <div className="flex items-center gap-2.5">
                  <span style={{ color: kind.color }}><Glyph name={kind.icon} size={18} /></span>
                  <button type="button" onClick={() => onEntity(e.id)}
                    aria-label={`افتح صفحة ${e.name}`}
                    className="min-w-0 flex-1 truncate text-start font-semibold">
                    {e.name}
                  </button>
                  <span className="silk">{kind.label}</span>
                  <span className="mono text-xs text-[var(--dim)]">{e.count}</span>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <span className="silk">تصنيفه:</span>
                  {home ? (
                    <>
                      <span className="flex items-center gap-1 text-sm font-medium">
                        <span style={{ color: home.color }}><Glyph name={catGlyph(home)} size={15} /></span>
                        {home.name}
                      </span>
                      <button type="button" className="silk px-1 py-0.5 underline"
                        aria-label={`امسح تصنيف ${e.name} الأساسي`}
                        onClick={() => teachCategory(e.id, null)}>
                        امسحه
                      </button>
                    </>
                  ) : (
                    <CategoryPicker categories={categories} value={null} allowNone={false}
                      onChange={(id) => { if (id !== null) teachCategory(e.id, id); }} />
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function CategoriesAdmin({
  categories, thoughts, onNotice, onError, invalidate,
}: {
  categories: Category[];
  thoughts: Thought[];
  onNotice: Shared["onNotice"];
  onError: Shared["onError"];
  invalidate: () => void;
}) {
  const [name, setName] = useState("");
  const [icon, setIcon] = useState<CategoryIcon | null>(null);
  const [color, setColor] = useState<LampColor>("#ffb020");
  const [editingId, setEditingId] = useState<number | null>(null);
  const [nameError, setNameError] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);

  const save = useMutation({
    mutationFn: async () =>
      editingId !== null
        ? await api.updateCategory({ id: editingId, name: name.trim(), color, icon })
        : await api.createCategory({ name: name.trim(), color, icon }),
    onSuccess: () => {
      onNotice(editingId !== null ? "تعدّل التصنيف" : "انضاف التصنيف");
      setName(""); setIcon(null); setEditingId(null); invalidate();
    },
    onError,
  });
  const remove = useMutation({
    mutationFn: (id: number) => api.deleteCategory({ id }),
    onSuccess: () => {
      onNotice("انحذف التصنيف، وخواطره باقية بدون تصنيف");
      setConfirmDeleteId(null); invalidate();
    },
    onError,
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) { setNameError("اكتب اسم التصنيف"); return; }
    setNameError("");
    save.mutate();
  };

  const shownIcon = icon ?? (name.trim() ? categoryIcon(name.trim(), null) : "tag");

  return (
    <>
      <h3 className="mt-7 flex items-center gap-2 font-semibold">
        <Glyph name="folder" size={16} className="text-[var(--accent)]" /> التصنيفات وأيقوناتها
      </h3>
      <form onSubmit={submit} className="plate mt-3 p-3 sm:p-4">
        <label htmlFor="cat-name" className="silk">
          {editingId !== null ? "تعديل تصنيف" : "تصنيف جديد"}
        </label>
        <div className="well mt-1.5 px-3 py-0.5">
          <input id="cat-name" {...FIELDS.createCategory.name} className="field py-2"
            placeholder="اسم التصنيف… مثال: طعام" value={name} autoComplete="off"
            onChange={(e) => { setName(e.target.value); setNameError(""); }} />
        </div>
        {nameError && <p role="alert" className="mt-1.5 text-sm font-medium text-red-500">{nameError}</p>}

        <p className="silk mt-3">
          الأيقونة — {CATEGORY_ICON_LABELS[shownIcon]}
          {icon === null && name.trim() ? " (مخمّنة من الاسم)" : ""}
        </p>
        <div className="mt-2 flex flex-wrap gap-1.5" role="radiogroup" aria-label="أيقونة التصنيف">
          {CATEGORY_ICONS.map((key) => (
            <button key={key} type="button" role="radio" aria-checked={shownIcon === key}
              aria-label={`أيقونة ${CATEGORY_ICON_LABELS[key]}`}
              onClick={() => setIcon(key)}
              className={`key flex h-10 w-10 items-center justify-center ${shownIcon === key ? "key-on text-[var(--accent)]" : ""}`}>
              <Glyph name={key} size={19} />
            </button>
          ))}
        </div>

        <p className="silk mt-3">لونه في العقل</p>
        <div className="mt-2 flex flex-wrap gap-2" role="radiogroup" aria-label="لون التصنيف في العقل">
          {COLORS.map((c) => (
            <button key={c} type="button" role="radio" aria-checked={color === c}
              aria-label={`لون ${c}`} onClick={() => setColor(c)}
              className={`key flex h-9 w-9 items-center justify-center ${color === c ? "key-on" : ""}`}>
              <span aria-hidden className="h-3.5 w-3.5 rounded-full"
                style={{ background: c, boxShadow: `0 0 6px ${c}` }} />
            </button>
          ))}
        </div>

        <div className="mt-4 flex gap-2">
          <button type="submit" disabled={save.isPending} className="key key-amber flex-1 px-4 py-2.5">
            {editingId !== null ? "حفظ التعديل" : "أضف التصنيف"}
          </button>
          {editingId !== null && (
            <button type="button" className="key px-4 py-2.5"
              onClick={() => { setEditingId(null); setName(""); setIcon(null); }}>إلغاء</button>
          )}
        </div>
      </form>

      <ul className="mt-3 space-y-2">
        {categories.map((c) => {
          const n = thoughts.filter((t) => t.categoryId === c.id).length;
          if (confirmDeleteId === c.id) {
            return (
              <li key={c.id} className="plate flex flex-wrap items-center gap-2 p-3">
                <span className="flex-1 text-sm">
                  ينحذف «{c.name}»؟ خواطره ({n}) تبقى بدون تصنيف.
                </span>
                <button type="button" disabled={remove.isPending} className="key key-amber px-3 py-1.5 text-sm"
                  onClick={() => remove.mutate(c.id)}>إيه، احذف</button>
                <button type="button" className="key px-3 py-1.5 text-sm"
                  onClick={() => setConfirmDeleteId(null)}>لا</button>
              </li>
            );
          }
          return (
            <li key={c.id} className="plate flex items-center gap-2.5 p-2.5 ps-3">
              <span style={{ color: c.color }}><Glyph name={catGlyph(c)} size={19} /></span>
              <span className="min-w-0 flex-1 truncate font-medium">{c.name}</span>
              <span className="mono text-xs text-[var(--dim)]">{n}</span>
              <button type="button" aria-label={`عدّل تصنيف ${c.name}`} className="key px-2 py-1.5"
                onClick={() => {
                  setEditingId(c.id); setName(c.name);
                  setIcon(c.icon && (CATEGORY_ICONS as readonly string[]).includes(c.icon)
                    ? (c.icon as CategoryIcon) : null);
                  setColor((COLORS as readonly string[]).includes(c.color)
                    ? (c.color as LampColor) : "#ffb020");
                }}>
                <Glyph name="pen" size={13} />
              </button>
              <button type="button" aria-label={`احذف تصنيف ${c.name}`} className="key px-2 py-1.5 text-red-500"
                onClick={() => setConfirmDeleteId(c.id)}>
                <Glyph name="trash" size={13} />
              </button>
            </li>
          );
        })}
        {categories.length === 0 && (
          <li className="well px-3 py-3 text-center text-sm text-[var(--dim)]">
            ما عندك تصنيفات بعد. أضف أول واحد من فوق، أو أثناء الكتابة.
          </li>
        )}
      </ul>
    </>
  );
}

/* ---------- thought card ---------- */

function ThoughtCard({
  thought, cat, entities, onEntity, onOpen, onNotice, onError, invalidate,
}: {
  thought: Thought;
  cat: Category | null;
  entities: EntityWithCount[];
  onEntity: (id: number) => void;
  onOpen: () => void;
  onNotice: Shared["onNotice"];
  onError: Shared["onError"];
  invalidate: () => void;
}) {
  const pin = useMutation({
    mutationFn: () => api.updateThought({ id: thought.id, pinned: !thought.pinned }),
    onSuccess: () => { onNotice(thought.pinned ? "انفك التثبيت" : "تثبّتت فوق"); invalidate(); },
    onError,
  });
  const manual = entities.filter((e) => thought.manualEntityIds.includes(e.id));
  return (
    <article className="plate relative flex flex-col p-4">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-sm text-[var(--dim)]">
          <span style={{ color: cat?.color ?? "var(--dim)" }}>
            <Glyph name={cat ? catGlyph(cat) : "tag"} size={15} />
          </span>
          <span className="font-medium">{cat?.name ?? "بدون تصنيف"}</span>
          <span className="silk">· {fmtDateTime(thought.createdAt)}</span>
        </span>
        <button type="button" aria-label={thought.pinned ? "فك تثبيت الخاطرة" : "تثبيت الخاطرة"}
          aria-pressed={thought.pinned} disabled={pin.isPending}
          className={`key px-2 py-1.5 ${thought.pinned ? "key-on text-[var(--accent)]" : "text-[var(--dim)]"}`}
          onClick={() => pin.mutate()}>
          <Glyph name="pin" size={15} />
        </button>
      </div>

      <p className="mt-2.5 flex-1 text-lg leading-relaxed">
        <LinkedText text={thought.text} entities={entities} onEntity={onEntity} />
      </p>

      {manual.length > 0 && (
        <p className="mt-2 flex flex-wrap items-center gap-1.5 text-sm">
          <span className="silk">عن:</span>
          {manual.map((e) => (
            <button key={e.id} type="button" className="entity-link"
              style={{ ["--link" as string]: kindOf(e.kind).color }}
              aria-label={`كل ما كتبته عن ${e.name}`}
              onClick={() => onEntity(e.id)}>
              {e.name}
            </button>
          ))}
        </p>
      )}

      <div className="mt-3 flex items-center justify-between gap-2 border-t border-[var(--border)] pt-3">
        <span className="flex items-center gap-3.5 text-sm text-[var(--dim)]">
          <span className="flex items-center gap-1.5">
            <Glyph name="sprout" size={15} className={thought.roots.length ? "text-[#ffb020]" : ""} />
            أصول <span className="mono">{thought.roots.length}</span>
          </span>
          <span className="flex items-center gap-1.5">
            <Glyph name="branch" size={15} className={thought.branches.length ? "text-[#4ade80]" : ""} />
            فروع <span className="mono">{thought.branches.length}</span>
          </span>
        </span>
        <button type="button" onClick={onOpen} className="key px-3 py-1.5 text-sm"
          aria-label={`افتح خاطرة: ${thought.text.slice(0, 40)}`}>
          افتحها
        </button>
      </div>
    </article>
  );
}

/* ---------- entity page: everything written about one name ---------- */

function EntityView({
  entity, thoughts, entityThoughts, onBack, onEntity, onOpenThought,
  entities, categories, catById, onNotice, onError, invalidate,
  createEntity, teachCategory, createCategory,
}: {
  entity: EntityWithCount;
  thoughts: Thought[];
  entityThoughts: Map<number, Thought[]>;
  onBack: () => void;
  onEntity: (id: number) => void;
  onOpenThought: (id: number) => void;
} & Shared) {
  const kind = kindOf(entity.kind);
  const home = entity.categoryId !== null ? catById.get(entity.categoryId) : undefined;
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(entity.name);
  const [editKind, setEditKind] = useState<EntityKind>(entity.kind);
  const [nameError, setNameError] = useState("");
  const [aliasDraft, setAliasDraft] = useState("");
  const [aliasError, setAliasError] = useState("");
  const [mergeTarget, setMergeTarget] = useState<number | null>(null);
  const [confirmMerge, setConfirmMerge] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [draft, setDraft] = useState("");
  const [draftError, setDraftError] = useState("");

  const update = useMutation({
    mutationFn: (patch: Parameters<typeof api.updateEntity>[0]) => api.updateEntity(patch),
    onSuccess: () => { invalidate(); },
    onError,
  });
  const remove = useMutation({
    mutationFn: () => api.deleteEntity({ id: entity.id }),
    onSuccess: () => { onNotice(`انحذف رابط «${entity.name}»، والخواطر باقية`); invalidate(); onBack(); },
    onError,
  });
  const merge = useMutation({
    mutationFn: (targetId: number) => api.mergeEntities({ sourceId: entity.id, targetId }),
    onSuccess: (_r, targetId) => {
      const target = entities.find((e) => e.id === targetId);
      onNotice(`اندمج «${entity.name}» في «${target?.name ?? ""}» وصار اسمًا بديلًا له`);
      invalidate();
      onEntity(targetId);
    },
    onError,
  });
  const addThought = useMutation({
    mutationFn: () => api.createThought({
      text: draft.trim(),
      categoryId: null,
      autoCategory: true,
      // Attach by hand only when the name itself isn't in the text.
      entityIds: mentionedEntityIds(draft, entities).includes(entity.id) ? [] : [entity.id],
    }),
    onSuccess: ({ defined, autoCategory }) => {
      setDraft("");
      const autoCat = autoCategory ? catById.get(autoCategory.categoryId) : undefined;
      const parts = [
        autoCat ? `تصنّفت «${autoCat.name}» وحدها` : null,
        definedNotice(defined),
      ].filter(Boolean);
      onNotice(`انحفظت وانربطت بـ«${entity.name}»${parts.length ? ` · ${parts.join(" · ")}` : ""}`);
      invalidate();
    },
    onError,
  });

  const coOccurring = useMemo(() => {
    const mine = new Set(thoughts.map((t) => t.id));
    return entities
      .filter((e) => e.id !== entity.id)
      .map((e) => ({
        entity: e,
        shared: (entityThoughts.get(e.id) ?? []).filter((t) => mine.has(t.id)).length,
      }))
      .filter((x) => x.shared > 0)
      .sort((a, b) => b.shared - a.shared);
  }, [entities, entityThoughts, thoughts, entity.id]);

  const dates = thoughts.map((t) => t.createdAt).sort();
  const firstDate = dates[0];
  const lastDate = dates[dates.length - 1];

  const saveEdit = () => {
    if (!name.trim()) { setNameError("الاسم ما يصير فاضي"); return; }
    setNameError("");
    update.mutate(
      { id: entity.id, name: name.trim(), kind: editKind },
      { onSuccess: () => { setEditing(false); onNotice("تعدّل الرابط"); } },
    );
  };

  const addAlias = () => {
    const alias = aliasDraft.trim();
    if (!alias) { setAliasError("اكتب الاسم البديل أول"); return; }
    if (normalizeArabic(alias) === normalizeArabic(entity.name) ||
        entity.aliases.some((a) => normalizeArabic(a) === normalizeArabic(alias))) {
      setAliasError("هذا الاسم مربوط به أصلًا");
      return;
    }
    setAliasError("");
    update.mutate(
      { id: entity.id, aliases: [...entity.aliases, alias] },
      { onSuccess: () => { setAliasDraft(""); onNotice(`صار «${alias}» يرتبط بـ«${entity.name}»`); } },
    );
  };

  return (
    <section aria-label={`كل ما كتبته عن ${entity.name}`}>
      <button type="button" onClick={onBack} className="key flex items-center gap-1.5 px-3 py-2 text-sm">
        <Glyph name="back" size={14} /> رجوع
      </button>

      <div className="plate mt-3 p-4 sm:p-5">
        <div className="flex flex-wrap items-center gap-3">
          <span className="flex h-12 w-12 flex-none items-center justify-center rounded-full border border-[var(--border)]"
            style={{
              color: kind.color,
              background: `color-mix(in srgb, ${kind.color} 12%, transparent)`,
            }}>
            <Glyph name={kind.icon} size={24} />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="break-words text-2xl font-bold leading-tight">{entity.name}</h2>
            <p className="silk mt-0.5">
              {kind.label} · {entity.count} {entity.count === 1 ? "خاطرة" : "خواطر"}
              {firstDate && lastDate && fmtDate(firstDate) !== fmtDate(lastDate)
                ? ` · من ${fmtDate(firstDate)} إلى ${fmtDate(lastDate)}`
                : firstDate ? ` · ${fmtDate(firstDate)}` : ""}
            </p>
          </div>
          <button type="button" className="key flex items-center gap-1.5 px-3 py-2 text-sm text-[var(--dim)]"
            aria-expanded={editing} aria-label={`إدارة رابط ${entity.name}`}
            onClick={() => { setName(entity.name); setEditKind(entity.kind); setEditing((v) => !v); }}>
            <Glyph name="sliders" size={14} /> إدارة
          </button>
        </div>

        {entity.aliases.length > 0 && (
          <p className="mt-3 text-sm text-[var(--dim)]">
            يُذكر أيضًا بـ: <span className="font-medium text-[var(--text)]">{entity.aliases.join("، ")}</span>
          </p>
        )}

        {home ? (
          <p className="mt-2 flex items-center gap-1.5 text-sm text-[var(--dim)]">
            <span style={{ color: home.color }}><Glyph name={catGlyph(home)} size={16} /></span>
            تصنيفه الأساسي «{home.name}» — خواطره تتصنف هناك وحدها
          </p>
        ) : (
          <div className="well mt-3 px-3 py-2.5">
            <p className="text-sm">
              علّم <b>«{entity.name}»</b> تصنيفه مرة وحدة، وبعدها خواطره تتصنف وحدها:
            </p>
            <div className="mt-2">
              <CategoryPicker categories={categories} value={null} allowNone={false}
                onCreateCategory={createCategory}
                onChange={(id) => { if (id !== null) teachCategory(entity.id, id); }} />
            </div>
          </div>
        )}

        {editing && (
          <div className="mt-4 border-t border-[var(--border)] pt-4">
            <label htmlFor="entity-name" className="silk">الاسم</label>
            <div className="well mt-1.5 px-3 py-0.5">
              <input id="entity-name" {...FIELDS.createEntity.name} className="field py-2 font-semibold"
                value={name} autoComplete="off"
                onChange={(e) => { setName(e.target.value); setNameError(""); }} />
            </div>
            {nameError && <p role="alert" className="mt-1.5 text-sm font-medium text-red-500">{nameError}</p>}
            <p className="silk mt-3">النوع</p>
            <div className="mt-1.5"><KindPicker value={editKind} onChange={setEditKind} /></div>
            <div className="mt-3 flex gap-2">
              <button type="button" disabled={update.isPending} onClick={saveEdit}
                className="key key-amber flex-1 px-4 py-2.5">حفظ</button>
              <button type="button" className="key px-4 py-2.5" onClick={() => setEditing(false)}>إلغاء</button>
            </div>

            <p className="silk mt-5">التصنيف الأساسي</p>
            <div className="mt-1.5">
              <CategoryPicker categories={categories} value={entity.categoryId}
                onCreateCategory={createCategory}
                onChange={(id) => teachCategory(entity.id, id)} />
            </div>

            <label htmlFor="entity-alias" className="silk mt-5 block">
              اسم بديل — صيغة ثانية تذكره بها وتنربط به وحده
            </label>
            {entity.aliases.length > 0 && (
              <p className="mt-2 flex flex-wrap gap-1.5">
                {entity.aliases.map((alias) => (
                  <span key={alias} className="key key-on flex items-center gap-1 px-2 py-1 text-sm">
                    {alias}
                    <button type="button" aria-label={`احذف الاسم البديل ${alias}`}
                      className="px-0.5 text-[var(--dim)]"
                      onClick={() => update.mutate({ id: entity.id, aliases: entity.aliases.filter((a) => a !== alias) })}>
                      <Glyph name="x" size={12} />
                    </button>
                  </span>
                ))}
              </p>
            )}
            <div className="mt-1.5 flex gap-2">
              <div className="well flex-1 px-3 py-0.5">
                <input id="entity-alias" className="field py-2" placeholder="مثال: دون، أبو فلان، لقب…"
                  value={aliasDraft} autoComplete="off" maxLength={80}
                  onChange={(e) => { setAliasDraft(e.target.value); setAliasError(""); }}
                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addAlias(); } }} />
              </div>
              <button type="button" disabled={update.isPending} onClick={addAlias}
                className="key flex items-center gap-1 px-3 py-2 text-sm">
                <Glyph name="plus" size={14} /> أضف
              </button>
            </div>
            {aliasError && <p role="alert" className="mt-1.5 text-sm font-medium text-red-500">{aliasError}</p>}

            {entities.length > 1 && (
              <>
                <label htmlFor="entity-merge" className="silk mt-5 block">
                  دمج — لو هذا نفس رابط ثاني بصيغة مختلفة
                </label>
                <div className="mt-1.5 flex flex-wrap gap-2">
                  <div className="well min-w-40 flex-1 px-2 py-0.5">
                    <select id="entity-merge" aria-label="ادمج في رابط"
                      className="field py-2" value={mergeTarget ?? ""}
                      onChange={(e) => { setMergeTarget(e.target.value ? Number(e.target.value) : null); setConfirmMerge(false); }}>
                      <option value="">اختر الرابط الثاني…</option>
                      {entities.filter((e) => e.id !== entity.id).map((e) => (
                        <option key={e.id} value={e.id}>{e.name} ({kindOf(e.kind).label})</option>
                      ))}
                    </select>
                  </div>
                  {mergeTarget !== null && !confirmMerge && (
                    <button type="button" className="key px-3 py-2 text-sm" onClick={() => setConfirmMerge(true)}>
                      ادمج
                    </button>
                  )}
                  {mergeTarget !== null && confirmMerge && (
                    <>
                      <span className="flex items-center text-sm font-medium">
                        يصير «{entity.name}» اسمًا بديلًا لـ«{entities.find((e) => e.id === mergeTarget)?.name}»؟
                      </span>
                      <button type="button" disabled={merge.isPending} className="key key-amber px-3 py-2 text-sm"
                        onClick={() => merge.mutate(mergeTarget)}>إيه، ادمج</button>
                      <button type="button" className="key px-3 py-2 text-sm" onClick={() => setConfirmMerge(false)}>لا</button>
                    </>
                  )}
                </div>
              </>
            )}

            <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-[var(--border)] pt-4">
              {confirmDelete ? (
                <>
                  <span className="text-sm font-medium">ينحذف الرابط؟ الخواطر تبقى، بس الاسم ما عاد ينضغط.</span>
                  <button type="button" disabled={remove.isPending} className="key key-amber px-3 py-2 text-sm"
                    onClick={() => remove.mutate()}>إيه، احذف الرابط</button>
                  <button type="button" className="key px-3 py-2 text-sm" onClick={() => setConfirmDelete(false)}>لا</button>
                </>
              ) : (
                <button type="button" className="key flex items-center gap-2 px-3 py-2 text-sm text-red-500"
                  onClick={() => setConfirmDelete(true)}>
                  <Glyph name="trash" size={14} /> حذف الرابط
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {coOccurring.length > 0 && (
        <div className="mt-4">
          <p className="silk">يظهر معه في خواطرك</p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {coOccurring.map(({ entity: other, shared }) => (
              <button key={other.id} type="button" onClick={() => onEntity(other.id)}
                aria-label={`كل ما كتبته عن ${other.name}`}
                className="key flex items-center gap-1.5 px-2.5 py-1.5 text-sm">
                <span style={{ color: kindOf(other.kind).color }}>
                  <Glyph name={kindOf(other.kind).icon} size={15} />
                </span>
                <span className="font-semibold">{other.name}</span>
                <span className="silk">معه ×{shared}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      <form
        className="plate mt-4 p-3 sm:p-4"
        aria-label={`خاطرة جديدة عن ${entity.name}`}
        onSubmit={(e) => {
          e.preventDefault();
          if (!draft.trim()) { setDraftError("اكتب الخاطرة أول"); return; }
          setDraftError("");
          addThought.mutate();
        }}
      >
        <label className="silk">خاطرة جديدة عن {entity.name}</label>
        <div className="mt-2">
          <ThoughtInput
            value={draft}
            onChange={(v) => { setDraft(v); setDraftError(""); }}
            entities={entities}
            categories={categories}
            placeholder={`وش عندك عن ${entity.name}؟`}
            ariaLabel={`خاطرة جديدة عن ${entity.name}`}
            rows={2}
            onCreateEntity={createEntity}
            onTeachCategory={teachCategory}
            onCreateCategory={createCategory}
            fieldProps={FIELDS.createThought.text}
          />
        </div>
        {draftError && <p role="alert" className="mt-2 text-sm font-medium text-red-500">{draftError}</p>}
        <button type="submit" disabled={addThought.isPending}
          className="key key-amber mt-3 flex w-full items-center justify-center gap-2 px-4 py-2.5">
          <Glyph name="dump" size={16} />
          {addThought.isPending ? "تنحفظ…" : "فرّغها"}
        </button>
      </form>

      <section aria-label={`خواطر عن ${entity.name}`} className="mt-5">
        {thoughts.length === 0 ? (
          <div className="plate p-6 text-center">
            <p className="font-semibold">ما فيه خواطر تذكر «{entity.name}» بعد</p>
            <p className="mt-1 text-sm text-[var(--dim)]">
              اكتب خاطرة فوق، أو اذكر الاسم بأي خاطرة وتنربط هنا وحدها.
            </p>
          </div>
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {thoughts.map((t) => (
              <ThoughtCard key={t.id} thought={t}
                cat={t.categoryId !== null ? catById.get(t.categoryId) ?? null : null}
                entities={entities}
                onEntity={onEntity}
                onOpen={() => onOpenThought(t.id)}
                onNotice={onNotice} onError={onError} invalidate={invalidate} />
            ))}
          </div>
        )}
      </section>
    </section>
  );
}

/* ---------- thought detail sheet: text, links, category, roots & branches ---------- */

function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/55 sm:items-center sm:p-4"
      role="dialog" aria-modal="true" aria-label={title} onClick={onClose}>
      <div className="sheet-in plate max-h-[92dvh] w-full max-w-2xl overflow-y-auto rounded-b-none p-4 pb-safe sm:rounded-b-[var(--radius)] sm:p-5"
        onClick={(e) => e.stopPropagation()}>
        <div className="mb-3 flex items-center justify-between gap-2">
          <span className="silk flex items-center gap-2">
            <Glyph name="lightbulb" size={15} className="text-[var(--accent)]" />
            {title}
          </span>
          <button type="button" aria-label="إغلاق" className="key px-2.5 py-1.5" onClick={onClose}>
            <Glyph name="x" size={15} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

function ThoughtDetail({
  thought, onClose, onOpenThought, onEntity,
  entities, categories, onNotice, onError, invalidate,
  createEntity, teachCategory, createCategory,
}: {
  thought: Thought;
  onClose: () => void;
  onOpenThought: (id: number) => void;
  onEntity: (id: number) => void;
} & Shared) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(thought.text);
  const [textError, setTextError] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [copied, setCopied] = useState(false);
  const [selected, setSelected] = useState("");
  const [converting, setConverting] = useState<string | null>(null);
  const [attachQuery, setAttachQuery] = useState("");
  const [attachKind, setAttachKind] = useState<EntityKind>("person");
  const [attachBusy, setAttachBusy] = useState(false);
  const readRef = useRef<HTMLDivElement>(null);

  const update = useMutation({
    mutationFn: (patch: Parameters<typeof api.updateThought>[0]) => api.updateThought(patch),
    onSuccess: invalidate,
    onError,
  });
  const remove = useMutation({
    mutationFn: () => api.deleteThought({ id: thought.id }),
    onSuccess: () => { onNotice("انحذفت الخاطرة"); invalidate(); onClose(); },
    onError,
  });
  const attach = useMutation({
    mutationFn: (entityId: number) => api.attachEntity({ thoughtId: thought.id, entityId }),
    onSuccess: () => { setAttachQuery(""); invalidate(); },
    onError,
  });
  const detach = useMutation({
    mutationFn: (entityId: number) => api.detachEntity({ thoughtId: thought.id, entityId }),
    onSuccess: invalidate,
    onError,
  });

  const matchedIds = useMemo(
    () => new Set(mentionedEntityIds(thought.text, entities)), [thought.text, entities]);
  const linked = entities.filter((e) => matchedIds.has(e.id) || thought.manualEntityIds.includes(e.id));
  const attachCandidates = entities
    .filter((e) => !linked.some((l) => l.id === e.id))
    .filter((e) => !attachQuery.trim() ||
      normalizeArabic(e.name).includes(normalizeArabic(attachQuery)) ||
      e.aliases.some((a) => normalizeArabic(a).includes(normalizeArabic(attachQuery))))
    .slice(0, 8);
  const attachExact = entities.find(
    (e) => normalizeArabic(e.name) === normalizeArabic(attachQuery),
  );

  const captureSelection = () => {
    const sel = window.getSelection();
    const container = readRef.current;
    if (!sel || !container || sel.isCollapsed) { setSelected(""); return; }
    if (!sel.anchorNode || !container.contains(sel.anchorNode)) { setSelected(""); return; }
    const t = sel.toString().trim();
    setSelected(t.length >= 1 && t.length <= 80 && !t.includes("\n") ? t : "");
  };

  const saveText = () => {
    if (!text.trim()) { setTextError("الخاطرة ما تصير فاضية"); return; }
    setTextError("");
    update.mutate(
      { id: thought.id, text: text.trim() },
      {
        onSuccess: ({ defined }) => {
          setEditing(false);
          const extra = definedNotice(defined);
          onNotice(extra ? `تعدّلت الخاطرة · ${extra}` : "تعدّلت الخاطرة");
        },
      },
    );
  };

  const createAndAttach = async () => {
    const name = attachQuery.trim();
    if (!name) return;
    setAttachBusy(true);
    try {
      const { id } = await createEntity(name, attachKind);
      await api.attachEntity({ thoughtId: thought.id, entityId: id });
      setAttachQuery("");
      invalidate();
    } catch {
      // createEntity already surfaced the error as a notice.
    } finally {
      setAttachBusy(false);
    }
  };

  const copy = async () => {
    const lines = [
      thought.text,
      thought.roots.length ? `\n## الأصول\n${thought.roots.map((n) => `- ${n.done ? "[x] " : ""}${n.text}`).join("\n")}` : "",
      thought.branches.length ? `\n## الفروع\n${thought.branches.map((n) => `- ${n.done ? "[x] " : ""}${n.text}`).join("\n")}` : "",
    ].filter(Boolean).join("\n");
    try {
      await navigator.clipboard.writeText(lines);
      setCopied(true);
      onNotice("اننسخت الخاطرة كنص");
    } catch {
      onNotice("ما قدرت أنسخ من هنا");
    }
  };

  return (
    <Sheet title={`خاطرة · ${fmtDateTime(thought.createdAt)}`} onClose={onClose}>
      {editing ? (
        <>
          <ThoughtInput
            value={text}
            onChange={(v) => { setText(v); setTextError(""); }}
            entities={entities}
            categories={categories}
            placeholder="وش يدور براسك؟"
            ariaLabel="تعديل الخاطرة"
            rows={4}
            autoFocus
            onCreateEntity={createEntity}
            onTeachCategory={teachCategory}
            onCreateCategory={createCategory}
            fieldProps={FIELDS.updateThought.text}
          />
          {textError && <p role="alert" className="mt-1.5 text-sm font-medium text-red-500">{textError}</p>}
          <div className="mt-3 flex gap-2">
            <button type="button" disabled={update.isPending} onClick={saveText}
              className="key key-amber flex-1 px-4 py-2.5">حفظ</button>
            <button type="button" className="key px-4 py-2.5"
              onClick={() => { setText(thought.text); setEditing(false); }}>إلغاء</button>
          </div>
        </>
      ) : (
        <>
          <div ref={readRef} onMouseUp={captureSelection} onTouchEnd={captureSelection}
            onKeyUp={captureSelection} className="well px-4 py-3">
            <p className="text-xl leading-relaxed">
              <LinkedText text={thought.text} entities={entities} onEntity={onEntity} />
            </p>
          </div>
          {selected && converting === null && (
            <button type="button" onClick={() => setConverting(selected)}
              className="key mt-2 flex w-full items-center justify-center gap-2 px-4 py-2.5"
              aria-label={`حوّل «${selected}» إلى رابط`}>
              <Glyph name="link" size={15} className="text-[var(--accent)]" />
              حوّل «{selected}» لرابط
            </button>
          )}
          {converting !== null && (
            <ConvertPanel key={converting} initialName={converting} entities={entities}
              categories={categories} onCreate={createEntity} onCreateCategory={createCategory}
              onDone={() => { setConverting(null); setSelected(""); }} />
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" className="key flex items-center gap-2 px-3 py-2 text-sm"
              onClick={() => { setText(thought.text); setEditing(true); }}>
              <Glyph name="pen" size={14} /> عدّل النص
            </button>
            <button type="button" aria-pressed={thought.pinned}
              className={`key flex items-center gap-2 px-3 py-2 text-sm ${thought.pinned ? "key-on" : ""}`}
              onClick={() => update.mutate({ id: thought.id, pinned: !thought.pinned })}>
              <Glyph name="pin" size={14} /> {thought.pinned ? "مثبّتة" : "ثبّتها فوق"}
            </button>
            <button type="button" className="key flex items-center gap-2 px-3 py-2 text-sm" onClick={() => void copy()}>
              <Glyph name={copied ? "check" : "copy"} size={14} /> {copied ? "اننسخت" : "انسخها كنص"}
            </button>
          </div>
        </>
      )}

      <p className="silk mt-5">مرتبطة بـ</p>
      {linked.length > 0 ? (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {linked.map((e) => {
            const manual = thought.manualEntityIds.includes(e.id);
            const inText = matchedIds.has(e.id);
            return (
              <span key={e.id} className="inline-flex items-stretch gap-1">
                <button type="button" onClick={() => onEntity(e.id)}
                  aria-label={`كل ما كتبته عن ${e.name}`}
                  className="key flex items-center gap-1.5 px-2.5 py-1.5 text-sm">
                  <span style={{ color: kindOf(e.kind).color }}>
                    <Glyph name={kindOf(e.kind).icon} size={15} />
                  </span>
                  <span className="font-semibold">{e.name}</span>
                  <span className="silk">{inText ? "مذكور بالنص" : "ربطته بنفسك"}</span>
                </button>
                {manual && (
                  <button type="button" aria-label={`فك ربط ${e.name} عن هالخاطرة`}
                    className="key px-2 py-1.5 text-[var(--dim)]"
                    onClick={() => detach.mutate(e.id)}>
                    <Glyph name="x" size={13} />
                  </button>
                )}
              </span>
            );
          })}
        </div>
      ) : (
        <p className="mt-2 text-sm text-[var(--dim)]">
          ما ترتبط بشي بعد. حدّد اسمًا من النص وحوّله لرابط، أو اربطها من تحت.
        </p>
      )}

      <label htmlFor="attach-entity" className="silk mt-4 block">
        اربطها باسم — حتى لو ما ذُكر بالنص
      </label>
      <div className="well mt-1.5 px-3 py-0.5">
        <input id="attach-entity" className="field py-2" placeholder="اكتب اسمًا معروفًا أو جديدًا…"
          value={attachQuery} autoComplete="off" maxLength={80}
          onChange={(e) => setAttachQuery(e.target.value)} />
      </div>
      {attachCandidates.length > 0 && attachQuery.trim() && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {attachCandidates.map((e) => (
            <button key={e.id} type="button" disabled={attach.isPending}
              aria-label={`اربط الخاطرة بـ${e.name}`}
              className="key flex items-center gap-1.5 px-2.5 py-1.5 text-sm"
              onClick={() => attach.mutate(e.id)}>
              <span style={{ color: kindOf(e.kind).color }}>
                <Glyph name={kindOf(e.kind).icon} size={15} />
              </span>
              <span className="font-semibold">{e.name}</span>
              <span className="mono text-xs text-[var(--dim)]">{e.count}</span>
            </button>
          ))}
        </div>
      )}
      {attachQuery.trim() && !attachExact && (
        <div className="mt-2.5">
          <KindPicker value={attachKind} onChange={setAttachKind} />
          <button type="button" disabled={attachBusy} onClick={() => void createAndAttach()}
            className="key mt-2 flex items-center gap-2 px-3 py-2 text-sm">
            <Glyph name="link" size={14} />
            {attachBusy ? "ينربط…" : `أنشئ «${attachQuery.trim()}» واربطه بهالخاطرة`}
          </button>
        </div>
      )}

      <p className="silk mt-5">التصنيف</p>
      <div className="mt-2">
        <CategoryPicker categories={categories} value={thought.categoryId}
          onCreateCategory={createCategory}
          onChange={(id) => update.mutate({ id: thought.id, categoryId: id })} />
      </div>

      {/* The tree: branches up, trunk, roots down */}
      <div className="relative mt-6">
        <div aria-hidden className="absolute bottom-6 right-[13px] top-6 w-[3px] rounded bg-[var(--border)]" />
        <NodeSection kind="branch" thought={thought} entities={entities} onEntity={onEntity}
          onOpenThought={onOpenThought} onNotice={onNotice} onError={onError} invalidate={invalidate} />
        <div className="relative my-4 flex items-center gap-3 ps-1">
          <span aria-hidden className="z-10 flex h-7 w-7 flex-none items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface-2)] text-[var(--accent)]">
            <Glyph name="lightbulb" size={15} />
          </span>
          <span className="min-w-0">
            <span className="block truncate font-semibold">{thought.text}</span>
            <span className="silk">انكتبت {fmtDateTime(thought.createdAt)}</span>
          </span>
        </div>
        <NodeSection kind="root" thought={thought} entities={entities} onEntity={onEntity}
          onOpenThought={onOpenThought} onNotice={onNotice} onError={onError} invalidate={invalidate} />
      </div>

      <div className="mt-6 flex flex-wrap items-center gap-2 border-t border-[var(--border)] pt-4">
        {confirmDelete ? (
          <>
            <span className="text-sm font-medium">تنحذف الخاطرة بأصولها وفروعها؟</span>
            <button type="button" disabled={remove.isPending}
              className="key key-amber px-3 py-2 text-sm" onClick={() => remove.mutate()}>
              إيه، احذف
            </button>
            <button type="button" className="key px-3 py-2 text-sm" onClick={() => setConfirmDelete(false)}>
              لا
            </button>
          </>
        ) : (
          <button type="button" className="key flex items-center gap-2 px-3 py-2 text-sm text-red-500"
            onClick={() => setConfirmDelete(true)}>
            <Glyph name="trash" size={14} /> حذف الخاطرة
          </button>
        )}
      </div>
    </Sheet>
  );
}

function NodeSection({
  kind, thought, entities, onEntity, onOpenThought, onNotice, onError, invalidate,
}: {
  kind: "root" | "branch";
  thought: Thought;
  entities: EntityWithCount[];
  onEntity: (id: number) => void;
  onOpenThought: (id: number) => void;
  onNotice: Shared["onNotice"];
  onError: Shared["onError"];
  invalidate: () => void;
}) {
  const isBranch = kind === "branch";
  const nodes = isBranch ? thought.branches : thought.roots;
  const [draft, setDraft] = useState("");
  const [draftError, setDraftError] = useState("");

  const add = useMutation({
    mutationFn: () => api.addNode({ ideaId: thought.id, kind, text: draft.trim() }),
    onSuccess: ({ defined }) => {
      setDraft("");
      const extra = definedNotice(defined);
      if (extra) onNotice(extra);
      invalidate();
    },
    onError,
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!draft.trim()) { setDraftError(isBranch ? "اكتب الفرع أول" : "اكتب الأصل أول"); return; }
    setDraftError("");
    add.mutate();
  };

  return (
    <section aria-label={isBranch ? "الفروع" : "الأصول"} className="relative">
      <div className="flex items-center gap-3 ps-1">
        <span className={`z-10 flex h-7 w-7 flex-none items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface-2)] ${
          nodes.length > 0 ? (isBranch ? "text-[#4ade80]" : "text-[#ffb020]") : "text-[var(--dim)]"}`}>
          <Glyph name={isBranch ? "branch" : "sprout"} size={15} />
        </span>
        <h3 className="font-semibold">{isBranch ? "الفروع" : "الأصول"}</h3>
        <span className="silk">{isBranch ? "وين ممكن تروح" : "من وين جت وليش"}</span>
        <span className="mono text-xs text-[var(--dim)]">{nodes.length}</span>
      </div>

      <ul className="mt-2 space-y-2 ps-10">
        {nodes.map((node, i) => (
          <NodeRow key={node.id} node={node} isFirst={i === 0} isLast={i === nodes.length - 1}
            entities={entities} onEntity={onEntity}
            onOpenThought={onOpenThought} onNotice={onNotice} onError={onError} invalidate={invalidate} />
        ))}
        {nodes.length === 0 && (
          <li className="well px-3 py-2.5 text-sm text-[var(--dim)]">
            {isBranch
              ? "ما لها فروع بعد. وش أول خطوة أو احتمال يطلع منها؟"
              : "ما لها أصول بعد. وش اللي خلاك تفكر فيها أصلًا؟"}
          </li>
        )}
      </ul>

      <form onSubmit={submit} className="mt-2 ps-10">
        <div className="flex gap-2">
          <div className="well flex-1 px-3 py-0.5">
            <input aria-label={isBranch ? "فرع جديد" : "أصل جديد"} {...FIELDS.addNode.text}
              className="field py-2" autoComplete="off"
              placeholder={isBranch ? "فرع جديد… (@شخص، #شيء)" : "أصل جديد… (@شخص، #شيء)"}
              value={draft} onChange={(e) => { setDraft(e.target.value); setDraftError(""); }} />
          </div>
          <button type="submit" disabled={add.isPending}
            className="key flex items-center gap-1 px-3 py-2 text-sm"
            aria-label={isBranch ? "أضف الفرع" : "أضف الأصل"}>
            <Glyph name="plus" size={14} /> أضف
          </button>
        </div>
        {draftError && <p role="alert" className="mt-1.5 text-sm font-medium text-red-500">{draftError}</p>}
      </form>
    </section>
  );
}

function NodeRow({
  node, isFirst, isLast, entities, onEntity, onOpenThought, onNotice, onError, invalidate,
}: {
  node: NodeItem;
  isFirst: boolean;
  isLast: boolean;
  entities: EntityWithCount[];
  onEntity: (id: number) => void;
  onOpenThought: (id: number) => void;
  onNotice: Shared["onNotice"];
  onError: Shared["onError"];
  invalidate: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(node.text);
  const [textError, setTextError] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const isBranch = node.kind === "branch";

  const update = useMutation({
    mutationFn: (patch: Parameters<typeof api.updateNode>[0]) => api.updateNode(patch),
    onSuccess: invalidate,
    onError,
  });
  const remove = useMutation({
    mutationFn: () => api.deleteNode({ id: node.id }),
    onSuccess: () => { onNotice(isBranch ? "انحذف الفرع" : "انحذف الأصل"); invalidate(); },
    onError,
  });
  const move = useMutation({
    mutationFn: (direction: "up" | "down") => api.moveNode({ id: node.id, direction }),
    onSuccess: invalidate,
    onError,
  });
  const promote = useMutation({
    mutationFn: () => api.promoteBranch({ nodeId: node.id }),
    onSuccess: ({ id }) => { onNotice("صارت خاطرة مستقلة"); invalidate(); onOpenThought(id); },
    onError,
  });

  if (confirmDelete) {
    return (
      <li className="plate flex flex-wrap items-center gap-2 p-3">
        <span className="min-w-0 flex-1 truncate text-sm">ينحذف «{node.text}»؟</span>
        <button type="button" disabled={remove.isPending} className="key key-amber px-3 py-1.5 text-sm"
          onClick={() => remove.mutate()}>إيه، احذف</button>
        <button type="button" className="key px-3 py-1.5 text-sm" onClick={() => setConfirmDelete(false)}>لا</button>
      </li>
    );
  }

  if (editing) {
    return (
      <li className="plate p-2">
        <form className="flex gap-2" onSubmit={(e) => {
          e.preventDefault();
          if (!text.trim()) { setTextError("النص ما يصير فاضي"); return; }
          setTextError("");
          update.mutate(
            { id: node.id, text: text.trim() },
            {
              onSuccess: ({ defined }) => {
                const extra = definedNotice(defined);
                if (extra) onNotice(extra);
              },
            },
          );
          setEditing(false);
        }}>
          <div className="well flex-1 px-3 py-0.5">
            <input aria-label={isBranch ? "تعديل الفرع" : "تعديل الأصل"} {...FIELDS.updateNode.text}
              className="field py-2" value={text} autoFocus autoComplete="off"
              onChange={(e) => { setText(e.target.value); setTextError(""); }} />
          </div>
          <button type="submit" className="key key-amber px-3 py-2 text-sm">حفظ</button>
          <button type="button" className="key px-3 py-2 text-sm"
            onClick={() => { setText(node.text); setEditing(false); }}>إلغاء</button>
        </form>
        {textError && <p role="alert" className="mt-1.5 text-sm font-medium text-red-500">{textError}</p>}
      </li>
    );
  }

  return (
    <li className="plate flex items-center gap-2 p-2 ps-3">
      <button type="button" role="checkbox" aria-checked={node.done}
        aria-label={node.done ? `رجّع «${node.text}» غير منجز` : `علّم «${node.text}» منجز`}
        className={`key flex h-9 w-9 flex-none items-center justify-center ${node.done ? "key-on text-[#4ade80]" : "text-transparent"}`}
        onClick={() => update.mutate({ id: node.id, done: !node.done })}>
        <Glyph name="check" size={15} />
      </button>
      <span className={`min-w-0 flex-1 leading-snug ${node.done ? "text-[var(--dim)] line-through" : ""}`}>
        <LinkedText text={node.text} entities={entities} onEntity={onEntity} />
      </span>
      <span className="flex flex-none items-center gap-1">
        <button type="button" aria-label={`حرّك «${node.text}» فوق`} disabled={isFirst || move.isPending}
          className="key px-1.5 py-1.5" onClick={() => move.mutate("up")}><Glyph name="up" size={13} /></button>
        <button type="button" aria-label={`حرّك «${node.text}» تحت`} disabled={isLast || move.isPending}
          className="key px-1.5 py-1.5" onClick={() => move.mutate("down")}><Glyph name="down" size={13} /></button>
        {isBranch && (
          <button type="button" aria-label={`حوّل «${node.text}» لخاطرة مستقلة`} disabled={promote.isPending}
            title="تصير خاطرة مستقلة" className="key px-1.5 py-1.5 text-[#4ade80]"
            onClick={() => promote.mutate()}><Glyph name="branch" size={13} /></button>
        )}
        <button type="button" aria-label={`عدّل «${node.text}»`} className="key px-1.5 py-1.5"
          onClick={() => { setText(node.text); setEditing(true); }}><Glyph name="pen" size={13} /></button>
        <button type="button" aria-label={`احذف «${node.text}»`} className="key px-1.5 py-1.5 text-red-500"
          onClick={() => setConfirmDelete(true)}><Glyph name="trash" size={13} /></button>
      </span>
    </li>
  );
}
