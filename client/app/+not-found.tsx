/**
 * app/+not-found.tsx — NEXUSFLOW Phase 5 (Tasks 3 & 16)
 * Branded missing-route screen. Replaces Expo Router's default page, which
 * printed the full URL and overflowed narrow (320 px) screens. Works for
 * signed-in and signed-out users; never echoes the requested path.
 */
import React from "react";
import { View, Text, StyleSheet } from "react-native";
import { Stack, useRouter } from "expo-router";
import NexusFlowLogo from "@/components/branding/NexusFlowLogo";
import { Button } from "@/components/ui";
import { useAuth } from "@/context/AuthContext";
import { colors, spacing } from "@/theme";

export default function NotFoundScreen() {
  const router = useRouter();
  const { token } = useAuth();
  const home = token ? "/dashboard" : "/login";
  return (
    <View style={s.wrap} accessibilityRole="none">
      <Stack.Screen options={{ title: "Page not found" }} />
      <NexusFlowLogo size={88} />
      <Text style={s.title} accessibilityRole="header">Page not found</Text>
      <Text style={s.body}>This page does not exist or may have moved.</Text>
      <Button
        title={token ? "Go to dashboard" : "Go to sign in"}
        icon="arrow-back"
        onPress={() => router.replace(home as never)}
        style={{ marginTop: spacing.lg, alignSelf: "center" }}
      />
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { flex: 1, alignItems: "center", justifyContent: "center", padding: spacing.xl, backgroundColor: colors.bg, gap: spacing.sm },
  title: { fontSize: 22, fontWeight: "800", color: colors.text, textAlign: "center" },
  body: { fontSize: 14, color: colors.textMuted, textAlign: "center", maxWidth: 360 },
});
