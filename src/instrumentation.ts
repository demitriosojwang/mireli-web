export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.MIRELI_DEMO_MODE === "true") return;
  const interval = 60 * 60 * 1000;

  // Monthly founder settlement scheduler. Off unless explicitly enabled. Even
  // when enabled, real payouts still require every approved finance gate.
  if (process.env.MIRELI_FOUNDER_SETTLEMENT_AUTOMATION === "true") {
    const runFounderSettlement = async () => {
      try {
        const { runMonthlyFounderSettlement } = await import("@/lib/finance/founders");
        await runMonthlyFounderSettlement();
      } catch (error) {
        console.error("finance.founder_settlement.automation.failed", { name: error instanceof Error ? error.name : "Unknown" });
      } finally {
        setTimeout(runFounderSettlement, interval).unref();
      }
    };
    setTimeout(runFounderSettlement, 5 * 60_000).unref();
  }

  if (!process.env.DRIVER_DOCUMENT_BUCKET) return;
  const { maintainDriverDocuments } = await import("@/lib/driver/document-maintenance");
  const run = async () => {
    try {
      await maintainDriverDocuments();
    } catch (error) {
      console.error("driver.document.maintenance.failed", { name: error instanceof Error ? error.name : "Unknown" });
    } finally {
      setTimeout(run, interval).unref();
    }
  };
  setTimeout(run, 60_000).unref();
}
