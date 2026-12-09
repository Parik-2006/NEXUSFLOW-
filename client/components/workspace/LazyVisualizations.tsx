/**
 * client/components/workspace/LazyVisualizations.tsx
 *
 * Phase 5.1 (Task 6): the workspace screen imported three.js and @xyflow/react
 * eagerly through these four visualizations, so every workspace cold load
 * downloaded them before anything could render (measured: ~4.0 MB raw /
 * ~1.0 MB gzip of JavaScript for /team/:id vs ~1.9 MB for other routes).
 *
 * Each visualization is now loaded on demand with React.lazy (Metro emits a
 * separate web chunk per dynamic import) and shown behind a placeholder of the
 * same height, so the rest of the workspace renders first and the layout does
 * not jump. The components themselves — and the DAA data they draw — are
 * unchanged. Platform resolution (.web.tsx on web, native fallback elsewhere)
 * still happens inside the dynamically imported module.
 */
import React, { Suspense, type ComponentProps, type ComponentType } from "react";
import { View, Text, ActivityIndicator, StyleSheet } from "react-native";
import { colors, spacing, radius, font } from "@/theme";
import type WaterfallPhaseCanvasType from "./WaterfallPhaseCanvas";
import type ScrumDigitalTwinCanvasType from "./ScrumDigitalTwinCanvas";
import type KanbanDigitalTwinCanvasType from "./KanbanDigitalTwinCanvas";
import type DependencyFlowGraphType from "./DependencyFlowGraph";

function VisualPlaceholder({ height, label }: { height: number; label: string }) {
  return (
    <View style={[s.placeholder, { minHeight: height }]}>
      {/* RN-web renders ActivityIndicator as role="progressbar": it carries the accessible name. */}
      <ActivityIndicator color={colors.primary} accessibilityLabel={`Loading ${label}`} />
      <Text style={s.placeholderText}>Loading {label}…</Text>
    </View>
  );
}

function deferred<P extends object>(
  load: () => Promise<{ default: ComponentType<P> }>,
  height: number | ((props: P) => number),
  label: string,
) {
  const Lazy = React.lazy(load);
  function DeferredVisualization(props: P) {
    const h = typeof height === "function" ? height(props) : height;
    return (
      <Suspense fallback={<VisualPlaceholder height={h} label={label} />}>
        <Lazy {...props} />
      </Suspense>
    );
  }
  DeferredVisualization.displayName = `Deferred(${label})`;
  return DeferredVisualization;
}

// One dynamic import for every three.js canvas (see ThreeCanvases.tsx): three.js
// stays in a single lazy chunk instead of being hoisted into the common chunk.
const loadThree = () => import("./ThreeCanvases");

export const WaterfallPhaseCanvas = deferred<ComponentProps<typeof WaterfallPhaseCanvasType>>(
  () => loadThree().then((m) => ({ default: m.WaterfallPhaseCanvas })),
  300,
  "phase pipeline",
);
export const ScrumDigitalTwinCanvas = deferred<ComponentProps<typeof ScrumDigitalTwinCanvasType>>(
  () => loadThree().then((m) => ({ default: m.ScrumDigitalTwinCanvas })),
  420,
  "sprint digital twin",
);
export const KanbanDigitalTwinCanvas = deferred<ComponentProps<typeof KanbanDigitalTwinCanvasType>>(
  () => loadThree().then((m) => ({ default: m.KanbanDigitalTwinCanvas })),
  400,
  "board digital twin",
);
export const DependencyFlowGraph = deferred<ComponentProps<typeof DependencyFlowGraphType>>(
  () => import("./DependencyFlowGraph"),
  (p) => p.height ?? 480,
  "dependency graph",
);

const s = StyleSheet.create({
  placeholder: {
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.sm,
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radius.lg,
    marginVertical: spacing.sm,
  },
  placeholderText: { ...font.small, color: colors.textMuted },
});
