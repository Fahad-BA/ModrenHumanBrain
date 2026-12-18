/**
 * Classification icons (Capacities-style): every category carries an icon
 * key, every entity kind has a fixed icon. Shared by server (validation)
 * and client (rendering + guessing an icon from a category name), so the
 * two can never disagree. Pure module, no AI.
 */

export const CATEGORY_ICONS = [
  "book", "film", "users", "activity", "briefcase", "map-pin", "lightbulb",
  "wallet", "cpu", "utensils", "car", "home", "music", "gamepad", "plane",
  "coffee", "shopping", "smartphone", "pen", "folder", "star", "heart",
  "dumbbell", "tag",
] as const;

export type CategoryIcon = (typeof CATEGORY_ICONS)[number];

/** Arabic label for each icon, for accessible names in the icon picker. */
export const CATEGORY_ICON_LABELS: Record<CategoryIcon, string> = {
  book: "كتاب",
  film: "فلم",
  users: "ناس",
  activity: "حركة وصحة",
  briefcase: "شغل",
  "map-pin": "مكان",
  lightbulb: "فكرة",
  wallet: "فلوس",
  cpu: "تقنية",
  utensils: "طعام",
  car: "سيارة",
  home: "بيت",
  music: "موسيقى",
  gamepad: "ألعاب",
  plane: "سفر",
  coffee: "قهوة",
  shopping: "تسوق",
  smartphone: "جهاز",
  pen: "كتابة",
  folder: "مجلد",
  star: "نجمة",
  heart: "قلب",
  dumbbell: "رياضة",
  tag: "وسم",
};

/** Keyword guesses, checked in order against the normalized category name. */
const GUESSES: [string[], CategoryIcon][] = [
  [["فلم", "افلام", "سينما"], "film"],
  [["كتاب", "كتب", "قراءه", "روايه"], "book"],
  [["ناس", "اشخاص", "عائله", "اهل", "اصدقاء"], "users"],
  [["سفر", "رحله", "رحلات"], "plane"],
  [["اماكن", "مكان", "مدينه", "مدن"], "map-pin"],
  [["صحه", "حركه", "نوم", "طاقه"], "activity"],
  [["رياضه", "تمرين", "جري", "مشي", "لياقه"], "dumbbell"],
  [["شغل", "مشروع", "مشاريع", "عمل", "وظيفه", "اجتماع"], "briefcase"],
  [["فلوس", "مصاريف", "مال", "ميزانيه", "راتب", "مصروف"], "wallet"],
  [["تقنيه", "اجهزه", "جهاز", "كمبيوتر", "برمجه", "ذكاء"], "cpu"],
  [["طعام", "اكل", "مطبخ", "مطعم", "مطاعم", "وصفات"], "utensils"],
  [["قهوه", "مقهى", "كافيه"], "coffee"],
  [["سياره", "سيارات", "قياده"], "car"],
  [["بيت", "منزل", "سكن"], "home"],
  [["موسيقى", "اغاني", "بودكاست"], "music"],
  [["العاب", "لعب", "قيمنق"], "gamepad"],
  [["تسوق", "مشتريات", "شراء"], "shopping"],
  [["كتابه", "مقالات", "تدوين"], "pen"],
  [["حياه", "يوميات", "شخصي"], "heart"],
  [["افكار", "فكره", "خواطر"], "lightbulb"],
];

function normalizeForGuess(s: string): string {
  return s
    .replace(/[ً-ٰٟـ]/g, "")
    .replace(/[إأآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .toLowerCase();
}

/** The icon a category shows: the one you picked, else guessed from its name. */
export function categoryIcon(name: string, icon: string | null): CategoryIcon {
  if (icon && (CATEGORY_ICONS as readonly string[]).includes(icon)) {
    return icon as CategoryIcon;
  }
  const norm = normalizeForGuess(name);
  for (const [words, guessed] of GUESSES) {
    if (words.some((w) => norm.includes(w))) return guessed;
  }
  return "tag";
}
