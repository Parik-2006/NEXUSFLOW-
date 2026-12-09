/**
 * theme.ts — NexusFlow design tokens
 * Single source of truth for colors, spacing, radius, typography and shadows.
 *
 * Premium "warm editorial" palette — cream surfaces, deep slate primary,
 * sage accent, soft warm shadows. Inspired by Linear spacing, Notion
 * cleanliness and Apple-level restraint. Light mode only. No neon, no
 * bright gradients.
 */
import { Platform } from "react-native";

export const colors = {
  // Brand
  primary:      "#2F4F4F", // deep slate / pine
  primaryDark:  "#243d3d",
  primarySoft:  "#EAF0EE", // soft pine tint for icon wells / pills
  primaryBorder:"#C9D8D4",

  // Accent (sage) — used for AI / success-adjacent highlights
  accent:       "#7D8F69",
  accentDark:   "#5A6A44", // Phase 5: AA on accentSoft (was #67784F, 4.2:1)
  accentSoft:   "#EEF1E8",
  accentBorder: "#D2DAC4",

  // Surfaces
  bg:          "#FAF8F4", // warm cream canvas
  surface:     "#FFFFFF",
  surfaceAlt:  "#F4F1EA", // warm neutral inset
  surfaceHover:"#F4F1EA", // hover state alias
  overlay:     "rgba(31, 41, 55, 0.40)",

  // Text
  text:        "#1F2937",
  textMuted:   "#5F6570", // Phase 5: WCAG AA (>=5:1 on every surface; was #6B7280)
  textSecondary:"#5F6570", // alias for textMuted
  textFaint:   "#646A75", // Phase 5: WCAG AA (>=4.7:1; was #9CA3AF at 2.2-2.5:1)
  textInverse: "#FFFFFF",

  // Lines
  border:      "#E7E2D9",
  borderStrong:"#D8D1C4",

  // Semantic (muted, warm-leaning)
  success:     "#5C8A5A",
  successSoft: "#EEF3EC",
  warning:     "#C18A3E",
  warningSoft: "#FAF2E6",
  danger:      "#B4564B",
  dangerSoft:  "#F8ECEA",
  info:        "#5B7C8C",
  infoSoft:    "#ECF1F3",

  // Algorithm accents — distinct but muted/warm, never neon.
  greedy:      "#C18A3E", // amber
  knapsack:    "#7D8F69", // sage
  dfs:         "#B4564B", // terracotta
  bfs:         "#5C8A5A", // green
  topo:        "#8A7BA8", // muted plum
  branch:      "#B07A8C", // dusty rose
  merge:       "#5B7C8C", // slate blue
  boyer:       "#5F9090", // teal
};

// ── NEXUSFLOW V4: Waterfall Phase Tokens & Meta ──────────────────────────────
export const WATERFALL_PHASE_META = {
  requirements:   { label: "1. Requirements",   short: "Reqs",    color: "#4F46E5", bg: "#EEF2FF", border: "#C7D2FE" },
  design:         { label: "2. System Design",  short: "Design",  color: "#7C3AED", bg: "#F5F3FF", border: "#DDD6FE" },
  implementation: { label: "3. Implementation", short: "Build",   color: "#2563EB", bg: "#EFF6FF", border: "#BFDBFE" },
  testing:        { label: "4. Verification",   short: "Testing", color: "#D97706", bg: "#FFFBEB", border: "#FDE68A" },
  deployment:     { label: "5. Deployment",     short: "Deploy",  color: "#059669", bg: "#ECFDF5", border: "#A7F3D0" },
  maintenance:    { label: "6. Maintenance",    short: "Review",  color: "#475569", bg: "#F8FAFC", border: "#E2E8F0" },
} as const;

export type WaterfallPhaseKey = keyof typeof WATERFALL_PHASE_META;

// Priority tiers — consistent Critical=Red / High=Orange / Medium=Yellow /
// Low=Green semantics across task cards, the graph, sprint, recommendations and
// analytics. Muted/desaturated so they stay within the warm editorial system.
// Phase 5.1 (WCAG AA): `color` stays the fill/accent; `text` is the same hue darkened
// only as far as needed to read on `bg` (use it whenever the tier is rendered as text).
export const PRIORITY_META = {
  critical: { label: "CRITICAL", color: "#DC2626", bg: "#FCEBEA", text: readableText("#DC2626", "#FCEBEA") },
  high:     { label: "HIGH",     color: "#EA580C", bg: "#FBEFE4", text: readableText("#EA580C", "#FBEFE4") },
  medium:   { label: "MEDIUM",   color: "#CA8A04", bg: "#FAF4DF", text: readableText("#CA8A04", "#FAF4DF") },
  low:      { label: "LOW",      color: "#16A34A", bg: "#E9F5EC", text: readableText("#16A34A", "#E9F5EC") },
} as const;

export type PriorityKey = keyof typeof PRIORITY_META;

