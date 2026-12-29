"use client";

import { useMemo } from "react";
import { StageReplay } from "@/components/stage-replay";
import { useLiveEpisode } from "@/lib/use-live-episode";
import type { Episode, RunStatus } from "@/lib/types";

/**
 * The 3D stage over a run that may still be going. Only resolved turns are handed to the stage (a turn in progress
 * has nothing to play yet); each new resolved turn arrives as a fresh episode object, and the stage follows it.
 */
export function LiveStage({ initial, offset, initialStatus }: { initial: Episode; offset: number; initialStatus: RunStatus }) {
  const { ep, version, live } = useLiveEpisode(initial, offset, initialStatus);
  const resolved = ep.turns.filter((t) => t.resolution && t.end).length; // turn_end written: everything for the turn is in
  // a new object only when the set of resolved turns changes (or the run ends), so replies mid-turn don't re-plan
  const view = useMemo<Episode>(
    () => ({ ...ep, turns: ep.turns.slice(0, resolved) }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ep, resolved, Boolean(ep.end)],
  );
  void version;
  return <StageReplay ep={view} live={live} />;
}
