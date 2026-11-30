import cron from "node-cron";
import { expireLapsedPlans } from "../shared/billing/service/billing.service";

//Hourly, expired premium subscriptions are changed back to free, and users are notified.
export const startPlanExpiryScheduler = (): void => {
  let running = false;
  cron.schedule("7 * * * *", async () => {
    if (running) return;
    running = true;
    try {
      const n = await expireLapsedPlans();
      if (n > 0) console.log(`[planExpiryScheduler] Moved ${n} lapsed Premium plan(s) to Free.`);
    } catch (error) {
      console.error("[planExpiryScheduler] Failed to sweep lapsed plans:", error);
    } finally {
      running = false;
    }
  });
};
