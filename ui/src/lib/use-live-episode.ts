"use client";

import { useEffect, useRef, useState } from "react";
import { applyRecord, type RawRecord } from "@/lib/model";
import type { Episode, RunStatus } from "@/lib/types";

/**
 * Tails a live run's log over SSE (`/api/runs/<id>/stream?from=<offset>`) and applies each record to the episode
 * model in place. `version` bumps on every update so callers can re-derive what they show.
 */
export function useLiveEpisode(initial: Episode, offset: number, initialStatus: RunStatus) {
  const epRef = useRef<Episode>(initial);
  const [version, setVersion] = useState(0);
  const [status, setStatus] = useState<RunStatus>(initialStatus);
  const live = status === "live";

  useEffect(() => {
    if (!live) return;
    const es = new EventSource(`/api/runs/${encodeURIComponent(epRef.current.dir)}/stream?from=${offset}`);
    es.addEventListener("records", (e) => {
      try {
        const recs = JSON.parse((e as MessageEvent).data) as RawRecord[];
        for (const r of recs) applyRecord(epRef.current, r);
        setVersion((v) => v + 1);
      } catch {}
    });
    es.addEventListener("end", () => {
      setStatus("finished");
      es.close();
    });
    es.addEventListener("status", (e) => {
      try {
        setStatus(JSON.parse((e as MessageEvent).data).status as RunStatus);
      } catch {}
      es.close();
    });
    return () => es.close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live]);

  return { ep: epRef.current, version, status, live };
}
