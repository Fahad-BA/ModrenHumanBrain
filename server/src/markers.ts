/**
 * Inline entity definitions in free text — plain text matching, no AI.
 *
 *   @شخص(بديل١، بديل٢)  defines/links شخص as a person, with aliases
 *   #شيء(بديل)          defines/links شيء as a thing, with aliases
 *   @شخص  #شيء          define/link with no aliases
 *
 * The marker and the alias parentheses are definition syntax only: the
 * stored text keeps just the name («قابلت شخص وشفت شيء»), and from then on
 * plain mentions of the name or any alias link by normal text matching.
 *
 * Multi-word names: joined with underscores (#اسم_العمل), written out before
 * the alias parentheses (@أبو فلان(فلان) — everything between the marker
 * and «(» is the name, up to three words), or already known, in which
 * case the longest known name/alias after the marker wins (@اسم العمل).
 * Aliases inside the parentheses are split on ، or , and may themselves
 * be multi-word. \@ and \# stay literal.
 *
 * This module is pure and shared: the server registers what it parses on
 * save, the client parses the same way for preview and autocomplete.
 */

export type MarkerKind = "person" | "thing";

export type MarkerDef = {
  marker: "@" | "#";
  kind: MarkerKind;
  /** Canonical name as written (underscores become spaces). */
  name: string;
  aliases: string[];
  /** Span in the original text, marker and parentheses included. */
  start: number;
  end: number;
};

/**
 * Simple Arabic normalization for matching entity names across thoughts:
 * strips diacritics/tatweel, folds إأآ→ا, ى→ي, ة→ه, ؤ→و, ئ→ي, lowercases
 * Latin, collapses whitespace.
 */
