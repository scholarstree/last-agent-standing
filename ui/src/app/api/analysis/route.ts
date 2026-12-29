import { listBehaviour } from "@/lib/runs.server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  const runs = await listBehaviour();
  return Response.json({ runs }, { headers: { "Cache-Control": "no-store" } });
}