// Map a Greedy score (0–100) to a tier key.
export const priorityKeyFromScore = (score: number): PriorityKey =>
  score >= 80 ? "critical" : score >= 55 ? "high" : score >= 30 ? "medium" : "low";

// Resolve a task's tier: explicit priorityLabel wins, else derive from score.
export const taskPriorityKey = (t: { priorityScore?: number; priorityLabel?: string | null }): PriorityKey =>
  (t.priorityLabel as PriorityKey) && PRIORITY_META[t.priorityLabel as PriorityKey]
    ? (t.priorityLabel as PriorityKey)
    : priorityKeyFromScore(t.priorityScore ?? 0);

// Back-compat: priorityTier(score) → { label, color, bg }
export const priorityTier = (score: number) => PRIORITY_META[priorityKeyFromScore(score)];

// ── Feature 3: Deadline Intelligence ─────────────────────────────────────────
// Colour bands by days-remaining: Green >7 · Orange 3–7 · Red 0–2 · DarkRed overdue.
export const deadlineColors = {
  safe:    "#16A34A", // green
  soon:    "#EA580C", // orange
  urgent:  "#DC2626", // red
  overdue: "#7F1D1D", // dark red
} as const;

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

export type DeadlineMeta = {
  hasDate: boolean;
  daysRemaining: number | null;
  overdue: boolean;
  band: keyof typeof deadlineColors | "none";
  color: string;
  text: string;          // human countdown ("12 days left", "Overdue by 3 days")
};

export function deadlineMeta(iso?: string | null): DeadlineMeta {
  if (!iso) return { hasDate: false, daysRemaining: null, overdue: false, band: "none", color: colors.textFaint, text: "No due date" };
  const due = new Date(iso);
  if (Number.isNaN(due.getTime())) return { hasDate: false, daysRemaining: null, overdue: false, band: "none", color: colors.textFaint, text: "No due date" };
  const days = Math.round((startOfDay(due) - startOfDay(new Date())) / 86_400_000);
  if (days < 0)  return { hasDate: true, daysRemaining: days, overdue: true,  band: "overdue", color: deadlineColors.overdue, text: `Overdue by ${Math.abs(days)} day${Math.abs(days) !== 1 ? "s" : ""}` };
  if (days <= 2) return { hasDate: true, daysRemaining: days, overdue: false, band: "urgent",  color: deadlineColors.urgent,  text: days === 0 ? "Due today" : `${days} day${days !== 1 ? "s" : ""} left` };
  if (days <= 7) return { hasDate: true, daysRemaining: days, overdue: false, band: "soon",    color: deadlineColors.soon,    text: `${days} days left` };
  return            { hasDate: true, daysRemaining: days, overdue: false, band: "safe",    color: deadlineColors.safe,    text: `${days} days left` };
}

// Deadline Score = BusinessValue / DaysRemaining (urgency-weighted ROI).
// Overdue tasks return a capped-high score; no due date → 0 (cannot rank).
export function deadlineScore(businessValue?: number | null, daysRemaining?: number | null): number {
  const v = Number.isFinite(businessValue as number) && (businessValue as number) > 0 ? (businessValue as number) : 1;
  if (daysRemaining == null) return 0;
  if (daysRemaining <= 0) return Math.round(v * 10) / 10 + 100; // overdue → most urgent
  return Math.round((v / daysRemaining) * 100) / 100;
}

// ── Feature 7: Greedy Scheduler score breakdown (mirrors server formula) ──────
// priorityScore = round((0.5·u + 0.35·i + 0.15·d) · 100), normalised inputs.
export function greedyBreakdown(t: { urgency?: number; impact?: number; dependencyCount?: number; priorityScore?: number }) {
  const clamp = (n: number, lo: number, hi: number) => Math.min(Math.max(n, lo), hi);
  const urgency = clamp(t.urgency ?? 1, 1, 5);
  const impact  = clamp(t.impact ?? 1, 1, 5);
  const deps    = clamp(t.dependencyCount ?? 0, 0, 20);
  const u = (urgency - 1) / 4, i = (impact - 1) / 4, d = deps / 20;
  const uPts = Math.round(0.5 * u * 100);
  const iPts = Math.round(0.35 * i * 100);
  const dPts = Math.round(0.15 * d * 100);
  const score = t.priorityScore ?? Math.round((0.5 * u + 0.35 * i + 0.15 * d) * 100);
  return { urgency, impact, deps, uPts, iPts, dPts, score };
}

// ── Feature 10: Workspace Health grade labels ─────────────────────────────────
export function healthLabel(score: number): { label: string; color: string } {
  if (score >= 95) return { label: "Excellent", color: colors.success };
  if (score >= 80) return { label: "Healthy", color: colors.accent };
  if (score >= 60) return { label: "Needs Attention", color: colors.warning };
  return { label: "At Risk", color: colors.danger };
}

