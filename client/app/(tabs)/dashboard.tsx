import React, { useEffect, useMemo, useState } from "react";
import { View, Text, ScrollView, StyleSheet, Pressable, RefreshControl, useWindowDimensions } from "react-native";
import NexusFlowLogo from "@/components/branding/NexusFlowLogo";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTeams } from "@/hooks/useTeams";
import { useAuth } from "@/context/AuthContext";
import { useInvitations } from "@/hooks/useInvitations";
import {
  Card, Button, StatCard, SkeletonCard, FAB, ProgressBar, AvatarStack, Badge, Avatar, EmptyState,
} from "@/components/ui";
import { useToast, useConfirm } from "@/components/feedback";
import CreateTeamModal from "@/components/CreateTeamModal";
import JoinTeamModal from "@/components/JoinTeamModal";
import DiscoverTeamsModal from "@/components/discovery/DiscoverTeamsModal";
import TeamMenu from "@/components/TeamMenu";
import FloatingBackground from "@/components/FloatingBackground";
import NotificationCenter from "@/components/NotificationCenter";
import { useDashboardSummary } from "@/hooks/useDashboardSummary";
import { getItem } from "@/utils/storage";
import { colors, radius, spacing, font, layout } from "@/theme";
import { iconName } from "../../types/ui";

const QUICK = [
  { tab: "tasks", icon: "list-outline", label: "Tasks", color: colors.greedy },
  { tab: "sprint", icon: "rocket-outline", label: "Sprint", color: colors.knapsack },
  { tab: "graph", icon: "git-network-outline", label: "Graph", color: colors.topo },
  { tab: "chat", icon: "chatbubbles-outline", label: "Chat", color: colors.primary },
] as const;

const ONBOARD = [
  { icon: "people-outline", title: "Create a workspace", desc: "Name your team and the project you're tackling." },
  { icon: "person-add-outline", title: "Invite your team", desc: "Add members with their skills so work routes correctly." },
  { icon: "document-text-outline", title: "Describe the project", desc: "Write a short brief — what you're building and why." },
  { icon: "sparkles-outline", title: "Let AI plan it", desc: "NexusFlow drafts tasks, effort and your first sprint." },
] as const;

