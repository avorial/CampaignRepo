/** Next.js calls this once per server start, before the first request. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.NEXT_PHASE === "phase-production-build") return;
  const { startJobRecovery } = await import("@/lib/jobs");
  startJobRecovery();
}