export const statusMeta = {
  todo:        { label: "To do",       color: "#6B7280", bg: "#F1EFEA" },
  in_progress: { label: "In progress", color: "#5B7C8C", bg: "#ECF1F3" },
  done:        { label: "Done",        color: "#5C8A5A", bg: "#EEF3EC" },
} as const;

export const spacing = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 };

export const radius = { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, pill: 999, full: 999 };

// Max content width so the web layout reads like a real SaaS app, not a
// stretched mobile screen. Use on the outermost scroll content container.
export const layout = { maxWidth: 920, narrow: 460 };

export const font = {
  h1: { fontSize: 28, fontWeight: "800" as const, letterSpacing: -0.6, color: colors.text },
  h2: { fontSize: 21, fontWeight: "800" as const, letterSpacing: -0.4, color: colors.text },
  h3: { fontSize: 16, fontWeight: "700" as const, letterSpacing: -0.2, color: colors.text },
  body: { fontSize: 14, fontWeight: "500" as const, color: colors.text },
  small: { fontSize: 12, fontWeight: "500" as const, color: colors.textMuted },
  caption: { fontSize: 12, fontWeight: "500" as const, color: colors.textMuted },
  tiny: { fontSize: 11, fontWeight: "600" as const, color: colors.textFaint },
};

export const shadow = {
  sm: Platform.select({
    web: { boxShadow: "0 1px 2px rgba(47,79,79,0.05)" } as any,
    default: { shadowColor: "#2F4F4F", shadowOpacity: 0.05, shadowRadius: 4, shadowOffset: { width: 0, height: 1 }, elevation: 1 },
  }),
  md: Platform.select({
    web: { boxShadow: "0 4px 16px rgba(47,79,79,0.07)" } as any,
    default: { shadowColor: "#2F4F4F", shadowOpacity: 0.07, shadowRadius: 14, shadowOffset: { width: 0, height: 4 }, elevation: 3 },
  }),
  lg: Platform.select({
    web: { boxShadow: "0 16px 40px rgba(47,79,79,0.12)" } as any,
    default: { shadowColor: "#2F4F4F", shadowOpacity: 0.12, shadowRadius: 28, shadowOffset: { width: 0, height: 12 }, elevation: 8 },
  }),
};

// Glassmorphism surface — translucent with a web backdrop blur. Use on cards
// layered over a cover banner / colored backdrop for the premium profile look.
export const glass = Platform.select({
  web: {
    backgroundColor: "rgba(255,255,255,0.62)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.55)",
    backdropFilter: "blur(14px)",
    WebkitBackdropFilter: "blur(14px)",
  } as any,
  default: { backgroundColor: "rgba(255,255,255,0.9)", borderWidth: 1, borderColor: colors.border },
});

// Deterministic avatar color from a name/id — warm, muted set (no neon).
// Phase 5 (WCAG AA): same hues, darkened just enough for white initials (>=4.6:1).
const AVATAR_COLORS = ["#2F4F4F", "#697858", "#976C30", "#557F53", "#577786", "#796C94", "#527C7C", "#946676"];
export const avatarColor = (seed: string) => {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
};
export const initials = (name: string) =>
  (name || "?")
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((s) => s[0]?.toUpperCase() ?? "")
    .join("") || "?";

/** Relative luminance (WCAG 2.x). */
function luminance(hex: string): number {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
export function contrastRatio(a: string, b: string): number {
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
/**
 * Phase 5 (WCAG AA): an accent colour darkened in the same hue until it reaches
 * the minimum contrast against the background. Use ONLY where an accent is rendered as text;
 * fills, icons and badges keep the original palette.
 * Phase 5.1: the default target is 4.6 (not exactly 4.5) because browsers composite
 * translucent tints with 8-bit alpha, so the real background can be one step lighter
 * than flattenOver() computes - axe measured 4.47:1 for an accent tuned to exactly 4.5.
 */
export function readableText(hex: string, bg: string = colors.surface, min = 4.6): string {
  if (!/^#[0-9a-fA-F]{6}$/.test(hex) || !/^#[0-9a-fA-F]{6}$/.test(bg)) return hex;
  let f = 1;
  let out = hex;
  while (contrastRatio(out, bg) < min && f > 0.2) {
    f -= 0.02;
    out = "#" + [1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * f).toString(16).padStart(2, "0")).join("");
  }
  return out;
}

/** Phase 5.1: flatten #rrggbb or #rrggbbaa over an opaque base (default: surface) for contrast maths. */
export function flattenOver(hex: string, base: string = colors.surface): string {
  if (!/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(hex) || !/^#[0-9a-fA-F]{6}$/.test(base)) return base;
  const a = hex.length === 9 ? parseInt(hex.slice(7, 9), 16) / 255 : 1;
  return "#" + [1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * a + parseInt(base.slice(i, i + 2), 16) * (1 - a)).toString(16).padStart(2, "0")).join("");
}
