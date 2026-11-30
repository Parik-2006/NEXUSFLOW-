import React, { useEffect, useMemo, useState, useCallback } from "react";
import { View, Text, StyleSheet, ScrollView, Pressable, Platform } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAuth } from "@/context/AuthContext";
import { useTeams } from "@/hooks/useTeams";
import { Avatar, Button, Card, Field, Chip, Badge, StatCard } from "@/components/ui";
import ImageUploader from "@/components/ImageUploader";
import TrashPanel from "@/components/TrashPanel";
import FloatingBackground from "@/components/FloatingBackground";
import { ModalSheet, useConfirm, useToast } from "@/components/feedback";
import { colors, spacing, radius, font, layout, glass, shadow } from "@/theme";
import { API_BASE_URL } from "@/utils/api";
import { errorMessage } from "../../types/api";

const SKILL_OPTIONS = [
  "Frontend", "Backend", "Full Stack",
  "JavaScript", "TypeScript", "React", "Node.js", "Python", "Java", "C++",
  "SQL", "PostgreSQL", "MongoDB", "Database Design",
  "Docker", "Kubernetes", "CI/CD", "AWS", "Azure",
  "Testing", "Automation", "UI/UX",
  "AI/ML", "Deep Learning", "Generative AI", "LLMs", "RAG", "AI Agents",
  "Prompt Engineering", "LLMOps", "Context Engineering", "Multimodal AI", "Model Evaluation",
  "Cyber Security", "Network Security", "Secure Coding", "Authentication", "Cryptography",
  "Blockchain", "Web3", "Smart Contracts",
  "Requirements Engineering", "Documentation",
];
const EXPERIENCE = ["Junior", "Mid-level", "Senior", "Lead", "Principal"];

type ProfileDraft = {
  name: string;
  role: string;
  bio: string;
  skills: string[];
  experience: string;
  image: string | null;
};

type VerificationRecord = {
  skill: string;
  verified: boolean;
  score: number;
  totalQuestions: number;
  createdAt?: string;
};

// Web-only gradient cover; solid fallback on native.
const coverStyle = Platform.OS === "web"
  ? ({ backgroundImage: `linear-gradient(135deg, ${colors.primary} 0%, ${colors.accent} 100%)` } as any)
  : { backgroundColor: colors.primary };

