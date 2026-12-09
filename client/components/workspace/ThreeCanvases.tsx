/**
 * client/components/workspace/ThreeCanvases.tsx
 *
 * Phase 5.1 (Task 6): single dynamic-import entry for the three.js
 * visualizations. Metro hoists a module shared by more than one async chunk
 * into the common chunk that every route downloads; importing all three.js
 * canvases through this one module keeps three.js in one lazily loaded chunk.
 * Only LazyVisualizations.tsx should import this file (dynamically).
 */
export { default as WaterfallPhaseCanvas } from "./WaterfallPhaseCanvas";
export { default as ScrumDigitalTwinCanvas } from "./ScrumDigitalTwinCanvas";
export { default as KanbanDigitalTwinCanvas } from "./KanbanDigitalTwinCanvas";
