/**
 * ClassicOverviewPanel.tsx ? Original DAA Project Dashboard & Command Center.
 * Summarises progress, status breakdown, upcoming deadlines, team activity,
 * priority distribution (Greedy scheduler), workspace health, and quick jumps.
 * Completely deterministic and isolated from Waterfall/Scrum/AI processes.
 */
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { View, Text, StyleSheet, ScrollView, Pressable } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useTeam } from "@/hooks/useTeam";
import { useTeamTasks } from "@/hooks/useTeamTasks";
import { useReminders } from "@/hooks/useReminders";
import { useAuth } from "@/context/AuthContext";
import { Card, ProgressBar, AvatarStack, Badge, EmptyState, SkeletonCard, Button } from "@/components/ui";
import { useToast } from "@/components/feedback";
import { PieChart, type Datum } from "@/components/charts";
import {
  colors,
  spacing,
  radius,
  font,
  healthLabel,
  deadlineMeta,
  taskPriorityKey,
  PRIORITY_META,
  type PriorityKey,
  readableText,
  flattenOver,
} from "@/theme";
import { API_BASE_URL } from "@/utils/api";
import ClassicGuideBanner from "@/components/ClassicGuideBanner";

const API = API_BASE_URL;

type Health = {
  score: number;
  grade: string;
  total: number;
  counts?: {
    done: number;
    inProgress: number;
    overdue: number;
    assigned: number;
    active: number;
    depTotal: number;
    depDone: number;
    plannedHours: number;
    sprintCapacity: number;
  };
  factors: { key: string; label: string; weight: number; pct: number }[];
  summary: string;
};

const gradeColor = (g: string) =>
  g === "A+" || g === "A"
    ? colors.success
    : g === "B"
    ? colors.accent
    : g === "C"
    ? colors.warning
    : colors.danger;

type Nav = (tab: string) => void;

const CLASSIC_JUMPS: {
  tab: string;
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  desc: string;
  color: string;
}[] = [
  { tab: "tasks",   icon: "list",        label: "Tasks",           desc: "Prioritised backlog",       color: colors.greedy },
  { tab: "sprint",  icon: "rocket",      label: "Sprint planning", desc: "0/1 Knapsack optimizer",    color: colors.knapsack },
  { tab: "graph",   icon: "git-network", label: "Dependency graph",desc: "Execution order",          color: colors.topo },
  { tab: "members", icon: "people",      label: "Team members",    desc: "Roster & assignment",      color: colors.branch },
  { tab: "chat",    icon: "chatbubbles", label: "Chat",            desc: "Team communications",      color: colors.primary },
];

