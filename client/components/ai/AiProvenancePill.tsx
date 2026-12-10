/**
 * AiProvenancePill — says whether a result is AI-generated or deterministic
 * (DAA engine), and why AI was not used when the optional AI layer failed.
 */
import React from "react";
import { View, Text, StyleSheet } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { colors, radius } from "@/theme";
import { aiReasonText } from "@/utils/aiRequest";

export default function AiProvenancePill({ aiEnhanced, reason }: { aiEnhanced?: boolean; reason?: string | null }) {
  if (aiEnhanced) {
    return (
      <View style={[s.pill, { backgroundColor: colors.accentSoft }]} accessibilityLabel="AI-enhanced explanation; scores are deterministic">
        <Ionicons name="sparkles" size={10} color={colors.accentDark} />
        <Text style={[s.txt, { color: colors.accentDark }]}>AI-enhanced</Text>
      </View>
    );
  }
  const why = aiReasonText(reason);
  const label = why ? `Deterministic (not AI) · ${why.title}` : "Deterministic (not AI)";
  return (
    <View style={[s.pill, { backgroundColor: colors.primarySoft }]} accessibilityLabel={why ? `${label}. ${why.detail}` : label}>
      <Ionicons name="git-network-outline" size={10} color={colors.primary} />
      <Text style={[s.txt, { color: colors.primary }]}>{label}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  pill: { flexDirection: "row", alignItems: "center", gap: 3, borderRadius: radius.pill, paddingHorizontal: 6, paddingVertical: 2, alignSelf: "flex-start" },
  txt: { fontSize: 9, fontWeight: "700" },
});
