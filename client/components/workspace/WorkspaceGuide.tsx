/**
 * Workspace header "Guide" button + the methodology's interactive tutorial
 * (Classic, Waterfall or Scrum). Opens automatically once after project
 * creation (see utils/workspaceGuide) and can be reopened at any time.
 */
import React, { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { colors, radius } from "@/theme";
import ClassicGuideModal from "@/components/ClassicGuideModal";
import WaterfallGuideModal from "@/components/WaterfallGuideModal";
import ScrumGuideModal from "@/components/ScrumGuideModal";
import { markGuideSeen, shouldAutoOpenGuide } from "@/utils/workspaceGuide";

export type GuideMethodology = "CLASSIC" | "WATERFALL" | "SCRUM";

type Props = {
  teamId: string;
  methodology: GuideMethodology;
  onNavigateTab: (tabKey: string, section?: string) => void;
  compact?: boolean;
};

export default function WorkspaceGuide({ teamId, methodology, onNavigateTab, compact }: Props) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let alive = true;
    shouldAutoOpenGuide(teamId).then((yes) => { if (alive && yes) setOpen(true); }).catch(() => {});
    return () => { alive = false; };
  }, [teamId]);

  const close = () => {
    setOpen(false);
    markGuideSeen(teamId).catch(() => {});
  };

  const modalProps = { visible: open, onClose: close, onNavigateTab };

  return (
    <>
      <Pressable
        onPress={() => setOpen(true)}
        style={s.btn}
        hitSlop={6}
        accessibilityRole="button"
        accessibilityLabel={`Open the ${methodology.toLowerCase()} workspace guide`}
      >
        <Ionicons name="school-outline" size={16} color={colors.primary} />
        {!compact && <Text style={s.txt}>Guide</Text>}
      </Pressable>
      {methodology === "CLASSIC" && <ClassicGuideModal {...modalProps} />}
      {methodology === "WATERFALL" && <WaterfallGuideModal {...modalProps} />}
      {methodology === "SCRUM" && <ScrumGuideModal {...modalProps} />}
    </>
  );
}

const s = StyleSheet.create({
  btn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    height: 34,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  txt: { fontSize: 13, fontWeight: "700", color: colors.primary },
});
