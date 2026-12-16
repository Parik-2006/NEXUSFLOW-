/**
 * UI correction 2026-12-16: workspace tutorials (Classic, Waterfall, Scrum).
 * They were reachable only through an Overview banner, never opened after
 * project creation, and the Scrum stepper rendered as stretched ovals on web.
 * Browser-level verification was done with Playwright (all three methodologies,
 * creation → auto-open → navigate → finish → no auto-reopen → Guide button).
 * These source-contract tests keep the wiring from silently regressing.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const read = (p: string) => fs.readFileSync(path.join(import.meta.dirname, "..", p), "utf8");

describe("workspace tutorial wiring", () => {
  test("creating a project marks its tutorial pending and opens the new workspace", () => {
    const src = read("components/CreateTeamModal.tsx");
    const pending = src.indexOf("markGuidePending(created._id)");
    const push = src.indexOf("router.push(`/team/${created._id}`");
    assert.ok(pending > 0 && push > pending, "pending marker must be stored before navigating");
  });

  test("workspace header offers the Guide for Classic, Waterfall and Scrum", () => {
    const src = read("app/team/[teamId].tsx");
    assert.match(src, /isClassic \? "CLASSIC" : isScrum \? "SCRUM" : isWaterfall \? "WATERFALL" : null/);
    assert.match(src, /<WorkspaceGuide[\s\S]*?methodology=\{guideMethodology\}/);
  });

  test("auto-open only when pending and not yet seen; closing marks it seen", () => {
    const util = read("utils/workspaceGuide.ts");
    assert.match(util, /pending === "1" && seen !== "1"/);
    const comp = read("components/workspace/WorkspaceGuide.tsx");
    assert.match(comp, /shouldAutoOpenGuide\(teamId\)/);
    assert.match(comp, /const close = \(\) => \{\s*setOpen\(false\);\s*markGuideSeen\(teamId\)/);
    for (const m of ["ClassicGuideModal", "WaterfallGuideModal", "ScrumGuideModal"]) assert.match(comp, new RegExp(`<${m} \\{\\.\\.\\.modalProps\\} />`));
  });

  test("every tutorial keeps Previous, Next/Finish, progress and Skip", () => {
    const classic = read("components/ClassicGuideModal.tsx");
    assert.match(classic, /Previous/); assert.match(classic, /isLastStep \? "Finish" : "Next"/);
    assert.match(classic, /Step \{currentStepIndex \+ 1\} of/); assert.match(classic, /accessibilityLabel="Skip tutorial"/);
    const wf = read("components/WaterfallGuideModal.tsx");
    assert.match(wf, /accessibilityLabel="Previous tab"/); assert.match(wf, /accessibilityLabel="Next tab"/);
    assert.match(wf, /Tab \{tabIndex \+ 1\} of \{tabCount\}/); assert.match(wf, /accessibilityLabel="Skip tutorial"/);
    const scrum = read("components/ScrumGuideModal.tsx");
    assert.match(scrum, /Previous/); assert.match(scrum, /accessibilityLabel="Finish tutorial"/);
    assert.match(scrum, /Step \{selectedStep\} of \{SCRUM_STEPS\.length\}/); assert.match(scrum, /accessibilityLabel="Skip tutorial"/);
  });

  test("Scrum stepper does not stretch to fill the modal on web", () => {
    const scrum = read("components/ScrumGuideModal.tsx");
    assert.match(scrum, /style=\{s\.stepperScroll\}/);
    assert.match(scrum, /stepperScroll: \{ flexGrow: 0, flexShrink: 0 \}/);
  });
});

describe("login logo alignment", () => {
  test("logo is centred within the brand panel on every layout", () => {
    const src = read("app/(auth)/login.tsx");
    assert.match(src, /<NexusFlowLogo variant="primary" size=\{logoSize\} style=\{\{ alignSelf: "center"/);
    assert.doesNotMatch(src, /isNarrow \? "center" : "flex-start"/);
  });
});
