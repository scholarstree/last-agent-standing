import { AppHeader } from "@/components/app-header";
import { RunsTable } from "@/components/runs-table";
import { listRuns, runsDir } from "@/lib/runs.server";

export const dynamic = "force-dynamic";

export default async function Home() {
  const runs = await listRuns();
  return (
    <div className="flex min-h-svh flex-col">
      <AppHeader>
        <span className="text-muted-foreground/50">/</span>
        <h1 className="text-sm font-medium">Episodes</h1>
      </AppHeader>
      <main className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-6 md:px-6">
        <RunsTable initial={runs} dir={runsDir()} />
      </main>
    </div>
  );
}
