import type { Metadata } from "next";
import { AnalysisView } from "@/components/analysis-view";
import { listBehaviour } from "@/lib/runs.server";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Behaviour analysis · Last Agent Standing" };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export default async function AnalysisPage({ searchParams }: Props) {
  const sp = await searchParams;
  const runs = await listBehaviour();
  return <AnalysisView initial={runs} initialScope={sp.scope === "all" ? "all" : "pilots"} />;
}
