/**
 * AiUnavailableNotice — shown in place of an AI answer when no free provider
 * answered. States the actual reason (quota, rate limit, provider down, no
 * eligible free model, configuration missing, timeout) without provider error
 * text, keys or infrastructure detail, and reminds the user that the
 * deterministic features keep working. Cream / beige / muted teal theme.
 */
import React from "react";
import { View, Text, StyleSheet } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { colors, spacing, radius } from "@/theme";
import { aiReasonText, describeAiStatus } from "@/utils/aiRequest";

const ICONS: Record<string, keyof typeof Ionicons.glyphMap> = {
  quota_exhausted: "hourglass-outline",
  rate_limited: "speedometer-outline",
  provider_unavailable: "cloud-offline-outline",
  no_eligible_model: "pricetag-outline",
  configuration_missing: "construct-outline",
  timeout: "time-outline",
};

export default function AiUnavailableNotice({ status, reason, retryAfterMs }: { status: string; reason?: string | null; retryAfterMs?: number | null }) {
  const known = aiReasonText(reason);
  const title = known?.title ?? "AI unavailable";
  const detail = known?.detail ?? describeAiStatus(status, retryAfterMs);
  const wait = retryAfterMs && retryAfterMs > 0 ? ` Try again in about ${Math.ceil(retryAfterMs / 1000)} s.` : "";
  return (
    <View style={s.card} accessibilityRole="alert" accessibilityLabel={`${title}. ${detail}`}>
      <View style={s.row}>
        <View style={s.icon}>
          <Ionicons name={(reason && ICONS[reason]) || "information-circle-outline"} size={16} color={colors.primary} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={s.title}>{title}</Text>
          <Text style={s.detail}>{detail}{wait}</Text>
          <Text style={s.foot}>No AI answer was generated. Tasks, DAA analysis, project health and collaboration keep working normally.</Text>
        </View>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  card: { backgroundColor: colors.surfaceAlt, borderColor: colors.primaryBorder, borderWidth: 1, borderRadius: radius.md, padding: spacing.md },
  row: { flexDirection: "row", gap: spacing.sm, alignItems: "flex-start" },
  icon: { width: 28, height: 28, borderRadius: radius.pill, backgroundColor: colors.primarySoft, alignItems: "center", justifyContent: "center" },
  title: { color: colors.primary, fontWeight: "700", fontSize: 13, marginBottom: 2 },
  detail: { color: colors.text, fontSize: 13, lineHeight: 18 },
  foot: { color: colors.textMuted, fontSize: 12, lineHeight: 16, marginTop: spacing.xs },
});
