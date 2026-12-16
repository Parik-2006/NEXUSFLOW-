import React, { useEffect, useState } from "react";
import { View, Text, StyleSheet, Pressable, ScrollView, useWindowDimensions } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTeam } from "@/hooks/useTeam";
import { useInvitations } from "@/hooks/useInvitations";
import { useAuth } from "@/context/AuthContext";
import { Avatar, AvatarStack } from "@/components/ui";
import NotificationCenter from "@/components/NotificationCenter";
import WorkspaceGuide from "@/components/workspace/WorkspaceGuide";
import FloatingBackground from "@/components/FloatingBackground";

// Waterfall Panels
import OverviewPanel from "@/components/workspace/OverviewPanel";
import PlanPanel from "@/components/workspace/PlanPanel";
import TasksPanel from "@/components/workspace/TasksPanel";
import WaterfallTimelinePanel from "@/components/workspace/WaterfallTimelinePanel";
import AssignmentBoard from "@/components/workspace/AssignmentBoard";
import WaterfallInsightsPanel from "@/components/workspace/WaterfallInsightsPanel";
import ProjectAdvisorPanel from "@/components/workspace/ProjectAdvisorPanel";
import ChatPanel from "@/components/workspace/ChatPanel";
import SprintPanel from "@/components/workspace/SprintPanel";
import GraphPanel from "@/components/workspace/GraphPanel";
import AnalyticsPanel from "@/components/workspace/AnalyticsPanel";
import GitHubPanel from "@/components/workspace/GitHubPanel";
import RiskPanel from "@/components/workspace/RiskPanel";
import RetroPanel from "@/components/workspace/RetroPanel";
import TeamHealthPanel from "@/components/workspace/TeamHealthPanel";

// Scrum Panels (Prompt 3 & 4)
import ScrumOverviewPanel from "@/components/workspace/ScrumOverviewPanel";
import ScrumPlanPanel from "@/components/workspace/ScrumPlanPanel";
import ScrumTasksPanel from "@/components/workspace/ScrumTasksPanel";
import ScrumTimelinePanel from "@/components/workspace/ScrumTimelinePanel";
import ScrumTeamPanel from "@/components/workspace/ScrumTeamPanel";
import ScrumInsightsPanel from "@/components/workspace/ScrumInsightsPanel";
import ScrumRetroPanel from "@/components/workspace/ScrumRetroPanel";

// Kanban Panels (Prompts 3, 4, 5, 6, 7, 10, 12, 19, 22)
import KanbanOverviewPanel from "@/components/workspace/KanbanOverviewPanel";
import KanbanBoardPanel from "@/components/workspace/KanbanBoardPanel";
import KanbanBacklogPanel from "@/components/workspace/KanbanBacklogPanel";
import KanbanFlowPanel from "@/components/workspace/KanbanFlowPanel";
import KanbanTeamPanel from "@/components/workspace/KanbanTeamPanel";
import KanbanInsightsPanel from "@/components/workspace/KanbanInsightsPanel";
import KanbanPoliciesPanel from "@/components/workspace/KanbanPoliciesPanel";

// Classic Panels (V1 DAA 6-Tab Workspace)
import ClassicOverviewPanel from "@/components/workspace/ClassicOverviewPanel";
import ClassicTasksPanel from "@/components/workspace/ClassicTasksPanel";
import ClassicSprintPanel from "@/components/workspace/ClassicSprintPanel";
import ClassicMembersPanel from "@/components/workspace/ClassicMembersPanel";
import { normalizeMethodologyId } from "@/utils/methodologyConfig";

import MethodologyWipBanner from "@/components/MethodologyWipBanner";
import { colors, spacing, radius, font, initials, readableText, flattenOver } from "@/theme";

type TabKey =
  | "overview"
  | "plan"
  | "tasks"
  | "timeline"
  | "team"
  | "insights"
  | "policies"
  | "advisor"
  | "chat"
  | "sprint"
  | "members"
  | "graph"
  | "analytics"
  | "health"
  | "risks"
  | "github"
  | "retro";

