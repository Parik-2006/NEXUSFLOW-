/**
 * Workspace tutorial state (per project, on this device).
 *
 *  - pending: set when the user creates the project, so the methodology
 *    tutorial opens automatically on the first visit after creation.
 *  - seen:    set once the tutorial is finished, skipped or closed, so it is
 *    never reopened automatically. The header "Guide" button always works.
 */
import { getItem, setItem, deleteItem } from "./storage";

const pendingKey = (teamId: string) => `nf_guide_pending_${teamId}`;
const seenKey = (teamId: string) => `nf_guide_seen_${teamId}`;

export async function markGuidePending(teamId: string): Promise<void> {
  if (teamId) await setItem(pendingKey(teamId), "1");
}

/** True when the tutorial should open automatically for this project. */
export async function shouldAutoOpenGuide(teamId: string): Promise<boolean> {
  if (!teamId) return false;
  const [pending, seen] = await Promise.all([getItem(pendingKey(teamId)), getItem(seenKey(teamId))]);
  return pending === "1" && seen !== "1";
}

export async function markGuideSeen(teamId: string): Promise<void> {
  if (!teamId) return;
  await setItem(seenKey(teamId), "1");
  await deleteItem(pendingKey(teamId));
}