export default function ClassicOverviewPanel({
  teamId,
  onNavigate,
}: {
  teamId: string;
  onNavigate: Nav;
}) {
  const { team } = useTeam(teamId);
  const { rawTasks, loading } = useTeamTasks(teamId);
  const { upcoming, reminderStates } = useReminders(teamId);
  const { token } = useAuth();
  const [health, setHealth] = useState<Health | null>(null);

  const fetchHealth = useCallback(async () => {
    try {
      const res = await fetch(`${API}/api/teams/${teamId}/health`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) setHealth(await res.json());
    } catch {
      /* non-fatal */
    }
  }, [teamId, token]);

  const healthSig = rawTasks
    .map(
      (t) =>
        `${t.status}:${t.assignedTo ?? ""}:${t.dueDate ?? t.deadline ?? ""}:${t.dependencies?.length ?? 0}:${t.estimatedHours ?? ""}`
    )
    .join("|");

  useEffect(() => {
    fetchHealth();
  }, [fetchHealth, healthSig]);

  const stats = useMemo(() => {
    const todo = rawTasks.filter((t) => t.status === "todo").length;
    const inProgress = rawTasks.filter((t) => t.status === "in_progress").length;
    const done = rawTasks.filter((t) => t.status === "done").length;
    const total = rawTasks.length;
    const ratio = total ? done / total : 0;
    return { todo, inProgress, done, total, ratio };
  }, [rawTasks]);

  // Upcoming deadlines from live task records
  const deadlines = useMemo(() => {
    let overdue = 0,
      today = 0,
      tomorrow = 0,
      week = 0;
    for (const t of rawTasks) {
      if (t.status === "done") continue;
      const m = deadlineMeta(t.dueDate ?? t.deadline);
      if (!m.hasDate || m.daysRemaining == null) continue;
      if (m.overdue) overdue++;
      else if (m.daysRemaining === 0) today++;
      else if (m.daysRemaining === 1) tomorrow++;
      else if (m.daysRemaining <= 7) week++;
    }
    return { overdue, today, tomorrow, week };
  }, [rawTasks]);

  // Priority distribution (Greedy tiers) for the donut
  const priorityData = useMemo<Datum[]>(() => {
    const order: PriorityKey[] = ["critical", "high", "medium", "low"];
    const counts: Record<string, number> = {};
    for (const t of rawTasks) {
      const k = taskPriorityKey(t);
      counts[k] = (counts[k] ?? 0) + 1;
    }
    return order
      .filter((k) => counts[k])
      .map((k) => ({
        label: PRIORITY_META[k].label,
        value: counts[k],
        color: PRIORITY_META[k].color,
      }));
  }, [rawTasks]);

  // Live team activity
  const activity = useMemo(
    () => ({
      created: rawTasks.length,
      completed: rawTasks.filter((t) => t.status === "done").length,
      assigned: rawTasks.filter((t) => t.assignedTo).length,
    }),
    [rawTasks]
  );

  const names = (team?.members ?? []).map((m) => m.name || "Member");
  const memberImages = (team?.members ?? []).map((m) => m.avatar || null);

  return (
    <ScrollView contentContainerStyle={s.scroll}>
      {loading ? (
        <SkeletonCard />
      ) : (
        <>
          {/* Classic V1 DAA Project Management Guide Banner */}
          <ClassicGuideBanner onNavigateTab={onNavigate} />

          {/* Progress Card */}
          <Card style={{ gap: spacing.md }}>
            <View style={s.rowBetween}>
              <View>
                <Text style={font.h3}>Project progress</Text>
                <Text style={s.sub}>
                  {stats.done} of {stats.total} tasks complete
                </Text>
              </View>
              <Text style={s.bigPct}>{Math.round(stats.ratio * 100)}%</Text>
            </View>
            <ProgressBar
              value={stats.ratio}
              color={stats.ratio === 1 ? colors.success : colors.accent}
              height={10}
            />
            <View style={s.statusRow}>
              <Status label="To do" count={stats.todo} color={colors.textMuted} />
              <Status label="In progress" count={stats.inProgress} color={colors.info} />
              <Status label="Done" count={stats.done} color={colors.success} />
            </View>
          </Card>

          {/* Deadlines & Overdue */}
          {deadlines.overdue + deadlines.today + deadlines.tomorrow + deadlines.week > 0 && (
            <Card style={{ gap: spacing.sm }}>
              <Text style={font.h3}>Upcoming deadlines</Text>
              <View style={s.tileRow}>
                <MiniTile label="Overdue" value={deadlines.overdue} color={colors.danger} bad />
                <MiniTile label="Today" value={deadlines.today} color={colors.warning} />
                <MiniTile label="Tomorrow" value={deadlines.tomorrow} color={colors.info} />
                <MiniTile label="Next 7d" value={deadlines.week} color={colors.success} />
              </View>
            </Card>
          )}

          {/* Team Activity */}
          <Card style={{ gap: spacing.sm }}>
            <Text style={font.h3}>Team activity</Text>
            <View style={s.tileRow}>
              <MiniTile label="Created" value={activity.created} color={colors.primary} />
              <MiniTile label="Completed" value={activity.completed} color={colors.success} />
              <MiniTile label="Assigned" value={activity.assigned} color={colors.branch} />
            </View>
          </Card>

          {/* Priority Distribution */}
          {priorityData.length > 0 && (
            <Card style={{ gap: spacing.sm }}>
              <Text style={font.h3}>Priority distribution</Text>
              <Text style={s.sub}>Greedy scheduler tiers across the backlog</Text>
              <PieChart data={priorityData} />
            </Card>
          )}

          {/* Workspace Health Score */}
          {health && health.total > 0 && (
            <Card style={{ gap: spacing.md }}>
              <View style={s.rowBetween}>
                <View style={{ flex: 1 }}>
                  <Text style={font.h3}>Workspace health</Text>
                  <Text
                    style={[
                      s.healthVerdict,
                      { color: healthLabel(health.score).color },
                    ]}
                  >
                    {healthLabel(health.score).label}
                  </Text>
                  <Text style={s.sub}>Deterministic score from 5 weighted factors</Text>
                </View>
                <View
                  style={[
                    s.gradeBadge,
                    { backgroundColor: gradeColor(health.grade) + "1a" },
                  ]}
                >
                  <Text
                    style={[s.gradeScore, { color: readableText(gradeColor(health.grade), flattenOver(gradeColor(health.grade) + "1a")) }]}
                  >
                    {health.score}
                  </Text>
                  <Text
                    style={[s.gradeLetter, { color: readableText(gradeColor(health.grade), flattenOver(gradeColor(health.grade) + "1a")) }]}
                  >
                    grade {health.grade}
                  </Text>
                </View>
              </View>
              <ProgressBar
                value={health.score / 100}
                color={healthLabel(health.score).color}
                height={10}
              />
              {health.counts && (
                <View style={s.healthChips}>
                  <HealthChip label="overdue" value={health.counts.overdue} bad />
                  <HealthChip
                    label="assigned"
                    value={`${health.counts.assigned}/${health.total}`}
                  />
                  <HealthChip
                    label="deps done"
                    value={`${health.counts.depDone}/${health.counts.depTotal}`}
                  />
                  <HealthChip
                    label="in progress"
                    value={health.counts.inProgress}
                  />
                </View>
              )}
              <Text style={s.factorsHead}>Why this score</Text>
              <View style={{ gap: 8 }}>
                {health.factors.map((f) => (
                  <View key={f.key} style={s.factorRow}>
                    <Text style={f.key ? s.factorLabel : s.factorLabel}>{f.label}</Text>
                    <View style={s.factorTrack}>
                      <View
                        style={[
                          s.factorFill,
                          {
                            width: `${f.pct}%`,
                            backgroundColor: healthLabel(f.pct >= 100 ? 100 : f.pct).color,
                          },
                        ]}
                      />
                    </View>
                    <Text style={s.factorPct}>{f.pct}%</Text>
                  </View>
                ))}
              </View>
              <View style={s.healthFooter}>
                <View style={s.healthFooterRow}>
                  <Text style={s.healthFooterKey}>Final Health Score</Text>
                  <Text style={s.healthFooterVal}>{health.score}/100</Text>
                </View>
                <View style={s.healthFooterRow}>
                  <Text style={s.healthFooterKey}>Grade</Text>
                  <Text
                    style={[
                      s.healthFooterVal,
                      { color: gradeColor(health.grade) },
                    ]}
                  >
                    {health.grade} ? {healthLabel(health.score).label}
                  </Text>
                </View>
              </View>
            </Card>
          )}

          {/* Reminders */}
          {reminderStates.upcoming + reminderStates.today + reminderStates.missed > 0 && (
            <Card style={{ gap: spacing.sm }}>
              <Text style={font.h3}>Reminders</Text>
              <View style={s.tileRow}>
                <MiniTile label="Upcoming" value={reminderStates.upcoming} color={colors.info} />
                <MiniTile label="Due Today" value={reminderStates.today} color={colors.warning} />
                <MiniTile label="Missed" value={reminderStates.missed} color={colors.danger} bad />
              </View>
              {upcoming.slice(0, 3).map((r) => (
                <View key={r.taskId} style={s.reminderRow}>
                  <Ionicons name="notifications-outline" size={16} color={colors.info} />
                  <Text style={s.reminderTitle} numberOfLines={1}>
                    {r.title}
                  </Text>
                  <Text style={[s.reminderWhen, { color: colors.info }]}>
                    {new Date(r.at).toLocaleString(undefined, {
                      month: "short",
                      day: "numeric",
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </Text>
                </View>
              ))}
            </Card>
          )}

          {/* Team Roster */}
          <Card style={{ gap: spacing.sm }}>
            <View style={s.rowBetween}>
              <Text style={font.h3}>Team</Text>
              <Badge
                label={`${names.length} member${names.length !== 1 ? "s" : ""}`}
                color={colors.primary}
                bg={colors.primarySoft}
              />
            </View>
            {names.length > 0 ? (
              <View style={s.rowBetween}>
                <AvatarStack names={names} images={memberImages} max={6} />
                <Pressable onPress={() => onNavigate("members")}>
                  <Text style={s.link}>Manage ?</Text>
                </Pressable>
              </View>
            ) : (
              <Text style={s.sub}>No members yet ? add teammates from the Members tab.</Text>
            )}
          </Card>

          {/* Empty State when no tasks exist */}
          {stats.total === 0 ? (
            <EmptyState
              icon="list-outline"
              title="No tasks created yet"
              message="Create your first task in the Tasks tab to begin DAA algorithm scheduling and optimization."
              actionLabel="Go to Tasks"
              actionIcon="add"
              onAction={() => onNavigate("tasks")}
            />
          ) : null}

          {/* JUMP TO Section */}
          <Text style={s.sectionLabel}>JUMP TO</Text>
          <View style={s.grid}>
            {CLASSIC_JUMPS.map((j) => (
              <Pressable
                key={j.tab}
                style={s.tile}
                onPress={() => onNavigate(j.tab)}
              >
                <View style={[s.tileIcon, { backgroundColor: j.color + "1a" }]}>
                  <Ionicons name={j.icon} size={18} color={j.color} />
                </View>
                <Text style={s.tileLabel}>{j.label}</Text>
                <Text style={s.tileDesc}>{j.desc}</Text>
              </Pressable>
            ))}
          </View>
        </>
      )}
    </ScrollView>
  );
}

function HealthChip({ label, value, bad }: { label: string; value: number | string; bad?: boolean }) {
  const danger = bad && typeof value === "number" && value > 0;
  return (
    <View style={[s.healthChip, danger && { backgroundColor: colors.dangerSoft }]}>
      <Text style={[s.healthChipVal, danger && { color: colors.danger }]}>{value}</Text>
      <Text style={s.healthChipLbl}>{label}</Text>
    </View>
  );
}

function MiniTile({ label, value, color, bad }: { label: string; value: number; color: string; bad?: boolean }) {
  const danger = bad && value > 0;
  return (
    <View style={[s.miniTile, danger && { backgroundColor: colors.dangerSoft }]}>
      <Text style={[s.miniTileVal, { color }]}>{value}</Text>
      <Text style={s.miniTileLbl}>{label}</Text>
    </View>
  );
}

function Status({ label, count, color }: { label: string; count: number; color: string }) {
  return (
    <View style={s.statusItem}>
      <View style={[s.statusDot, { backgroundColor: color }]} />
      <Text style={s.statusCount}>{count}</Text>
      <Text style={s.statusLabel}>{label}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  scroll: { padding: spacing.lg, gap: spacing.md, paddingBottom: 80 },
  rowBetween: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  sub: { fontSize: 12, color: colors.textMuted, marginTop: 2 },
  bigPct: { fontSize: 30, fontWeight: "800", color: colors.text, letterSpacing: -1 },
  statusRow: { flexDirection: "row", gap: spacing.sm, marginTop: 2 },
  statusItem: { flexDirection: "row", alignItems: "center", gap: 5 },
  statusDot: { width: 8, height: 8, borderRadius: 4 },
  statusCount: { fontSize: 12, fontWeight: "700", color: colors.text },
  statusLabel: { fontSize: 12, color: colors.textMuted },
  tileRow: { flexDirection: "row", gap: spacing.sm, flexWrap: "wrap" },
  miniTile: {
    flex: 1,
    minWidth: 72,
    padding: spacing.sm,
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceAlt,
    alignItems: "center",
    gap: 2,
  },
  miniTileVal: { fontSize: 18, fontWeight: "800" },
  miniTileLbl: { fontSize: 11, color: colors.textMuted },
  healthVerdict: { fontSize: 14, fontWeight: "700", marginTop: 2 },
  gradeBadge: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: radius.md, alignItems: "center" },
  gradeScore: { fontSize: 20, fontWeight: "800" },
  gradeLetter: { fontSize: 11, fontWeight: "700", textTransform: "uppercase" },
  healthChips: { flexDirection: "row", gap: spacing.xs, flexWrap: "wrap" },
  healthChip: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radius.full,
    backgroundColor: colors.surfaceAlt,
    flexDirection: "row",
    gap: 4,
  },
  healthChipVal: { fontSize: 11, fontWeight: "700", color: colors.text },
  healthChipLbl: { fontSize: 11, color: colors.textMuted },
  factorsHead: { fontSize: 12, fontWeight: "700", color: colors.textMuted, textTransform: "uppercase", letterSpacing: 0.5 },
  factorRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  factorLabel: { width: 120, fontSize: 12, color: colors.textSecondary },
  factorTrack: { flex: 1, height: 6, borderRadius: 3, backgroundColor: colors.surfaceAlt, overflow: "hidden" },
  factorFill: { height: "100%", borderRadius: 3 },
  factorPct: { width: 36, fontSize: 11, fontWeight: "600", color: colors.textMuted, textAlign: "right" },
  healthFooter: {
    borderTopWidth: 1,
    borderTopColor: colors.border,
    paddingTop: spacing.sm,
    gap: 4,
  },
  healthFooterRow: { flexDirection: "row", justifyContent: "space-between" },
  healthFooterKey: { fontSize: 12, color: colors.textMuted },
  healthFooterVal: { fontSize: 12, fontWeight: "700", color: colors.text },
  reminderRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm, paddingVertical: 2 },
  reminderTitle: { flex: 1, fontSize: 13, color: colors.text },
  reminderWhen: { fontSize: 11, fontWeight: "600" },
  link: { fontSize: 12, color: colors.primary, fontWeight: "600" },
  sectionLabel: { fontSize: 11, fontWeight: "700", color: colors.textMuted, textTransform: "uppercase", letterSpacing: 0.8, marginTop: spacing.xs },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  tile: {
    flexBasis: "48%",
    flexGrow: 1,
    padding: spacing.md,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    gap: 4,
  },
  tileIcon: { width: 32, height: 32, borderRadius: radius.sm, alignItems: "center", justifyContent: "center", marginBottom: 2 },
  tileLabel: { fontSize: 14, fontWeight: "700", color: colors.text },
  tileDesc: { fontSize: 12, color: colors.textMuted },
});
