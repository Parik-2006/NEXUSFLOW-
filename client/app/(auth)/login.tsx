import { useState, useEffect } from "react";
import { View, Text, StyleSheet, KeyboardAvoidingView, Platform, Pressable, ScrollView, useWindowDimensions } from "react-native";
import NexusFlowLogo from "@/components/branding/NexusFlowLogo";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useAuth } from "@/context/AuthContext";
import { Field, Button } from "@/components/ui";
import { useToast } from "@/components/feedback";
import { colors, spacing, radius, font, shadow, layout } from "@/theme";
import { getItem } from "@/utils/storage";
import { API_BASE_URL } from "@/utils/api";
import { errorMessage } from "../../types/api";
import { iconName } from "../../types/ui";

const API = API_BASE_URL;

const HIGHLIGHTS = [
  { icon: "sparkles-outline", text: "AI turns a project brief into a ready backlog" },
  { icon: "git-network-outline", text: "Smart sprint, dependency & assignment planning" },
  { icon: "people-outline", text: "Real-time collaboration for your whole team" },
] as const;

const GOOGLE_ERRORS: Record<string, string> = {
  cancelled: "Google sign-in was cancelled.",
  invalid_state: "This sign-in attempt expired. Please try again.",
  state_mismatch: "This sign-in was started in a different browser. Please try again.",
  link_requires_password: "An account with this e-mail already exists. Sign in with your password.",
  email_conflict: "This e-mail is already linked to a different Google account.",
  email_not_verified: "Your Google e-mail address is not verified.",
  exchange_failed: "Google sign-in expired. Please try again.",
};

