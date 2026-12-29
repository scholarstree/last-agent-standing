import "server-only";
import fs from "node:fs";
import { logPath, parseLine, readLines } from "./runs.server";
import { parseBridge, type BridgeEpisode } from "./bridge";

/** Only the record types the bridge replay uses (prompts and calls are skipped before parsing their JSON). */
const WANTED = /"type": ?"(episode_start|bridge_room_end|turn_start|verdict|resolution|turn_end|bridge_cut|vote_end|episode_end|game_groups|team_pick_start|team_room_end|team_pick_verdict|team_pick_end)"/;

/** The bridge episode of a run folder; null if there is no log or the run is not a bridge game. */
export async function loadBridge(id: string): Promise<BridgeEpisode | null> {
  const file = logPath(id);
  if (!file || !fs.existsSync(file)) return null;
  const { lines } = await readLines(file, 0);
  const recs = lines.filter((l) => WANTED.test(l.slice(0, 80))).map(parseLine).filter((r): r is NonNullable<typeof r> => r !== null);
  const es = recs.find((r) => r.type === "episode_start") as Record<string, unknown> | undefined;
  if (!es || es.game !== "bridge") return null;
  return parseBridge(decodeURIComponent(id), recs as unknown as (Record<string, unknown> & { type?: string })[]);
}
