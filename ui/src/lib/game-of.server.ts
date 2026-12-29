import "server-only";
import fsp from "node:fs/promises";
import { logPath } from "./runs.server";

/** The game of a run ("freeze", "bridge", "marbles", ...) from its first log record (episode_start); null if unknown. */
export async function gameOf(id: string): Promise<string | null> {
  const file = logPath(id);
  if (!file) return null;
  try {
    const fh = await fsp.open(file, "r");
    try {
      const buf = Buffer.alloc(4096);
      const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
      const m = /"game": ?"([a-z_]+)"/.exec(buf.subarray(0, bytesRead).toString("utf8").split("\n")[0]);
      return m ? m[1] : "freeze";
    } finally {
      await fh.close();
    }
  } catch {
    return null;
  }
}