export default function Profile() {
  const { user, token, signOut, updateProfile, refreshProfile } = useAuth();
  const { teams } = useTeams();
  const confirm = useConfirm();
  const toast = useToast();
  const router = useRouter();
  const insets = useSafeAreaInsets();

  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState<ProfileDraft>({
    name: user?.name || "",
    role: user?.role || "Product Builder",
    bio: user?.bio || "",
    skills: user?.skills || ["Frontend"],
    experience: user?.experience || "Mid-level",
    image: user?.avatar || null,
  });

  // FIX 1: Fetch verification records from backend for verified badge display
  const [verifications, setVerifications] = useState<VerificationRecord[]>([]);

  const fetchVerifications = useCallback(async () => {
    if (!token) return;
    try {
      const res = await fetch(`${API_BASE_URL}/api/skills/verifications`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const arr = await res.json();
        if (Array.isArray(arr)) {
          // Build latest verification per skill
          const map = new Map<string, VerificationRecord>();
          for (const v of arr) {
            const k = String(v.skill || "").trim();
            if (!k) continue;
            const cur = map.get(k);
            if (!cur || new Date(v.createdAt) > new Date(cur.createdAt ?? 0)) {
              map.set(k, {
                skill: k,
                verified: v.verified,
                score: v.score,
                totalQuestions: v.totalQuestions,
                createdAt: v.createdAt,
              });
            }
          }
          setVerifications(Array.from(map.values()));
        }
      }
    } catch {
      // Non-fatal
    }
  }, [token]);

  useEffect(() => {
    fetchVerifications();
  }, [fetchVerifications]);

  // FIX 1: Build a set of verified skill names for badge display
  const verifiedSkillSet = useMemo(() => {
    const set = new Set<string>();
    for (const v of verifications) {
      if (v.verified) set.add(v.skill);
    }
    return set;
  }, [verifications]);

  // FIX 1: Merge user.skills with verified skills to produce a complete skill list
  const displaySkills = useMemo(() => {
    const allSkills = new Set<string>(user?.skills || []);
    // Add verified skills that might not be in user.skills yet (edge case)
    for (const v of verifications) {
      if (v.verified) allSkills.add(v.skill);
    }
    return Array.from(allSkills);
  }, [user?.skills, verifications]);

  // Sync draft when user changes
  useEffect(() => {
    if (user) {
      setDraft({
        name: user.name || "",
        role: user.role || "Product Builder",
        bio: user.bio || "",
        skills: user.skills || ["Frontend"],
        experience: user.experience || "Mid-level",
        image: user.avatar || null,
      });
    }
  }, [user]);

  const stats = useMemo(() => {
    const totalTasks = teams.reduce((s, t) => s + (t.taskCount ?? 0), 0);
    const totalDone = teams.reduce((s, t) => s + (t.doneCount ?? 0), 0);
    const completion = totalTasks ? Math.round((totalDone / totalTasks) * 100) : 0;
    return { teams: teams.length, totalTasks, totalDone, completion };
  }, [teams]);

  const openEdit = () => {
    setDraft({
      name: user?.name || "",
      role: user?.role || "Product Builder",
      bio: user?.bio || "",
      skills: user?.skills || ["Frontend"],
      experience: user?.experience || "Mid-level",
      image: user?.avatar || null,
    });
    setEditing(true);
  };

  const save = async () => {
    if (!draft.name.trim()) {
      toast("Name cannot be empty", "error");
      return;
    }

    setSaving(true);
    try {
      await updateProfile({
        name: draft.name.trim(),
        avatar: draft.image || "",
        role: draft.role.trim() || "Product Builder",
        bio: draft.bio.trim(),
        experience: draft.experience,
        skills: draft.skills,
      });
      setEditing(false);
      toast("Profile updated & synchronized across all workspaces!", "success");
    } catch (e) {
      toast(errorMessage(e, "") || "Failed to update profile", "error");
    } finally {
      setSaving(false);
    }
  };

  const toggleSkill = (sk: string) =>
    setDraft((d) => ({ ...d, skills: d.skills.includes(sk) ? d.skills.filter((x) => x !== sk) : [...d.skills, sk] }));

  const onSignOut = async () => {
    const ok = await confirm({ title: "Sign out?", message: "You'll need to sign in again to access your workspaces.", confirmLabel: "Sign out", destructive: true });
    if (ok) signOut();
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <FloatingBackground />
      <ScrollView contentContainerStyle={[s.scroll, { paddingTop: insets.top + spacing.lg, paddingBottom: 60 }]}>
        <View style={s.container}>
          {/* Identity — cover banner + circular photo + glass body */}
          <View style={s.identityCard}>
            <View style={[s.cover, coverStyle]} />
            <View style={[s.glassBody, glass as any]}>
              <View style={s.identityTop}>
                <View style={s.avatarWrap}>
                  <Avatar name={user?.name ?? "User"} size={92} image={user?.avatar || null} />
                </View>
                <Button title="Edit Profile" icon="create-outline" variant="secondary" small onPress={openEdit} />
              </View>
              <Text style={font.h2}>{user?.name ?? "User"}</Text>
              <Text style={s.role}>{user?.role || "Product Builder"}</Text>
              {user?.bio ? <Text style={s.bio}>{user.bio}</Text> : <Text style={s.bioEmpty}>Add a short bio to tell your team what you do.</Text>}
              <View style={s.metaRow}>
                <View style={s.metaItem}><Ionicons name="mail-outline" size={15} color={colors.textMuted} /><Text style={s.metaTxt}>{user?.email ?? "—"}</Text></View>
                <View style={s.metaItem}><Ionicons name="ribbon-outline" size={15} color={colors.textMuted} /><Text style={s.metaTxt}>{user?.experience || "Mid-level"}</Text></View>
              </View>
            </View>
          </View>

          {/* Statistics */}
          <View style={s.statsGrid}>
            <StatCard icon="people" label="Teams" value={stats.teams} color={colors.primary} />
            <StatCard icon="list" label="Tasks" value={stats.totalTasks} color={colors.greedy} />
            <StatCard icon="checkmark-done" label="Completion" value={`${stats.completion}%`} color={colors.success} />
          </View>

          {/* Skills — FIX 1: Show verified badges */}
          <Card style={{ gap: spacing.sm }}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <Text style={font.h3}>Skills</Text>
              {verifiedSkillSet.size > 0 && (
                <View style={s.verifiedCountBadge}>
                  <Ionicons name="shield-checkmark" size={12} color={colors.success} />
                  <Text style={s.verifiedCountTxt}>{verifiedSkillSet.size} Verified</Text>
                </View>
              )}
            </View>
            {displaySkills.length === 0 ? (
              <Text style={s.muted}>No skills added yet.</Text>
            ) : (
              <View style={s.tagRow}>
                {displaySkills.map((sk) => {
                  const isVerified = verifiedSkillSet.has(sk);
                  return (
                    <View key={sk} style={[s.skillBadge, isVerified && s.skillBadgeVerified]}>
                      {isVerified && (
                        <Ionicons name="checkmark-circle" size={13} color={colors.success} />
                      )}
                      <Text style={[s.skillBadgeTxt, isVerified && s.skillBadgeTxtVerified]}>
                        {sk}
                      </Text>
                      {isVerified && (
                        <Text style={s.verifiedLabel}>Verified</Text>
                      )}
                    </View>
                  );
                })}
              </View>
            )}
          </Card>

          {/* Team memberships */}
          <Card style={{ gap: spacing.sm }}>
            <Text style={font.h3}>Team memberships</Text>
            {teams.length === 0 ? (
              <Text style={s.muted}>You're not part of any team yet.</Text>
            ) : (
              teams.map((t) => (
                <Pressable key={t._id} style={s.row} onPress={() => router.push({ pathname: "/team/[teamId]", params: { teamId: t._id } })}>
                  <Avatar name={t.name} size={34} image={t.logo} />
                  <View style={{ flex: 1 }}>
                    <Text style={s.rowTitle}>{t.name}</Text>
                    <Text style={s.rowSub}>{t.members?.length ?? 0} members · {t.taskCount} tasks</Text>
                  </View>
                  <Ionicons name="chevron-forward" size={18} color={colors.textFaint} />
                </Pressable>
              ))
            )}
          </Card>

          {/* Projects worked on */}
          <Card style={{ gap: spacing.sm }}>
            <Text style={font.h3}>Projects</Text>
            {teams.length === 0 ? (
              <Text style={s.muted}>Projects you contribute to will appear here.</Text>
            ) : (
              <View style={s.tagRow}>
                {teams.map((t) => (
                  <View key={t._id} style={s.projectChip}>
                    <View style={[s.projectDot, { backgroundColor: t.doneCount === t.taskCount && t.taskCount > 0 ? colors.success : colors.accent }]} />
                    <Text style={s.projectTxt}>{t.name}</Text>
                  </View>
                ))}
              </View>
            )}
          </Card>

          {/* Documentation & Insights Links */}
          <Pressable style={s.linkRow} onPress={() => router.push("/skill-verification")}>
            <View style={[s.linkIcon, { backgroundColor: colors.successSoft }]}><Ionicons name="school-outline" size={18} color={colors.success} /></View>
            <View style={{ flex: 1 }}>
              <Text style={s.linkTitle}>Skill Verification</Text>
              <Text style={s.linkSub}>Verify your skills with AI-generated quizzes</Text>
            </View>
            <Ionicons name="chevron-forward" size={18} color={colors.textFaint} />
          </Pressable>

          <Pressable style={s.linkRow} onPress={() => router.push("/global-chat")}>
            <View style={[s.linkIcon, { backgroundColor: colors.infoSoft }]}><Ionicons name="chatbubbles-outline" size={18} color={colors.info} /></View>
            <View style={{ flex: 1 }}>
              <Text style={s.linkTitle}>Global Chat</Text>
              <Text style={s.linkSub}>Chat with all NEXUSFLOW users</Text>
            </View>
            <Ionicons name="chevron-forward" size={18} color={colors.textFaint} />
          </Pressable>

          <Pressable style={s.linkRow} onPress={() => router.push("/docs")}>
            <View style={[s.linkIcon, { backgroundColor: colors.accentSoft }]}><Ionicons name="book-outline" size={18} color={colors.accentDark} /></View>
            <View style={{ flex: 1 }}>
              <Text style={s.linkTitle}>Documentation & Architecture</Text>
              <Text style={s.linkSub}>Explore NEXUSFLOW 2.0 systems, AI Fallback, DAA & JWT</Text>
            </View>
            <Ionicons name="chevron-forward" size={18} color={colors.textFaint} />
          </Pressable>

          <Pressable style={s.linkRow} onPress={() => router.push("/daa-insights")}>
            <View style={[s.linkIcon, { backgroundColor: colors.primarySoft }]}><Ionicons name="school-outline" size={18} color={colors.primary} /></View>
            <View style={{ flex: 1 }}>
              <Text style={s.linkTitle}>DAA Insights</Text>
              <Text style={s.linkSub}>How the algorithms power NexusFlow — for demos & mentors</Text>
            </View>
            <Ionicons name="chevron-forward" size={18} color={colors.textFaint} />
          </Pressable>

          <TrashPanel />

          <Button title="Sign out" icon="log-out-outline" variant="secondary" onPress={onSignOut} />
        </View>
      </ScrollView>

      <ModalSheet visible={editing} onClose={() => setEditing(false)} title="Edit profile">
        <ImageUploader label="Profile photo" value={draft.image} onChange={(img) => setDraft((d) => ({ ...d, image: img }))} shape="circle" size={88} />
        <Field label="Display Name" placeholder="Your name" value={draft.name} onChangeText={(v) => setDraft((d) => ({ ...d, name: v }))} icon="person-outline" />
        <Field label="Role" placeholder="e.g. Senior Frontend Engineer" value={draft.role} onChangeText={(v) => setDraft((d) => ({ ...d, role: v }))} icon="briefcase-outline" />
        <Field label="Bio" placeholder="A sentence or two about your work and focus." value={draft.bio} onChangeText={(v) => setDraft((d) => ({ ...d, bio: v }))} multiline />
        <View style={{ gap: 8 }}>
          <Text style={s.fieldLabel}>Experience</Text>
          <View style={s.tagRow}>
            {EXPERIENCE.map((e) => <Chip key={e} label={e} active={draft.experience === e} color={colors.primary} onPress={() => setDraft((d) => ({ ...d, experience: e }))} />)}
          </View>
        </View>
        <View style={{ gap: 8 }}>
          <Text style={s.fieldLabel}>Skills</Text>
          <View style={s.tagRow}>
            {SKILL_OPTIONS.map((sk) => <Chip key={sk} label={sk} active={draft.skills.includes(sk)} color={colors.accentDark} onPress={() => toggleSkill(sk)} />)}
          </View>
        </View>
        <Button title="Save changes" icon="checkmark" onPress={save} loading={saving} style={{ marginTop: spacing.sm }} />
      </ModalSheet>
    </View>
  );
}