export default function Dashboard() {
  const { teams, loading, error, refetch, createTeam, deleteTeam, updateTeam, generateTasks, addMember, removeMember, updateMember } = useTeams();
  const { user } = useAuth();
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const insets = useSafeAreaInsets();
  // Compact brand mark in the header: smaller on phones so actions never overflow.
  const { width: winWidth } = useWindowDimensions();
  const headerLogoSize = winWidth < 480 ? 52 : winWidth < 900 ? 64 : 76;
  const [showCreate, setShowCreate] = useState(false);
  const [showJoin, setShowJoin] = useState(false);
  const [showDiscovery, setShowDiscovery] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  // ── Shared invitation state ─────────────────────────────────────────────────
  // Both the NotificationCenter bell and the JoinTeamModal read from this SAME
  // hook instance. No duplicate invitation documents are created.
  const { invitations, pendingCount, acceptInvitation, rejectInvitation, refresh: refreshInvitations } = useInvitations();

  // Phase 2 (D-19): authoritative, server-computed metrics (never summed or
  // inferred on the client). Unavailable values render as "—", never as 0.
  const teamIds = useMemo(() => teams.map((t) => t._id), [teams]);
  const { summary, loading: summaryLoading, error: summaryError, refresh: refreshSummary } = useDashboardSummary(teamIds);
  const metric = (v: number | undefined | null, fmt: (n: number) => string = String) =>
    summary && typeof v === "number" ? fmt(v) : summaryLoading ? "…" : "—";

  const onRefresh = async () => {
    setRefreshing(true);
    await Promise.all([refetch(), refreshInvitations(), refreshSummary()]);
    setRefreshing(false);
  };

  // After accepting an invitation, refetch the team list so the new team appears
  const handleTeamsRefetch = async () => {
    await refetch();
  };

  const open = (teamId: string, tab?: string) =>
    router.push({ pathname: "/team/[teamId]", params: tab ? { teamId, tab } : { teamId } });

  const currentUserId = (user?._id || user?.id)?.toString();
  const isTeamOwner = (t: any) => Boolean(t.ownerId && currentUserId && t.ownerId.toString() === currentUserId);

  const onDelete = async (id: string, name: string) => {
    const ok = await confirm({
      title: `Delete "${name}"?`,
      message: "The workspace moves to Trash (Profile → Recently deleted) and can be restored during the recovery window.",
      confirmLabel: "Delete Workspace",
      destructive: true,
      requireTypedText: name,
    });
    if (!ok) return;
    const { error } = await deleteTeam(id, name);
    toast(error ?? "Workspace moved to Trash", error ? "error" : "success");
  };

  const greeting = (() => {
    const h = new Date().getHours();
    return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
  })();

  // Real authenticated user's display name. Never fall back to the literal word
  // "there" — derive a name from the email's local-part if the user model has
  // no name field for any reason.
  const displayName =
    (user?.name && String(user.name).trim()) ||
    (user?.email ? String(user.email).split("@")[0] : "").trim() ||
    "friend";

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <FloatingBackground />
      <ScrollView
        contentContainerStyle={[s.scroll, { paddingTop: insets.top + spacing.lg, paddingBottom: 120 }]}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} />}
      >
        <View style={s.container}>
          {/* Header: brand mark left, actions right; greeting underneath */}
          <View style={s.header}>
            <NexusFlowLogo size={headerLogoSize} />
            <View style={{ flex: 1 }} />
            <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flexShrink: 1 }}>
              <Pressable
                onPress={() => router.push("/docs")}
                hitSlop={8}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 5,
                  paddingHorizontal: 12,
                  paddingVertical: 7,
                  borderRadius: radius.pill,
                  backgroundColor: colors.surface,
                  borderWidth: 1,
                  borderColor: colors.border,
                }}
              >
                <Ionicons name="book-outline" size={15} color={colors.primary} />
                <Text style={{ fontSize: 12.5, fontWeight: "700", color: colors.primary }}>Docs</Text>
              </Pressable>

              {/* ── Global Notification Bell (Dashboard) ── */}
              <NotificationCenter
                teamId={undefined}
                invitations={invitations}
                pendingCount={pendingCount}
                onAccept={acceptInvitation}
                onReject={rejectInvitation}
                onTeamsRefetch={handleTeamsRefetch}
              />

              <Pressable onPress={() => router.push("/(tabs)/profile")} hitSlop={8}>
                <Avatar name={user?.name ?? "User"} size={46} image={user?.avatar || null} />
              </Pressable>
            </View>
          </View>
          <View style={s.greetBlock}>
            <Text style={s.greeting}>{greeting},</Text>
            <Text style={font.h1} numberOfLines={2}>{displayName}</Text>
          </View>

          {/* Command-center stats */}
          {summaryError && !summaryLoading ? (
            <View style={s.statsError} accessibilityRole="alert">
              <Ionicons name="cloud-offline-outline" size={16} color={colors.danger} />
              <Text style={s.statsErrorTxt}>Statistics are unavailable right now.</Text>
              <Pressable onPress={refreshSummary} hitSlop={8} accessibilityRole="button" accessibilityLabel="Retry loading statistics">
                <Text style={s.statsRetry}>Retry</Text>
              </Pressable>
            </View>
          ) : null}
          <View style={s.statsGrid}>
            <StatCard icon="people" label="Workspaces" value={metric(summary?.workspaceCount)} color={colors.primary} sub={summary ? "active" : undefined} />
            <StatCard icon="list" label="Open tasks" value={metric(summary?.openTasks)} color={colors.greedy}
              sub={summary ? `${summary.inProgressTasks} in progress · ${summary.blockedTasks} blocked` : undefined} />
            <StatCard icon="person" label="Members" value={metric(summary?.uniqueMemberCount)} color={colors.branch}
              sub={summary ? (summary.placeholderMemberCount ? `unique · +${summary.placeholderMemberCount} placeholder${summary.placeholderMemberCount === 1 ? "" : "s"}` : "unique people") : undefined} />
          </View>
          <View style={s.statsGrid}>
            <StatCard icon="checkmark-done" label="Completion" value={metric(summary?.completionPercentage, (n) => `${n}%`)} color={colors.success}
              sub={summary ? (summary.totalTasks ? `${summary.completedTasks}/${summary.totalTasks} done` : "no tasks yet") : undefined} />
            <StatCard icon="rocket" label="Active sprints" value={metric(summary?.activeSprintCount)} color={colors.knapsack}
              sub={summary ? (summary.activeSprintCount ? "running now" : "none running") : undefined} />
            <StatCard icon="sparkles" label="Plans ready" value={metric(summary?.aiPlansReady)} color={colors.accent}
              sub={summary ? "finalized AI-assisted plans" : undefined} />
          </View>

          {/* Actions */}
          <View style={s.actions}>
            <Button title="New workspace" icon="add" onPress={() => setShowCreate(true)} style={{ flex: 1 }} />
            {/* Show invitation badge count on the Join Team button */}
            <Button
              title={pendingCount > 0 ? `Join team  (${pendingCount})` : "Join team"}
              icon="enter-outline"
              variant="secondary"
              onPress={() => setShowJoin(true)}
              style={{ flex: 1 }}
            />
            <Button
              title="Explore teams"
              icon="compass-outline"
              variant="secondary"
              onPress={() => setShowDiscovery(true)}
              style={{ flex: 1 }}
            />
          </View>

          {/* Teams */}
          <View style={s.sectionHead}>
            <Text style={font.h2}>Your workspaces</Text>
            {teams.length > 0 && <Badge label={`${teams.length}`} color={colors.primary} bg={colors.primarySoft} />}
          </View>

          {loading ? (
            <View style={{ gap: spacing.md }}><SkeletonCard /><SkeletonCard /></View>
          ) : error ? (
            <EmptyState icon="cloud-offline-outline" title="Couldn't load your workspaces" message="Check that the NexusFlow backend is running on port 4000, then retry." actionLabel="Retry" actionIcon="refresh" onAction={refetch} />
          ) : teams.length === 0 ? (
            <Card style={{ gap: spacing.lg, padding: spacing.xl }}>
              <View style={s.onboardHead}>
                <View style={s.onboardIcon}><Ionicons name="rocket" size={26} color={colors.primary} /></View>
                <Text style={[font.h2, { textAlign: "center" }]}>Create your first workspace</Text>
                <Text style={s.onboardSub}>NexusFlow turns a project brief into a planned, prioritised backlog in seconds. Here's how it works:</Text>
              </View>
              <View style={{ gap: spacing.md }}>
                {ONBOARD.map((step, i) => (
                  <View key={step.title} style={s.step}>
                    <View style={s.stepNum}><Text style={s.stepNumTxt}>{i + 1}</Text></View>
                    <View style={s.stepIcon}><Ionicons name={iconName(step.icon)} size={18} color={colors.accentDark} /></View>
                    <View style={{ flex: 1 }}>
                      <Text style={s.stepTitle}>{step.title}</Text>
                      <Text style={s.stepDesc}>{step.desc}</Text>
                    </View>
                  </View>
                ))}
              </View>
              <Button title="Create your first workspace" icon="add" onPress={() => setShowCreate(true)} />
            </Card>
          ) : (
            <View style={{ gap: spacing.md }}>
              {teams.map((team) => {
                const ratio = team.taskCount ? Math.min(1, team.doneCount / team.taskCount) : 0;
                const names = (team.members ?? []).filter((m: any) => !m.placeholder).map((m) => m.name || "Member");
                const memberImages = (team.members ?? []).map((m) => m.avatar || null);
                return (
                  <Card key={team._id} style={{ gap: spacing.md }}>
                    <Pressable onPress={() => open(team._id)} style={s.cardTop}>
                      <Avatar name={team.name} size={42} image={team.logo} />
                      <View style={{ flex: 1 }}>
                        <Text style={font.h3} numberOfLines={1}>{team.name}</Text>
                        <Text style={s.cardSub}>{team.doneCount}/{team.taskCount} tasks · {names.length} member{names.length !== 1 ? "s" : ""}</Text>
                      </View>
                      {names.length > 0 && <AvatarStack names={names} images={memberImages} />}
                      <TeamMenu
                        team={team}
                        isOwner={isTeamOwner(team)}
                        onUpdate={(patch) => updateTeam(team._id, patch)}
                        onGenerate={(prompt) => generateTasks(team._id, prompt)}
                        onAddMember={(name, skills) => addMember(team._id, name, skills)}
                        onRemoveMember={(uid) => removeMember(team._id, uid)}
                        onUpdateMember={(uid, fields) => updateMember(team._id, uid, fields)}
                        onDelete={() => onDelete(team._id, team.name)}
                        onNavigate={(tab) => open(team._id, tab)}
                      />
                      {isTeamOwner(team) && (
                        <Pressable onPress={() => onDelete(team._id, team.name)} hitSlop={8} style={s.trash}>
                          <Ionicons name="trash-outline" size={18} color={colors.textFaint} />
                        </Pressable>
                      )}
                    </Pressable>

                    <View style={{ gap: 5 }}>
                      <ProgressBar value={ratio} color={ratio === 1 ? colors.success : colors.accent} />
                      <Text style={s.pct}>{Math.round(ratio * 100)}% complete</Text>
                    </View>

                    <View style={s.quickRow}>
                      {QUICK.map((q) => (
                        <Pressable key={q.tab} style={s.quick} onPress={() => open(team._id, q.tab)}>
                          <Ionicons name={iconName(q.icon)} size={18} color={q.color} />
                          <Text style={s.quickLabel}>{q.label}</Text>
                        </Pressable>
                      ))}
                    </View>
                  </Card>
                );
              })}
            </View>
          )}
        </View>
      </ScrollView>

      <FAB icon="add" label="New" onPress={() => setShowCreate(true)} />

      <CreateTeamModal visible={showCreate} onClose={() => setShowCreate(false)} onCreate={createTeam} />

      {/* JoinTeamModal now shows pending invitations instead of a team picker */}
      <JoinTeamModal
        visible={showJoin}
        onClose={() => setShowJoin(false)}
        invitations={invitations}
        onAccept={acceptInvitation}
        onReject={rejectInvitation}
        onTeamsRefetch={handleTeamsRefetch}
        onBrowseTeams={() => setShowDiscovery(true)}
      />

      <DiscoverTeamsModal
        visible={showDiscovery}
        onClose={() => setShowDiscovery(false)}
        onApplicationSubmitted={refetch}
      />
    </View>
  );
}