const WATERFALL_PRIMARY_TABS: { key: TabKey; label: string; icon: keyof typeof Ionicons.glyphMap; color: string }[] = [
  { key: "overview",  label: "Overview",   icon: "grid",                color: colors.primary },
  { key: "advisor",   label: "Project AI", icon: "sparkles",            color: colors.accent },
  { key: "team",      label: "Team",       icon: "people",              color: colors.branch },
  { key: "tasks",     label: "Tasks",      icon: "list",                color: colors.greedy },
  { key: "timeline",  label: "Timeline",   icon: "calendar",            color: colors.topo },
  { key: "insights",  label: "Insights",   icon: "analytics",           color: colors.merge },
  { key: "chat",      label: "Chat",       icon: "chatbubbles",         color: colors.info },
  { key: "github",    label: "GitHub",     icon: "logo-github",         color: colors.primary },
];

const SCRUM_PRIMARY_TABS: { key: TabKey; label: string; icon: keyof typeof Ionicons.glyphMap; color: string }[] = [
  { key: "overview",  label: "Overview",       icon: "rocket",              color: "#4F46E5" },
  { key: "advisor",   label: "Project AI",     icon: "sparkles",            color: colors.accent },
  { key: "team",      label: "Team",           icon: "people",              color: colors.branch },
  { key: "tasks",     label: "Tasks",          icon: "list",                color: colors.greedy },
  { key: "insights",  label: "Insights",       icon: "analytics",           color: colors.merge },
  { key: "retro",     label: "Retrospective",  icon: "refresh-circle",      color: "#059669" },
  { key: "chat",      label: "Chats",          icon: "chatbubbles",         color: colors.info },
  { key: "github",    label: "GitHub",         icon: "logo-github",         color: colors.primary },
];

const KANBAN_PRIMARY_TABS: { key: TabKey; label: string; icon: keyof typeof Ionicons.glyphMap; color: string }[] = [
  { key: "overview",  label: "Overview",       icon: "water",               color: "#0F766E" },
  { key: "tasks",     label: "Board",          icon: "albums",              color: colors.primary },
  { key: "plan",      label: "Backlog",        icon: "file-tray-full",      color: "#4F46E5" },
  { key: "timeline",  label: "Flow",           icon: "analytics",           color: colors.topo },
  { key: "team",      label: "Team",           icon: "people",              color: colors.branch },
  { key: "insights",  label: "Insights",       icon: "bulb",                color: colors.merge },
  { key: "policies",  label: "Policies",       icon: "shield-checkmark",    color: "#D97706" },
  { key: "advisor",   label: "Project AI",     icon: "sparkles",            color: colors.accent },
  { key: "chat",      label: "Chat",           icon: "chatbubbles",         color: colors.info },
];

const CLASSIC_PRIMARY_TABS: { key: TabKey; label: string; icon: keyof typeof Ionicons.glyphMap; color: string }[] = [
  { key: "overview",  label: "Overview",       icon: "grid",                color: colors.primary },
  { key: "tasks",     label: "Tasks",          icon: "list",                color: colors.greedy },
  { key: "sprint",    label: "Sprint",         icon: "rocket",              color: colors.knapsack },
  { key: "graph",     label: "Graph",          icon: "git-network",         color: colors.topo },
  { key: "members",   label: "Members",        icon: "people",              color: colors.branch },
  { key: "chat",      label: "Chat",           icon: "chatbubbles",         color: colors.info },
];

function normalizeTab(rawTab?: string, isScrum: boolean = false, isKanban: boolean = false, isClassic: boolean = false): TabKey {
  if (!rawTab) return "overview";
  if (isClassic) {
    if (rawTab === "tasks" || rawTab === "board" || rawTab === "backlog") return "tasks";
    if (rawTab === "sprint") return "sprint";
    if (rawTab === "graph") return "graph";
    if (rawTab === "members" || rawTab === "team") return "members";
    if (rawTab === "chat" || rawTab === "chats") return "chat";
    if (CLASSIC_PRIMARY_TABS.some((t) => t.key === rawTab)) return rawTab as TabKey;
    return "overview";
  }
  if (rawTab === "board") return "tasks";
  if (rawTab === "backlog") return isKanban ? "plan" : isScrum ? "overview" : "overview";
  if (rawTab === "flow") return "timeline";
  if (rawTab === "sprint") return isScrum ? "tasks" : "timeline";
  if (rawTab === "timeline") return isScrum ? "tasks" : "timeline";
  if (rawTab === "members") return "team";
  if (rawTab === "retro" && isScrum) return "retro";
  if (rawTab === "policies") return "policies";
  if (rawTab === "plan") return isScrum ? "overview" : isKanban ? "plan" : "overview";
  if (rawTab === "chats") return "chat";
  if (["graph", "analytics", "health", "risks", "retro"].includes(rawTab)) return "insights";
  if (isKanban && KANBAN_PRIMARY_TABS.some((t) => t.key === rawTab)) return rawTab as TabKey;
  if (isScrum && SCRUM_PRIMARY_TABS.some((t) => t.key === rawTab)) return rawTab as TabKey;
  if (WATERFALL_PRIMARY_TABS.some((t) => t.key === rawTab)) return rawTab as TabKey;
  return "overview";
}

