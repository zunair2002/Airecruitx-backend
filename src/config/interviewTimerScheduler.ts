import cron from "node-cron";
import {
  finalizeExpiredSessions,
  recoverPendingInterviewJobs,
} from "../candidate/interview/service/interview.service";

//Checks and completes expired interviews every 30 seconds without processing them twice.
export const startInterviewTimerScheduler = (): void => {
  let running = false;
  const sweep = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      const n = await finalizeExpiredSessions();
      if (n > 0) console.log(`[interviewTimerScheduler] Finishing ${n} timed-out interview(s).`);
      const recovered = await recoverPendingInterviewJobs();
      if (recovered > 0) {
        console.log(`[interviewTimerScheduler] Restarted ${recovered} pending interview task(s).`);
      }
    } catch (error) {
      console.error("[interviewTimerScheduler] Failed to recover interview tasks:", error);
    } finally {
      running = false;
    }
  };
  void sweep();
  cron.schedule("*/30 * * * * *", sweep);
};