const s = StyleSheet.create({
  scroll: { paddingHorizontal: spacing.lg, alignItems: "center" },
  container: { width: "100%", maxWidth: layout.maxWidth, gap: spacing.lg },
  header: { flexDirection: "row", alignItems: "center", gap: spacing.md },
  statsError: { flexDirection: "row", alignItems: "center", gap: 8, padding: spacing.sm, borderRadius: radius.md, backgroundColor: colors.dangerSoft, borderWidth: 1, borderColor: colors.danger + "33" },
  statsErrorTxt: { flex: 1, fontSize: 12.5, color: colors.danger, fontWeight: "600" },
  statsRetry: { fontSize: 12.5, fontWeight: "800", color: colors.primary },
  greetBlock: { marginTop: -spacing.xs },
  greeting: { fontSize: 14, color: colors.textMuted, fontWeight: "600" },
  statsGrid: { flexDirection: "row", gap: spacing.sm },
  actions: { flexDirection: "row", gap: spacing.sm },
  sectionHead: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: spacing.sm },
  cardTop: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  cardSub: { fontSize: 13, color: colors.textMuted, marginTop: 2 },
  trash: { width: 32, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center", backgroundColor: colors.surfaceAlt },
  pct: { fontSize: 11, color: colors.textMuted, fontWeight: "600" },
  quickRow: { flexDirection: "row", gap: spacing.sm, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: spacing.md },
  quick: { flex: 1, alignItems: "center", gap: 4, paddingVertical: 8, borderRadius: radius.sm, backgroundColor: colors.surfaceAlt },
  quickLabel: { fontSize: 11, fontWeight: "700", color: colors.textMuted },

  // Onboarding empty state
  onboardHead: { alignItems: "center", gap: 6 },
  onboardIcon: { width: 60, height: 60, borderRadius: 18, backgroundColor: colors.primarySoft, alignItems: "center", justifyContent: "center", marginBottom: 4 },
  onboardSub: { fontSize: 13, color: colors.textMuted, textAlign: "center", lineHeight: 20, maxWidth: 420 },
  step: { flexDirection: "row", alignItems: "center", gap: spacing.md, backgroundColor: colors.surfaceAlt, borderRadius: radius.md, padding: spacing.md, borderWidth: 1, borderColor: colors.border },
  stepNum: { width: 24, height: 24, borderRadius: 12, backgroundColor: colors.primary, alignItems: "center", justifyContent: "center" },
  stepNumTxt: { color: "#fff", fontSize: 12, fontWeight: "800" },
  stepIcon: { width: 36, height: 36, borderRadius: 10, backgroundColor: colors.accentSoft, alignItems: "center", justifyContent: "center" },
  stepTitle: { fontSize: 14, fontWeight: "700", color: colors.text },
  stepDesc: { fontSize: 12, color: colors.textMuted, marginTop: 1, lineHeight: 17 },
});