export default function Workspace() {
  const { teamId, tab } = useLocalSearchParams<{ teamId: string; tab?: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width: windowWidth } = useWindowDimensions();
  const { user } = useAuth();
  const { team, loading: teamLoading, notFound, refetch: refetchTeam } = useTeam(teamId);

  const rawMethodology = team?.methodology || "WATERFALL";
  const normalizedMethodology = normalizeMethodologyId(rawMethodology) || "WATERFALL";
  const methodology = normalizedMethodology;
  const isWaterfall = methodology === "WATERFALL";
  const isScrum = methodology === "SCRUM" || rawMethodology === "Scrum";
  const isKanban = methodology === "KANBAN" || rawMethodology === "Kanban";
  const isClassic = methodology === "CLASSIC" || rawMethodology === "Classic" || rawMethodology === "V3" || rawMethodology === "v3" || rawMethodology === "NEXUSFLOW";

  const [active, setActive] = useState<TabKey>(normalizeTab(tab, isScrum, isKanban, isClassic));
  const [overviewSection, setOverviewSection] = useState<string | null>(tab === "plan" ? "plan" : null);

  useEffect(() => {
    if (tab) {
      setActive(normalizeTab(tab, isScrum, isKanban, isClassic));
    }
  }, [tab, isScrum, isKanban, isClassic]);

  // If the team was deleted (server returns 404) bounce safely to the dashboard.
  useEffect(() => {
    if (teamId && notFound && !teamLoading) {
      router.replace("/(tabs)/dashboard");
    }
  }, [teamId, notFound, teamLoading, router]);

  // Shared invitation state — same hook as dashboard so bell is always in sync
  const { invitations, pendingCount, acceptInvitation, rejectInvitation } = useInvitations();

  const currentUserId = (user?._id || user?.id)?.toString();
  const currentUserEmail = (user?.email || "").toLowerCase().trim();
  const currentUserName = (user?.name || "").toLowerCase().trim();

  // STRICT: AvatarStack must NOT contain the currently authenticated user
  const otherMembers = (team?.members ?? []).filter((m) => {
    const mUserId = (typeof m.userId === "object" ? (m.userId as any)?._id : m.userId)?.toString();
    const mName = (m.name || "").toLowerCase().trim();
    if (mUserId && currentUserId && mUserId === currentUserId) return false;
    if (currentUserEmail && mName === currentUserEmail) return false;
    if (currentUserName && mName === currentUserName) return false;
    return true;
  });
  const otherNames = otherMembers.map((m) => m.name || "Member");
  const otherImages = otherMembers.map((m) => m.avatar || null);

  const currentTabs = isClassic
    ? CLASSIC_PRIMARY_TABS
    : isKanban
    ? KANBAN_PRIMARY_TABS
    : isScrum
    ? SCRUM_PRIMARY_TABS
    : WATERFALL_PRIMARY_TABS;

  const badgeColor = isWaterfall
    ? colors.primary
    : isScrum
    ? "#4F46E5"
    : isKanban
    ? "#0F766E"
    : isClassic
    ? colors.knapsack
    : colors.warning;
  const badgeIcon = isWaterfall
    ? "git-network"
    : isScrum
    ? "rocket-outline"
    : isKanban
    ? "water-outline"
    : isClassic
    ? "cube-outline"
    : "construct";

  // Phase 4 (15.6): the fixed-width centre brand label overlapped the
  // workspace title on phones; it is shown only on wide layouts.
  const showBrand = windowWidth >= 768;
  const showAvatarStack = windowWidth >= 420;

  // Methodology tutorial (Classic, Waterfall, Scrum): header "Guide" button,
  // opened automatically once after project creation.
  const guideMethodology = isClassic ? "CLASSIC" : isScrum ? "SCRUM" : isWaterfall ? "WATERFALL" : null;
  const navigateFromGuide = (tabKey: string, section?: string) => {
    if (!isClassic && (tabKey === "plan" || section === "plan")) {
      setActive("overview");
      setOverviewSection("plan");
    } else {
      setActive(normalizeTab(tabKey, isScrum, isKanban, isClassic));
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <FloatingBackground />
      {/* Header */}
      <View style={[s.header, { paddingTop: insets.top + 8 }]}>
        {/* Left region: Team & Project Info */}
        <View style={s.headerLeft}>
          <Pressable onPress={() => router.back()} hitSlop={10} style={s.back}>
            <Ionicons name="chevron-back" size={22} color={colors.text} />
          </Pressable>
          <Avatar name={team?.name ?? "Team"} size={36} image={team?.logo} />
          {/* flex: 1 bounds this column so the title/badge row wraps instead of
              overflowing into the notification controls on narrow phones. */}
          <View style={{ minWidth: 0, flexShrink: 1, flex: 1 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <Text style={font.h3} numberOfLines={1}>{team?.name ?? "Workspace"}</Text>
              <View
                style={[
                  s.methodologyBadge,
                  {
                    backgroundColor: badgeColor + "18",
                    borderColor: badgeColor + "44",
                  },
                ]}
              >
                <Ionicons
                  name={badgeIcon}
                  size={10}
                  color={badgeColor}
                />
                <Text
                  style={[
                    s.methodologyText,
                    { color: readableText(badgeColor, flattenOver(badgeColor + "18")) },
                  ]}
                >
                  {methodology}
                </Text>
              </View>
            </View>
            {!!team?.projectTitle && (
              <Text style={s.projectTitle} numberOfLines={1}>{team.projectTitle}</Text>
            )}
            <Text style={s.headerSub} numberOfLines={1}>
              {(team?.members?.length ?? 0) === 1 ? "1 member" : `${team?.members?.length ?? 0} members`} · {(team?.taskCount ?? 0) === 1 ? "1 task" : `${team?.taskCount ?? 0} tasks`}
            </Text>
          </View>
        </View>

        {/* Center region: NexusFlow Product Branding (wide layouts only) */}
        {showBrand && (
          <View style={s.headerCenter}>
            <Text style={s.brandTitle} numberOfLines={1}>
              NexusFlow - A Project Mgmt System
            </Text>
          </View>
        )}

        {/* Right region: Notification & Profile */}
        {/* Without the centre brand the right region sizes to its content. Note: flex: 0
            maps to a 0% basis on web and collapses the region, so use an auto basis. */}
        <View style={[s.headerRight, !showBrand && { flexGrow: 0, flexShrink: 0, flexBasis: "auto" }]}>
          {showAvatarStack && otherNames.length > 0 && <AvatarStack names={otherNames} images={otherImages} max={3} />}
          {teamId && team && guideMethodology && (
            <WorkspaceGuide
              teamId={teamId}
              methodology={guideMethodology}
              onNavigateTab={navigateFromGuide}
              compact={windowWidth < 420}
            />
          )}
          {teamId && (
            <NotificationCenter
              teamId={teamId}
              invitations={invitations}
              pendingCount={pendingCount}
              onAccept={acceptInvitation}
              onReject={rejectInvitation}
              onTeamsRefetch={refetchTeam}
            />
          )}
          <Pressable
            onPress={() => router.push("/(tabs)/profile")}
            hitSlop={8}
            style={s.profileBtn}
            accessibilityRole="button"
            accessibilityLabel={`${initials(user?.name ?? "User")} – open profile`} // WCAG 2.5.3: label contains the visible initials
          >
            <Avatar name={user?.name ?? "User"} size={34} image={user?.avatar || null} />
          </Pressable>
        </View>
      </View>

      {/* Methodology WIP Banner for non-waterfall & non-scrum & non-kanban & non-classic projects */}
      {!isWaterfall && !isScrum && !isKanban && !isClassic && (
        <View style={{ paddingHorizontal: spacing.lg, paddingTop: spacing.sm }}>
          <MethodologyWipBanner methodology={methodology} />
        </View>
      )}

      {/* Tab bar */}
      <View style={s.tabBarWrap}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.tabBar}>
          {currentTabs.map((t) => {
            const on = active === t.key;
            return (
              <Pressable
                key={t.key}
                onPress={() => setActive(t.key)}
                style={[
                  s.tab,
                  on && {
                    backgroundColor: t.color + "16",
                    borderColor: t.color + "44",
                  },
                ]}
              >
                <Ionicons name={t.icon} size={16} color={on ? t.color : colors.textFaint} />
                <Text style={[s.tabLabel, on && { color: readableText(t.color, flattenOver(t.color + "16")) }]}>{t.label}</Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>

      {/* Panel */}
      <View style={{ flex: 1 }}>
        {isClassic ? (
          <>
            {teamId && active === "overview" && (
              <ClassicOverviewPanel
                teamId={teamId}
                onNavigate={(t) => setActive(normalizeTab(t, false, false, true))}
              />
            )}
            {teamId && active === "tasks" && (
              <ClassicTasksPanel teamId={teamId} />
            )}
            {teamId && active === "sprint" && (
              <ClassicSprintPanel teamId={teamId} />
            )}
            {teamId && active === "graph" && (
              <GraphPanel teamId={teamId} />
            )}
            {teamId && active === "members" && (
              <ClassicMembersPanel teamId={teamId} />
            )}
            {teamId && active === "chat" && (
              <ChatPanel teamId={teamId} />
            )}
          </>
        ) : (
          <>
            {teamId && active === "overview" && (
              isKanban ? (
                <KanbanOverviewPanel teamId={teamId} onNavigate={(t) => setActive(normalizeTab(t, false, true))} />
              ) : isScrum ? (
                <ScrumOverviewPanel
                  teamId={teamId}
                  projectId={team?.activeProjectId}
                  initialSection={overviewSection}
                  onClearSection={() => setOverviewSection(null)}
                  onNavigate={(t) => {
                    if (t === "plan") {
                      setActive("overview");
                      setOverviewSection("plan");
                    } else {
                      setActive(normalizeTab(t, true, false));
                    }
                  }}
                />
              ) : (
                <OverviewPanel
                  teamId={teamId}
                  projectId={team?.activeProjectId}
                  initialSection={overviewSection}
                  onClearSection={() => setOverviewSection(null)}
                  onNavigate={(t) => {
                    if (t === "plan") {
                      setActive("overview");
                      setOverviewSection("plan");
                    } else {
                      setActive(normalizeTab(t, false, false));
                    }
                  }}
                />
              )
            )}
            {teamId && active === "plan" && (
              isKanban ? (
                <KanbanBacklogPanel teamId={teamId} onNavigateBoard={() => setActive("tasks")} />
              ) : isScrum ? (
                <ScrumOverviewPanel
                  teamId={teamId}
                  projectId={team?.activeProjectId}
                  initialSection="plan"
                  onNavigate={(t) => {
                    if (t === "plan") {
                      setActive("overview");
                      setOverviewSection("plan");
                    } else {
                      setActive(normalizeTab(t, true, false));
                    }
                  }}
                />
              ) : (
                <OverviewPanel
                  teamId={teamId}
                  projectId={team?.activeProjectId}
                  initialSection="plan"
                  onNavigate={(t) => {
                    if (t === "plan") {
                      setActive("overview");
                      setOverviewSection("plan");
                    } else {
                      setActive(normalizeTab(t, false, false));
                    }
                  }}
                />
              )
            )}
            {teamId && active === "tasks" && (
              isKanban ? (
                <KanbanBoardPanel teamId={teamId} />
              ) : isScrum ? (
                <ScrumTasksPanel
                  teamId={teamId}
                  onNavigatePlan={() => {
                    setActive("overview");
                    setOverviewSection("plan");
                  }}
                />
              ) : (
                <TasksPanel
                  teamId={teamId}
                  projectId={team?.activeProjectId}
                  onNavigatePlan={() => {
                    setActive("overview");
                    setOverviewSection("plan");
                  }}
                  onGenerateAI={() => setActive("advisor")}
                />
              )
            )}
            {teamId && active === "timeline" && (
              isKanban ? (
                <KanbanFlowPanel teamId={teamId} />
              ) : isScrum ? (
                <ScrumTimelinePanel teamId={teamId} />
              ) : (
                <WaterfallTimelinePanel
                  teamId={teamId}
                  projectId={team?.activeProjectId}
                  onNavigatePlan={() => {
                    setActive("overview");
                    setOverviewSection("plan");
                  }}
                />
              )
            )}
            {teamId && active === "team" && (
              isKanban ? (
                <KanbanTeamPanel teamId={teamId} />
              ) : isScrum ? (
                <ScrumTeamPanel teamId={teamId} />
              ) : (
                <AssignmentBoard teamId={teamId} />
              )
            )}
            {teamId && active === "insights" && (
              isKanban ? (
                <KanbanInsightsPanel teamId={teamId} />
              ) : isScrum ? (
                <ScrumInsightsPanel teamId={teamId} />
              ) : (
                <WaterfallInsightsPanel
                  teamId={teamId}
                  projectId={team?.activeProjectId || teamId}
                  onNavigatePlan={() => {
                    setActive("overview");
                    setOverviewSection("plan");
                  }}
                />
              )
            )}
            {teamId && active === "policies" && (
              <KanbanPoliciesPanel teamId={teamId} />
            )}
            {teamId && active === "retro" && (
              isScrum ? (
                <ScrumRetroPanel teamId={teamId} />
              ) : (
                <RetroPanel teamId={teamId} projectId={team?.activeProjectId || teamId} />
              )
            )}
            {teamId && active === "advisor" && (
              <ProjectAdvisorPanel teamId={teamId} />
            )}
            {teamId && active === "chat" && (
              <ChatPanel teamId={teamId} />
            )}
            {teamId && active === "github" && (
              <GitHubPanel teamId={teamId} projectId={team?.activeProjectId || teamId} />
            )}

            {/* Legacy aliases if directly opened in non-classic */}
            {teamId && active === "sprint" && (
              isScrum ? <ScrumTasksPanel teamId={teamId} /> : <SprintPanel teamId={teamId} />
            )}
            {teamId && active === "members" && <AssignmentBoard teamId={teamId} />}
            {teamId && active === "graph" && <GraphPanel teamId={teamId} />}
            {teamId && active === "analytics" && <AnalyticsPanel teamId={teamId} />}
            {teamId && active === "health" && <TeamHealthPanel teamId={teamId} projectId={team?.activeProjectId || teamId} />}
            {teamId && active === "risks" && <RiskPanel teamId={teamId} projectId={team?.activeProjectId || teamId} />}
          </>
        )}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.md,
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  headerLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    flex: 1,
    minWidth: 0,
  },
  headerCenter: {
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: spacing.sm,
    flexShrink: 0,
  },
  brandTitle: {
    fontSize: 14,
    fontWeight: "700",
    color: colors.text,
    letterSpacing: -0.2,
    textAlign: "center",
  },
  headerRight: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 8,
    flex: 1,
  },
  back: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.surfaceAlt,
  },
  projectTitle: {
    fontSize: 13,
    fontWeight: "600",
    color: colors.primary,
    marginTop: 1,
  },
  headerSub: {
    fontSize: 11,
    color: colors.textMuted,
    marginTop: 1,
  },
  methodologyBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: radius.pill,
    borderWidth: 1,
  },
  methodologyText: {
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 0.5,
  },
  tabBarWrap: {
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  tabBar: {
    gap: 8,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
  },
  tab: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingVertical: 8,
    paddingHorizontal: 14,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: "transparent",
    backgroundColor: colors.surfaceAlt,
  },
  tabLabel: {
    fontSize: 13,
    fontWeight: "700",
    color: colors.textFaint,
  },
  profileBtn: {
    borderRadius: 17,
    borderWidth: 1.5,
    borderColor: colors.border,
    overflow: "hidden",
  },
});