export function normalizeArabic(s: string): string {
  return s
    .replace(/[ً-ٰٟـ]/g, "")
    .replace(/[إأآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

const WORD = /^[\p{L}\p{N}][\p{L}\p{N}_-]*$/u;
const LETTER = /^\p{L}$/u;
const LETTER_OR_DIGIT = /^[\p{L}\p{N}]$/u;
/** Characters that may sit right before a marker: space or opening punctuation. */
const BEFORE_OK = /[\s(\[{"'«“‘:;،؛؟!.…\-—]/u;

function canonical(raw: string): string {
  return raw.replace(/_/g, " ").replace(/\s+/g, " ").trim();
}

function validName(raw: string): string | null {
  const words = raw.trim().split(/\s+/);
  if (words.length < 1 || words.length > 3) return null;
  if (!words.every((w) => WORD.test(w))) return null;
  const name = canonical(raw);
  return name.length >= 1 && name.length <= 80 ? name : null;
}

/** Parse «(alias، alias)» starting at text[open] === "(". Null if not a valid alias list. */
function parseAliases(
  text: string,
  open: number,
  name: string,
): { aliases: string[]; end: number } | null {
  const close = text.indexOf(")", open + 1);
  if (close === -1 || close - open > 220) return null;
  const inner = text.slice(open + 1, close);
  if (/[\n()@#]/.test(inner)) return null;
  const aliases: string[] = [];
  const seen = new Set<string>([normalizeArabic(name)]);
  for (const part of inner.split(/[,،]/)) {
    const words = part.trim().split(/\s+/).filter(Boolean);
    if (words.length < 1 || words.length > 4) return null;
    if (!words.every((w) => WORD.test(w))) return null;
    const alias = canonical(part);
    if (alias.length > 80) return null;
    const norm = normalizeArabic(alias);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    aliases.push(alias);
  }
  return aliases.length > 0 ? { aliases, end: close + 1 } : null;
}

/** Normalized text plus a map from each normalized char back to its original index. */
function normalizeWithMap(text: string): { norm: string; map: number[] } {
  let norm = "";
  const map: number[] = [];
  let idx = 0;
  for (const ch of text) {
    if (/[ً-ٰٟـ]/.test(ch)) { idx += ch.length; continue; }
    if (/\s/.test(ch) || ch === "_") {
      if (norm && !norm.endsWith(" ")) { norm += " "; map.push(idx); }
      idx += ch.length;
      continue;
    }
    const folded = ch
      .replace(/[إأآٱ]/, "ا").replace(/ى/, "ي").replace(/ة/, "ه")
      .replace(/ؤ/, "و").replace(/ئ/, "ي")
      .toLowerCase();
    for (const c of folded) { norm += c; map.push(idx); }
    idx += ch.length;
  }
  if (norm.endsWith(" ")) { norm = norm.slice(0, -1); map.pop(); }
  return { norm, map };
}

/** May a marker sit at text[i]? Start, after space/punctuation, or after a clitic (و@شخص، لـ@شخص). */
function markerBeforeOk(text: string, i: number): boolean {
  if (i === 0) return true;
  const prev = text[i - 1] ?? "";
  if (BEFORE_OK.test(prev)) return true;
  // و@شخص / ف@شخص / ب@شخص / ل@شخص — clitic letter at a word start.
  if ("وفبل".includes(prev) && (i - 2 < 0 || BEFORE_OK.test(text[i - 2] ?? ""))) return true;
  // لـ@شخص / بـ#شيء — clitic + tatweel.
  if (prev === "ـ" && "لب".includes(text[i - 2] ?? "") &&
      (i - 3 < 0 || BEFORE_OK.test(text[i - 3] ?? ""))) return true;
  return false;
}

/**
 * Find every @name / #name definition in `text`.
 * `knownForms` (existing entity names and aliases) lets a marker carry a
 * known multi-word name without underscores or parentheses.
 * Returns the cleaned text (markers and alias parentheses removed, the
 * name kept) and the definitions found, in order.
 */
export function parseMarkers(
  text: string,
  knownForms: string[] = [],
): { text: string; defs: MarkerDef[] } {
  const known = [...new Set(knownForms.map(normalizeArabic).filter(Boolean))]
    .sort((a, b) => b.length - a.length);
  const defs: MarkerDef[] = [];
  let out = "";
  let i = 0;

  while (i < text.length) {
    const ch = text[i] ?? "";

    // \@ and \# stay literal; the backslash goes away.
    if (ch === "\\" && (text[i + 1] === "@" || text[i + 1] === "#")) {
      out += text[i + 1];
      i += 2;
      continue;
    }

    if ((ch !== "@" && ch !== "#") || !markerBeforeOk(text, i) ||
        !LETTER.test(text[i + 1] ?? "")) {
      out += ch;
      i += 1;
      continue;
    }

    const marker = ch;
    const kind: MarkerKind = marker === "@" ? "person" : "thing";
    const rest = text.slice(i + 1);
    let name: string | null = null;
    let aliases: string[] = [];
    let end = -1;

    // 1) Name (up to three words) immediately followed by «(aliases)».
    const open = rest.indexOf("(");
    if (open > 0 && open <= 90) {
      const rawName = rest.slice(0, open);
      if (!/[\n.!؟؛،,:؛…@#()[\]{}"'«»]/.test(rawName) &&
          LETTER_OR_DIGIT.test(rawName[rawName.length - 1] ?? "")) {
        const candidate = validName(rawName);
        if (candidate) {
          const parsed = parseAliases(text, i + 1 + open, candidate);
          if (parsed) {
            name = candidate;
            aliases = parsed.aliases;
            end = parsed.end;
          }
        }
      }
    }

    // 2) Longest known name/alias right after the marker.
    if (name === null && known.length > 0) {
      const { norm, map } = normalizeWithMap(rest);
      for (const needle of known) {
        if (!norm.startsWith(needle)) continue;
        const after = norm[needle.length];
        if (after !== undefined && LETTER_OR_DIGIT.test(after)) continue;
        const surfaceEnd = (map[needle.length - 1] ?? 0) + 1;
        name = canonical(rest.slice(0, surfaceEnd));
        end = i + 1 + surfaceEnd;
        break;
      }
    }

    // 3) A single token; underscores join multi-word names.
    if (name === null) {
      const m = /^[\p{L}\p{N}][\p{L}\p{N}_-]*/u.exec(rest);
      if (m) {
        const token = m[0].replace(/[_-]+$/, "");
        const candidate = token ? validName(token) : null;
        if (candidate) {
          name = candidate;
          end = i + 1 + token.length;
        }
      }
    }

    if (name === null || end === -1) {
      out += ch;
      i += 1;
      continue;
    }

    // Alias parentheses right after a known/token name (form 1 already ate them).
    if (aliases.length === 0 && text[end] === "(") {
      const parsed = parseAliases(text, end, name);
      if (parsed) {
        aliases = parsed.aliases;
        end = parsed.end;
      }
    }

    defs.push({ marker, kind, name, aliases, start: i, end });
    out += name;
    i = end;
  }

  return { text: out, defs };
}

/* ---------- mention matching: which known entities a text talks about ----------
   The same plain normalized matching the client uses to render links,
   shared so the server can auto-categorize a thought from the entities
   it mentions (their taught home category) without any AI. */

export type MatchableEntity = { id: number; name: string; aliases: string[] };
export type EntityMatch = { start: number; end: number; entityId: number };

const isLetterOrDigit = (ch: string | undefined) =>
  ch !== undefined && /[\p{L}\p{N}]/u.test(ch);

/** A match may carry attached prefixes: وشخص، بشخص، للشخص، والشخص. */
function matchBeforeOk(norm: string, start: number): boolean {
  let i = start;
  if (norm.slice(i - 2, i) === "ال") i -= 2;
  if (i > 0 && "وفبلك".includes(norm[i - 1] ?? "")) i -= 1;
  return i === 0 || !isLetterOrDigit(norm[i - 1]);
}

/** Every occurrence of a known entity name/alias in the text, longest wins on overlap. */
export function findEntityMatches(text: string, entities: MatchableEntity[]): EntityMatch[] {
  if (!text || entities.length === 0) return [];
  const { norm, map } = normalizeWithMap(text);
  const found: (EntityMatch & { len: number })[] = [];
  for (const entity of entities) {
    for (const form of [entity.name, ...entity.aliases]) {
      const full = normalizeArabic(form);
      if (!full) continue;
      // القهوة also answers to bare قهوة (and كتاب العادات to عادات).
      const needles = full.startsWith("ال") && full.length >= 5
        ? [full, full.slice(2)]
        : [full];
      for (const needle of needles) {
      let from = 0;
      for (;;) {
        const at = norm.indexOf(needle, from);
        if (at === -1) break;
        const end = at + needle.length;
        // بدون must not link an entity called دون
        const wordStart = (() => { let i = at; while (i > 0 && isLetterOrDigit(norm[i - 1])) i -= 1; return i; })();
        const wordEnd = (() => { let i = end; while (i < norm.length && isLetterOrDigit(norm[i])) i += 1; return i; })();
        const wholeWord = norm.slice(wordStart, wordEnd);
        if (matchBeforeOk(norm, at) && !isLetterOrDigit(norm[end]) &&
            !["بدون", "وبدون", "فبدون"].includes(wholeWord)) {
          found.push({
            start: map[at] ?? 0,
            end: (map[end - 1] ?? 0) + 1,
            entityId: entity.id,
            len: needle.length,
          });
        }
        from = at + 1;
      }
      }
    }
  }
  found.sort((a, b) => b.len - a.len || a.start - b.start);
  const accepted: EntityMatch[] = [];
  for (const m of found) {
    if (accepted.some((a) => m.start < a.end && a.start < m.end)) continue;
    accepted.push({ start: m.start, end: m.end, entityId: m.entityId });
  }
  return accepted.sort((a, b) => a.start - b.start);
}

/** Ids of every known entity mentioned in the text, in first-mention order. */
export function mentionedEntityIds(text: string, entities: MatchableEntity[]): number[] {
  const seen: number[] = [];
  for (const m of findEntityMatches(text, entities)) {
    if (!seen.includes(m.entityId)) seen.push(m.entityId);
  }
  return seen;
}
