/**
 * client/types/ui.ts — NEXUSFLOW Phase 5.1 (Task 5)
 * Icon names come from data tables (guides, highlights, tabs) as plain strings.
 * Instead of `as any`, narrow them at runtime against the real glyph map.
 */
import { Ionicons } from "@expo/vector-icons";

export type IconName = keyof typeof Ionicons.glyphMap;

export const isIconName = (name: unknown): name is IconName =>
  typeof name === "string" && Object.prototype.hasOwnProperty.call(Ionicons.glyphMap, name);

/** A valid Ionicons name, or a neutral fallback for unknown values. */
export function iconName(name: unknown, fallback: IconName = "ellipse-outline"): IconName {
  return isIconName(name) ? name : fallback;
}