const s = StyleSheet.create({
  scroll: { paddingHorizontal: spacing.lg, alignItems: "center" },
  container: { width: "100%", maxWidth: layout.narrow + 120, gap: spacing.lg },

  identityCard: { borderRadius: radius.xl, overflow: "hidden", borderWidth: 1, borderColor: colors.border, ...(shadow.md as object) },
  cover: { height: 110 },
  glassBody: { padding: spacing.lg, gap: 6, marginTop: -1 },
  identityTop: { flexDirection: "row", alignItems: "flex-end", justifyContent: "space-between", marginTop: -64, marginBottom: 6 },
  avatarWrap: { borderWidth: 4, borderColor: colors.surface, borderRadius: 999, backgroundColor: colors.surface, ...(shadow.sm as object) },
  role: { fontSize: 13, color: colors.accentDark, fontWeight: "700", marginTop: 1 },
  bio: { fontSize: 14, color: colors.text, lineHeight: 21, marginTop: 6 },
  bioEmpty: { fontSize: 13, color: colors.textFaint, fontStyle: "italic", marginTop: 6 },
  metaRow: { flexDirection: "row", flexWrap: "wrap", gap: spacing.md, marginTop: 10 },
  metaItem: { flexDirection: "row", alignItems: "center", gap: 6 },
  metaTxt: { fontSize: 13, color: colors.textMuted, fontWeight: "500" },

  statsGrid: { flexDirection: "row", gap: spacing.sm },

  muted: { fontSize: 13, color: colors.textMuted },
  tagRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },

  // FIX 1: Skill badge styles with verified state
  skillBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingVertical: 5,
    paddingHorizontal: 10,
    borderRadius: radius.pill,
    backgroundColor: colors.accentSoft,
    borderWidth: 1,
    borderColor: colors.accentBorder || colors.border,
  },
  skillBadgeVerified: {
    backgroundColor: colors.successSoft,
    borderColor: colors.success,
  },
  skillBadgeTxt: {
    fontSize: 12,
    fontWeight: "700",
    color: colors.accentDark,
  },
  skillBadgeTxtVerified: {
    color: colors.success,
  },
  verifiedLabel: {
    fontSize: 10,
    fontWeight: "800",
    color: colors.success,
    textTransform: "uppercase",
    letterSpacing: 0.3,
  },
  verifiedCountBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingVertical: 3,
    paddingHorizontal: 8,
    borderRadius: radius.pill,
    backgroundColor: colors.successSoft,
  },
  verifiedCountTxt: {
    fontSize: 11,
    fontWeight: "700",
    color: colors.success,
  },

  row: { flexDirection: "row", alignItems: "center", gap: spacing.md, paddingVertical: 8 },
  rowTitle: { fontSize: 14, fontWeight: "700", color: colors.text },
  rowSub: { fontSize: 12, color: colors.textMuted, marginTop: 1 },

  projectChip: { flexDirection: "row", alignItems: "center", gap: 7, backgroundColor: colors.surfaceAlt, borderRadius: radius.pill, paddingVertical: 6, paddingHorizontal: 12, borderWidth: 1, borderColor: colors.border },
  projectDot: { width: 8, height: 8, borderRadius: 4 },
  projectTxt: { fontSize: 13, fontWeight: "600", color: colors.text },

  linkRow: { flexDirection: "row", alignItems: "center", gap: spacing.md, backgroundColor: colors.surface, borderRadius: radius.lg, padding: spacing.md, borderWidth: 1, borderColor: colors.border },
  linkIcon: { width: 36, height: 36, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  linkTitle: { fontSize: 14, fontWeight: "700", color: colors.text },
  linkSub: { fontSize: 12, color: colors.textMuted, marginTop: 1 },

  fieldLabel: { fontSize: 13, fontWeight: "700", color: colors.text },
});
