import React, { useEffect, useState } from "react";
import { View, Text, StyleSheet, ScrollView, KeyboardAvoidingView, Platform, Pressable } from "react-native";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useAuth } from "@/context/AuthContext";
import { Field, Button } from "@/components/ui";
import NexusFlowLogo from "@/components/branding/NexusFlowLogo";
import { useToast } from "@/components/feedback";
import { colors, spacing, radius, font, shadow, layout } from "@/theme";
import { errorMessage } from "../../types/api";
import { API_BASE_URL } from "@/utils/api";

export default function ForgotPassword() {
  const router = useRouter();
  const toast = useToast();
  const { forgotPassword } = useAuth();
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  // Server-reported availability of e-mail recovery (configuration / free quota only).
  const [unavailable, setUnavailable] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    fetch(`${API_BASE_URL}/api/auth/password-recovery-status`)
      .then((r) => (r.ok ? r.json() : null))
      .then((st: unknown) => {
        if (!alive || !st || typeof st !== "object") return;
        const o = st as { available?: unknown; message?: unknown };
        if (o.available === false) setUnavailable(typeof o.message === "string" ? o.message : "Password recovery by e-mail is not available right now.");
      })
      .catch(() => { /* status unknown: the request itself reports problems */ });
    return () => { alive = false; };
  }, []);

  const handleRequest = async () => {
    if (!email.trim()) {
      setErrorMsg("Please enter your email address.");
      toast("Enter your email to continue", "error");
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await forgotPassword(email.trim());
      setSuccessMsg("If an account with that email exists, a reset link has been sent.");
      toast("Request received", "success");
    } catch (e) {
      const msg = errorMessage(e, "") ?? "Failed to send reset link.";
      setErrorMsg(msg);
      toast(msg, "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={s.root}>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={s.scroll} keyboardShouldPersistTaps="handled">
          <NexusFlowLogo size={112} style={{ marginBottom: spacing.md }} />
          <View style={s.card}>
            <Text style={font.h2}>Forgot Password</Text>
            <Text style={s.cardSub}>
              Enter your email and we'll send you a reset link.
            </Text>

            {unavailable && (
              <View style={s.infoBanner} accessibilityRole="alert">
                <Ionicons name="mail-unread-outline" size={16} color={colors.primary} />
                <Text style={s.infoTxt}>{unavailable} Signing in with Google still works if your account uses it.</Text>
              </View>
            )}
            {errorMsg && (
              <View style={s.errorBanner}>
                <Ionicons name="alert-circle" size={16} color={colors.danger} />
                <Text style={s.errorTxt}>{errorMsg}</Text>
              </View>
            )}
            {successMsg && (
              <View style={s.successBanner}>
                <Ionicons name="checkmark-circle" size={16} color={colors.success} />
                <Text style={s.successTxt}>{successMsg}</Text>
              </View>
            )}

            <View style={{ gap: spacing.md, marginTop: spacing.md }}>
              <Field
                label="Email"
                icon="mail-outline"
                placeholder="you@company.com"
                autoCapitalize="none"
                autoComplete="email"
                keyboardType="email-address"
                value={email}
                onChangeText={(v) => { setEmail(v); setErrorMsg(null); }}
              />
              <Button title="Send Reset Link" icon="send" onPress={handleRequest} loading={busy} disabled={Boolean(unavailable)} />
            </View>

            <Pressable style={s.backBtn} onPress={() => router.back()} hitSlop={8}>
              <Text style={s.backTxt}>Back to Login</Text>
            </Pressable>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  scroll: { flexGrow: 1, justifyContent: "center", alignItems: "center", padding: spacing.xl },
  card: {
    width: "100%", maxWidth: 400, backgroundColor: colors.surface,
    borderRadius: radius.xl, padding: spacing.xl, borderWidth: 1, borderColor: colors.border,
    ...(shadow.lg as object),
  },
  cardSub: { fontSize: 13, color: colors.textMuted, marginTop: 2 },
  errorBanner: { flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: colors.dangerSoft, padding: spacing.sm, borderRadius: radius.md, marginTop: spacing.sm, borderWidth: 1, borderColor: colors.danger + "33" },
  errorTxt: { fontSize: 12.5, color: colors.danger, fontWeight: "600", flex: 1 },
  infoBanner: { flexDirection: "row", alignItems: "flex-start", gap: 8, backgroundColor: colors.surfaceAlt, padding: spacing.sm, borderRadius: radius.md, marginTop: spacing.sm, borderWidth: 1, borderColor: colors.primaryBorder },
  infoTxt: { fontSize: 12.5, color: colors.text, flex: 1, lineHeight: 18 },
  successBanner: { flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: colors.successSoft || colors.success + "22", padding: spacing.sm, borderRadius: radius.md, marginTop: spacing.sm, borderWidth: 1, borderColor: colors.success + "44" },
  successTxt: { fontSize: 12.5, color: colors.success, fontWeight: "600", flex: 1 },
  backBtn: { alignItems: "center", justifyContent: "center", paddingVertical: 12, borderRadius: radius.md, marginTop: spacing.md },
  backTxt: { fontSize: 14, fontWeight: "700", color: colors.primary },
});