export default function Login() {
  const { signIn, startGoogleSignIn, authError, clearAuthError } = useAuth();
  const router = useRouter();
  // Responsive brand-mark size: compact on phones, larger on desktop.
  const { width: winWidth } = useWindowDimensions();
  const isNarrow = winWidth < 760;
  const logoSize = isNarrow ? Math.min(150, Math.round(winWidth * 0.4)) : 190;
  const toast = useToast();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!window.location) return;
    // Phase 2: Google callbacks deliver only error codes here (never tokens).
    const params = new URLSearchParams(window.location.search);
    const err = params.get("auth_error") || params.get("error");
    if (err) {
      const msg = GOOGLE_ERRORS[err] ?? "Google sign-in could not be completed. Please try again.";
      setErrorMsg(msg);
      toast(msg, "error");
      window.history.replaceState({}, "", window.location.pathname);
    }
  }, [toast]);

  // A Google code exchange that failed during app initialisation (web).
  useEffect(() => {
    if (!authError) return;
    const msg = GOOGLE_ERRORS[authError] ?? "Google sign-in could not be completed. Please try again.";
    setErrorMsg(msg);
    toast(msg, "error");
    clearAuthError();
  }, [authError, clearAuthError, toast]);

  const onSubmit = async () => {
    if (!email.trim()) {
      setErrorMsg("Please enter your email address.");
      toast("Enter your email to continue", "error");
      return;
    }
    if (!password) {
      setErrorMsg("Please enter your password.");
      toast("Enter your password to continue", "error");
      return;
    }

    setBusy(true);
    setErrorMsg(null);
    try {
      await signIn(email.trim(), password);
      toast("Welcome back!", "success");
    } catch (e) {
      const msg = errorMessage(e, "") ?? "Sign in failed";
      setErrorMsg(msg);
      toast(msg, "error");
    } finally {
      setBusy(false);
    }
  };

  const handleGoogle = async () => {
    setBusy(true);
    setErrorMsg(null);
    try {
      await startGoogleSignIn("/");
    } catch (e) {
      const msg = errorMessage(e, "") ?? "Failed to start Google sign-in.";
      setErrorMsg(msg);
      toast(msg, "error");
      setBusy(false);
    }
  };

  return (
    <View style={s.root}>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={s.scroll} keyboardShouldPersistTaps="handled">
          <View style={s.split}>
            {/* Brand / value panel */}
            <View style={s.brandPane}>
              {/* Official brand mark (contains the NEXUSFLOW wordmark). Centered on
                  narrow screens where the brand pane stacks above the form. */}
              <NexusFlowLogo variant="primary" size={logoSize} style={{ alignSelf: isNarrow ? "center" : "flex-start", marginBottom: spacing.md }} />
              <Text style={s.heroTitle}>Plan less. Ship more.</Text>
              <Text style={s.heroSub}>
                The AI project workspace that plans your sprints, untangles
                dependencies and assigns work to the right people — automatically.
              </Text>
              <View style={{ gap: spacing.md, marginTop: spacing.lg }}>
                {HIGHLIGHTS.map((h) => (
                  <View key={h.text} style={s.highlight}>
                    <View style={s.highlightIcon}><Ionicons name={iconName(h.icon)} size={16} color={colors.accentDark} /></View>
                    <Text style={s.highlightTxt}>{h.text}</Text>
                  </View>
                ))}
              </View>
            </View>

            {/* Auth card */}
            <View style={s.card}>
              <Text style={font.h2}>Welcome back</Text>
              <Text style={s.cardSub}>Sign in to your workspace</Text>

              {errorMsg && (
                <View style={s.errorBanner}>
                  <Ionicons name="alert-circle" size={16} color={colors.danger} />
                  <Text style={s.errorTxt}>{errorMsg}</Text>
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
                  onSubmitEditing={onSubmit}
                />
                <Field
                  label="Password"
                  icon="lock-closed-outline"
                  placeholder="••••••••"
                  passwordToggle
                  value={password}
                  onChangeText={(v) => { setPassword(v); setErrorMsg(null); }}
                  onSubmitEditing={onSubmit}
                />

                <Button title="Login" icon="arrow-forward" onPress={onSubmit} loading={busy} style={{ marginTop: 4 }} />
                <Pressable onPress={handleGoogle} style={[s.googleBtn, busy && s.googleBtnDisabled]}>
                  <Ionicons name="logo-google" size={18} color="#fff" />
                  <Text style={s.googleBtnTxt}>Continue with Google</Text>
                </Pressable>
                <Pressable onPress={() => router.push("/(auth)/forgot-password")} hitSlop={8}>
                  <Text style={s.forgotTxt}>Forgot password?</Text>
                </Pressable>
              </View>

              <View style={s.divider}><View style={s.line} /><Text style={s.dividerTxt}>Don't have an account?</Text><View style={s.line} /></View>
              <Pressable
                style={s.createBtn}
                onPress={() => router.push("/(auth)/signup")}
                hitSlop={8}
              >
                <Text style={s.createBtnTxt}>Create Account</Text>
              </Pressable>
            </View>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  scroll: { flexGrow: 1, justifyContent: "center", alignItems: "center", padding: spacing.xl },
  split: { width: "100%", maxWidth: layout.maxWidth, flexDirection: "row", flexWrap: "wrap", gap: spacing.xxl, alignItems: "center", justifyContent: "center" },

  brandPane: { flex: 1, minWidth: 280, maxWidth: 420, gap: spacing.sm },
  heroTitle: { fontSize: 34, fontWeight: "800", letterSpacing: -1, color: colors.text, lineHeight: 40 },
  heroSub: { fontSize: 15, color: colors.textMuted, lineHeight: 23, marginTop: spacing.sm },
  highlight: { flexDirection: "row", alignItems: "center", gap: 10 },
  highlightIcon: { width: 30, height: 30, borderRadius: 9, backgroundColor: colors.accentSoft, alignItems: "center", justifyContent: "center" },
  highlightTxt: { flex: 1, fontSize: 13.5, color: colors.text, fontWeight: "500" },

  card: {
    width: "100%", maxWidth: 400, backgroundColor: colors.surface,
    borderRadius: radius.xl, padding: spacing.xl, borderWidth: 1, borderColor: colors.border,
    ...(shadow.lg as object),
  },
  cardSub: { fontSize: 13, color: colors.textMuted, marginTop: 2 },

  rowBetween: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  remember: { flexDirection: "row", alignItems: "center", gap: 8 },
  checkbox: { width: 20, height: 20, borderRadius: 6, borderWidth: 1.5, borderColor: colors.borderStrong, alignItems: "center", justifyContent: "center", backgroundColor: colors.surface },
  checkboxOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  rememberTxt: { fontSize: 13, color: colors.textMuted, fontWeight: "600" },
  link: { fontSize: 13, color: colors.primary, fontWeight: "700" },

  divider: { flexDirection: "row", alignItems: "center", gap: 10, marginTop: spacing.lg },
  line: { flex: 1, height: 1, backgroundColor: colors.border },
  dividerTxt: { fontSize: 11, color: colors.textFaint, fontWeight: "700", textTransform: "uppercase", letterSpacing: 0.5 },
  errorBanner: { flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: colors.dangerSoft, padding: spacing.sm, borderRadius: radius.md, marginTop: spacing.sm, borderWidth: 1, borderColor: colors.danger + "33" },
  errorTxt: { fontSize: 12.5, color: colors.danger, fontWeight: "600", flex: 1 },
  createBtn: { alignItems: "center", justifyContent: "center", paddingVertical: 12, borderRadius: radius.md, backgroundColor: colors.surfaceAlt, borderWidth: 1, borderColor: colors.border, marginTop: spacing.md },
  createBtnTxt: { fontSize: 14, fontWeight: "700", color: colors.primary },
  googleBtn: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingVertical: 12, borderRadius: radius.md, backgroundColor: colors.text, marginTop: spacing.sm },
  googleBtnDisabled: { opacity: 0.6 },
  googleBtnTxt: { fontSize: 14, fontWeight: "700", color: "#fff" },
  forgotTxt: { fontSize: 13, color: colors.primary, fontWeight: "700", textAlign: "center", marginTop: spacing.sm },
});
