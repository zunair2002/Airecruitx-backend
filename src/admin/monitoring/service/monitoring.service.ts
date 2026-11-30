import mongoose from "mongoose";
import { SupportTicket } from "../../../shared/support/model/supportTicket.model";

// Errors are no longer persisted to the database (see error.middleware.ts) every
export const getMonitoringSnapshot = async () => {
  const openTicketCount = await SupportTicket.countDocuments({ status: "open" });

  return {
    dbState: mongoose.connection.readyState, // 1 = connected
    uptimeSeconds: Math.round(process.uptime()),
    openTicketCount,
  };
};
