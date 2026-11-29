import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@/context/AuthContext";
import { API_BASE_URL } from "@/utils/api";
import { errorMessage } from "../types/api";

const API = API_BASE_URL;

export type SortMetrics = {
  timeMs: number;
  comparisons: number;
  swaps: number;
  complexity: string;
};

export type SortAlgoMetric = {
  key: string;
  name: string;
  complexity: string;
  timeMs: number;
  comparisons: number;
  swaps: number;
};

export type TaskAnalytics = {
  n: number;
  algorithms?: SortAlgoMetric[];
  bubbleSort?: SortMetrics;
  mergeSort?: SortMetrics;
  skippedBubbleSort?: boolean;
  reason?: string;
};

/**
 * useTaskAnalytics — fetches Bubble Sort vs Merge Sort execution metrics
 * for a team's task list (Task Analytics Engine).
 */
export function useTaskAnalytics(teamId: string | undefined) {
  const { token } = useAuth();
  const [analytics, setAnalytics] = useState<TaskAnalytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);

  const fetchAnalytics = useCallback(async () => {
    if (!teamId || typeof teamId !== "string" || !teamId.trim()) {
      setLoading(false);
      return;
    }
    try {
      setLoading(true);
      const res = await fetch(`${API}/api/teams/${teamId}/tasks/analytics`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setAnalytics(await res.json());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e : new Error(errorMessage(e)));
    } finally {
      setLoading(false);
    }
  }, [teamId, token]);

  useEffect(() => { fetchAnalytics(); }, [fetchAnalytics]);

  return { analytics, loading, error, refetch: fetchAnalytics };
}
