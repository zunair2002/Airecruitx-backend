import crypto from "crypto";
import { Types } from "mongoose";
import { Application, IApplication, ApplicationStatus } from "../../../shared/application/model/application.model";
import { Job } from "../../../shared/job/model/job.model";
import { User } from "../../../shared/user/model/user.model";
import { InterviewSession } from "../../../candidate/interview/model/interviewSession.model";
import * as interviewService from "../../../candidate/interview/service/interview.service";
import { AppError } from "../../../utils/AppError";
import { emitToUser } from "../../../config/socket";
import {
  sendAiInterviewInvite,
  sendOrgInterviewCancelled,
  sendOrgInterviewInvite,
} from "../../../shared/email/email.service";
import { Notification } from "../../../shared/notification/model/notification.model";
import { OrgInterviewQuestionSet } from "../../job-posting/model/orgInterviewQuestionSet.model";
import { cancelOrgInterview } from "../../../candidate/applications/service/application.service";

const appBaseUrl = (): string => process.env.APP_BASE_URL || "http://localhost:3000";

// In-app notification (bell list + realtime toast) — best-effort, never blocks the action.
const notifyUser = async (userId: string, message: string): Promise<void> => {
  try {
    const notification = await Notification.create({ userId, message });
    emitToUser(userId, "admin:notification", { notificationId: notification._id, message });
  } catch (error) {
    console.error(`[notifyUser] Failed to notify user ${userId}:`, error);
  }
};


const buildAiInterviewLink = (sessionId: string): string =>
  `${appBaseUrl()}/candidate/interview/session/${sessionId}`;

const emailAiInterviewLink = async (
  application: IApplication,
  jobTitle: string,
  options: { dateTime?: Date; message?: string; calendarLink?: string } = {}
): Promise<void> => {
  if (!application.interviewSessionId) return;
  const sessionLink = buildAiInterviewLink(application.interviewSessionId.toString());
  try {
    const candidate = await User.findById(application.candidateId);
    if (candidate) {
      await sendAiInterviewInvite(candidate.email, candidate.name, jobTitle, sessionLink, options);
    }
  } catch (error) {
    console.error(`[emailAiInterviewLink] Failed to email AI interview link for application ${application._id}:`, error);
  }
  await notifyUser(
    application.candidateId.toString(),
    `Your AI interview for ${jobTitle} is ready — check your email for the link to start it.`
  );
};

// HR must upload interview questions for a job before inviting candidates to the organisational interview.
const assertQuestionPool = async (jobId: string): Promise<void> => {
  const questionSet = await OrgInterviewQuestionSet.findOne({ jobId }, "questions");
  if (!questionSet || questionSet.questions.length === 0) {
    throw new AppError(
      "Upload a question pool for this job before inviting candidates (My jobs → Question pool).",
      409
    );
  }
};

const requireOwnedJob = async (hrId: string, jobId: string) => {
  const job = await Job.findOne({ _id: jobId, hrId });
  if (!job) {
    throw new AppError("Job not found", 404);
  }
  return job;
};

// Adds completed AI and HR interview scores to each application so HR can view them together with the ATS match score.
const attachInterviewScores = async (applications: IApplication[]) => {
  const sessionIds = applications
    .flatMap((a) => [a.interviewSessionId, a.orgInterviewSessionId])
    .filter((id): id is Types.ObjectId => Boolean(id));

  const sessions = sessionIds.length
    ? await InterviewSession.find({ _id: { $in: sessionIds } }, "status score result")
    : [];
  const sessionById = new Map(sessions.map((s) => [s._id.toString(), s]));

  return applications.map((application) => {
    const aiSession = application.interviewSessionId && sessionById.get(application.interviewSessionId.toString());
    const orgSession =
      application.orgInterviewSessionId && sessionById.get(application.orgInterviewSessionId.toString());

    const obj = application.toObject() as IApplication & {
      aiInterviewScore?: number;
      aiInterviewResult?: string;
      orgInterviewScore?: number;
      orgInterviewResult?: string;
    };
    if (aiSession?.status === "completed" || aiSession?.status === "expired") {
      obj.aiInterviewScore = aiSession.score;
      obj.aiInterviewResult = aiSession.result;
    }
    if (orgSession?.status === "completed" || orgSession?.status === "expired") {
      obj.orgInterviewScore = orgSession.score;
      obj.orgInterviewResult = orgSession.result;
    }
    return obj;
  });
};

// Lets HR filter applicants by match score, e.g. only candidates with 80% or higher match.
export const listApplicationsForJob = async (hrId: string, jobId: string, minMatchScore?: number) => {
  await requireOwnedJob(hrId, jobId);
  const filter: Record<string, unknown> = { jobId };
  if (minMatchScore !== undefined) filter.matchScore = { $gte: minMatchScore };
  const applications = await Application.find(filter).populate("candidateId", "name email").sort({ matchScore: -1 });
  return attachInterviewScores(applications);
};

export const listMatchedApplicationsForJob = async (hrId: string, jobId: string, minMatchScore?: number) => {
  await requireOwnedJob(hrId, jobId);
  const filter: Record<string, unknown> = { jobId, matched: true };
  if (minMatchScore !== undefined) filter.matchScore = { $gte: minMatchScore };
  const applications = await Application.find(filter).populate("candidateId", "name email").sort({ matchScore: -1 });
  return attachInterviewScores(applications);
};

export const getApplicationReport = async (hrId: string, applicationId: string) => {
  const application = await Application.findById(applicationId).populate("candidateId", "name email");
  if (!application) {
    throw new AppError("Application not found", 404);
  }
  await requireOwnedJob(hrId, application.jobId.toString());

  const [interviewSession, orgInterviewSession] = await Promise.all([
    application.interviewSessionId ? InterviewSession.findById(application.interviewSessionId) : null,
    application.orgInterviewSessionId
      ? InterviewSession.findById(application.orgInterviewSessionId)
      : null,
  ]);

  // Org interview: warm-up answers come back as "introduction" (no score); turns = pool questions only
  return {
    application,
    interviewSession,
    orgInterviewSession: orgInterviewSession ? interviewService.buildHrSessionView(orgInterviewSession) : null,
  };
};

const assertHrOwnsApplication = async (hrId: string, applicationId: string): Promise<IApplication> => {
  const application = await Application.findById(applicationId);
  if (!application) {
    throw new AppError("Application not found", 404);
  }
  await requireOwnedJob(hrId, application.jobId.toString());
  return application;
};

const APPLICATION_STATUSES: ApplicationStatus[] = ["pending", "shortlisted", "selected", "rejected"];

const applicationStatusNotification = (status: ApplicationStatus): string => {
  switch (status) {
    case "selected":
      return "Congratulations — your application has been selected. The hiring team will contact you about the next steps.";
    case "rejected":
      return "Update on your application: after review, the hiring team will not be moving forward at this time.";
    case "shortlisted":
      return "Good news — your application has been shortlisted for further review.";
    default:
      return "Your application status has been updated by the hiring team.";
  }
};

// Applications can move between pending, shortlisted, rejected, and selected, but selection requires a completed interview.
const ALLOWED_STATUS_TRANSITIONS: Record<ApplicationStatus, ApplicationStatus[]> = {
  pending: ["shortlisted", "rejected"],
  shortlisted: ["selected", "rejected"],
  selected: [],
  rejected: ["shortlisted"], // lets HR undo an accidental rejection
};

// Statuses HR may send an org-interview invite to.
const ORG_INVITE_STATUSES: ApplicationStatus[] = ["shortlisted", "selected"];

const hasCompletedInterview = async (application: IApplication): Promise<boolean> => {
  if (application.orgInterview?.status === "completed") return true;
  const sessionIds = [application.interviewSessionId, application.orgInterviewSessionId].filter(
    (id): id is Types.ObjectId => Boolean(id)
  );
  if (!sessionIds.length) return false;
  return Boolean(await InterviewSession.exists({ _id: { $in: sessionIds }, status: "completed" }));
};

// Throws a 400 if `application` may not move to `status`. Same-status is a no-op and allowed.
const assertStatusTransition = async (application: IApplication, status: ApplicationStatus) => {
  if (application.status === status) return;
  if ((application.status === "selected" && status === "rejected") || (application.status === "rejected" && status === "selected"))
    throw new AppError("A different final decision was already recorded.", 409);
  if (!ALLOWED_STATUS_TRANSITIONS[application.status]?.includes(status)) {
    throw new AppError(`Cannot change application status from "${application.status}" to "${status}"`, 400);
  }
  if (status === "selected" && !(await hasCompletedInterview(application))) {
    throw new AppError("Candidate can only be selected after completing the AI or organizational interview", 400);
  }
};

const applyStatus = async (application: IApplication, status: ApplicationStatus) => {
  if (application.status === status) return application;
  const updated = await Application.findOneAndUpdate(
    { _id: application._id, jobId: application.jobId, status: application.status },
    { $set: { status } },
    { new: true },
  );
  if (!updated) {
    const current = await Application.findById(application._id);
    if (current?.status === status) return current;
    throw new AppError("Application status changed. Refresh the application.", 409);
  }

  // Save the HR decision so it is visible in the candidate's notification
  // inbox even if they were offline when the real-time event was emitted.
  await notifyUser(
    application.candidateId.toString(),
    applicationStatusNotification(updated.status)
  );

  emitToUser(application.candidateId.toString(), "application:status", {
    applicationId: application._id,
    jobId: application.jobId,
    status: updated.status,
  });
  return updated;
};

export const updateApplicationStatus = async (
  hrId: string,
  applicationId: string,
  status: ApplicationStatus
): Promise<IApplication> => {
  if (!APPLICATION_STATUSES.includes(status)) {
    throw new AppError("Invalid status", 400);
  }

  const application = await assertHrOwnsApplication(hrId, applicationId);
  await assertStatusTransition(application, status);
  return applyStatus(application, status);
};

// Allows HR to shortlist or reject multiple applicants at once, after validating all applications first.
export const bulkUpdateApplicationStatus = async (
  hrId: string,
  applicationIds: string[],
  status: ApplicationStatus
): Promise<IApplication[]> => {
  if (!APPLICATION_STATUSES.includes(status)) {
    throw new AppError("Invalid status", 400);
  }

  const applications: IApplication[] = [];
  const failures: string[] = [];
  for (const applicationId of applicationIds) {
    const application = await assertHrOwnsApplication(hrId, applicationId);
    try {
      await assertStatusTransition(application, status);
      applications.push(application);
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      failures.push(`${applicationId}: ${error.message}`);
    }
  }
  if (failures.length) {
    throw new AppError(`Status not updated. ${failures.join("; ")}`, 400);
  }

  const results: IApplication[] = [];
  for (const application of applications) {
    results.push(await applyStatus(application, status));
  }
  return results;
};

const INTERVIEW_DURATION_MINUTES = 30;

// Converts a date into the UTC format required by Google Calendar.
const toGoogleCalendarDate = (date: Date): string => date.toISOString().replace(/[-:]/g, "").split(".")[0] + "Z";

// the candidate just clicks it to add the event to their own calendar.
const buildGoogleCalendarLink = (jobTitle: string, dateTime: Date, message?: string): string => {
  const start = toGoogleCalendarDate(dateTime);
  const end = toGoogleCalendarDate(new Date(dateTime.getTime() + INTERVIEW_DURATION_MINUTES * 60_000));

  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: `AI Interview — ${jobTitle}`,
    dates: `${start}/${end}`,
    details: message || "Your AI interview slot for this application.",
  });

  return `https://calendar.google.com/calendar/render?${params.toString()}`;
};

interface ScheduleAiInterviewInput {
  dateTime: string;
  message?: string;
}

export const scheduleAiInterview = async (
  hrId: string,
  applicationId: string,
  input: ScheduleAiInterviewInput
): Promise<IApplication> => {
  const application = await assertHrOwnsApplication(hrId, applicationId);
  const job = await requireOwnedJob(hrId, application.jobId.toString());

  if (!application.matched) {
    throw new AppError("Only matched applicants can have an AI interview scheduled", 400);
  }
  if (!input.dateTime) {
    throw new AppError("dateTime is required", 400);
  }

  const dateTime = new Date(input.dateTime);
  const calendarLink = buildGoogleCalendarLink(job.title, dateTime, input.message);

// Matlab candidate ki practice interviews alag hoti hain, aur HR ke job interview ke liye separate session banta hai.
  const session = await interviewService.startInterview(
    application.candidateId.toString(),
    applicationId,
    { jobTitle: job.title, requiredSkills: job.requiredSkills }
  );
  application.interviewSessionId = session._id as any;

  application.aiInterview = {
    scheduled: true,
    dateTime,
    message: input.message,
    calendarLink,
  };
  await application.save();

  emitToUser(application.candidateId.toString(), "application:ai-interview-scheduled", {
    applicationId: application._id,
    jobId: application.jobId,
    aiInterview: application.aiInterview,
    interviewSessionId: application.interviewSessionId,
  });

  await emailAiInterviewLink(application, job.title, {
    dateTime,
    message: input.message,
    calendarLink,
  });

  return application;
};

const DEFAULT_ORG_INTERVIEW_VALIDITY_DAYS = 2;

const buildOrgInterviewLink = (token: string): string =>
  `${appBaseUrl()}/candidate/interview/org?token=${token}`;

// Formats a Date as the YYYYMMDD form Google Calendar's URL API expects for all-day events.
const toGoogleCalendarAllDayDate = (date: Date): string => date.toISOString().slice(0, 10).replace(/-/g, "");

// Creates an all-day calendar event showing the full period in which the candidate can take the interview, rather than a fixed time slot.
const buildOrgInterviewCalendarLink = (
  jobTitle: string,
  invitedAt: Date,
  expiresAt: Date,
  joinLink: string
): string => {
  const start = toGoogleCalendarAllDayDate(invitedAt);
// Adds one extra day because Google Calendar excludes the end date, ensuring the expiry day is included.
  const endExclusive = new Date(expiresAt);
  endExclusive.setDate(endExclusive.getDate() + 1);
  const end = toGoogleCalendarAllDayDate(endExclusive);

  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: `AI Interview available — ${jobTitle}`,
    dates: `${start}/${end}`,
    details: `Complete your AI interview for ${jobTitle} anytime before ${expiresAt.toLocaleString()}.\n${joinLink}`,
  });

  return `https://calendar.google.com/calendar/render?${params.toString()}`;
};

// Sends the candidate a unique interview link valid for 2 days. The interview session is created only when the candidate opens the link.
export const inviteToOrgInterview = async (
  hrId: string,
  applicationId: string,
  validityDays: number = DEFAULT_ORG_INTERVIEW_VALIDITY_DAYS
): Promise<IApplication> => {
  const application = await assertHrOwnsApplication(hrId, applicationId);

  if (!ORG_INVITE_STATUSES.includes(application.status)) {
    throw new AppError("Only shortlisted or selected candidates can be invited to an organizational interview", 400);
  }
  if (!Number.isFinite(validityDays) || validityDays <= 0) {
    throw new AppError("validityDays must be a positive number", 400);
  }
  await assertQuestionPool(application.jobId.toString());

// After cancellation, re-inviting creates a new interview session because the old one cannot accept answers.
  if (application.orgInterview?.status === "cancelled") {
    application.orgInterviewSessionId = undefined;
  }

  const token = crypto.randomBytes(32).toString("hex");
  const now = new Date();
  const expiresAt = new Date(now.getTime() + validityDays * 24 * 60 * 60 * 1000);
  const joinLink = buildOrgInterviewLink(token);

  const job = await Job.findById(application.jobId);
  const calendarLink = buildOrgInterviewCalendarLink(job?.title ?? "your interview", now, expiresAt, joinLink);

  application.orgInterview = {
    status: "invited",
    token,
    expiresAt,
    invitedAt: now,
    calendarLink,
    notes: application.orgInterview?.notes,
  };
  await application.save();
// If the invite email fails, the invite is still created and HR can access its link in the app.
  try {
    const candidate = await User.findById(application.candidateId);
    if (candidate && job) {
      await sendOrgInterviewInvite(
        candidate.email,
        candidate.name,
        job.title,
        joinLink,
        expiresAt,
        calendarLink
      );
    }
  } catch (error) {
    console.error(`[inviteToOrgInterview] Failed to send invite email for application ${applicationId}:`, error);
  }

  emitToUser(application.candidateId.toString(), "application:org-interview", {
    applicationId: application._id,
    jobId: application.jobId,
    orgInterview: { status: application.orgInterview.status, expiresAt: application.orgInterview.expiresAt },
  });

  return application;
};

// Allows HR to select matched candidates and invite them all at once instead of one by one.
export const bulkInviteToOrgInterview = async (
  hrId: string,
  applicationIds: string[],
  validityDays?: number
): Promise<IApplication[]> => {

  // Checks all jobs' question pools first, so the batch fails if any pool is missing.

  const applications = await Promise.all(applicationIds.map((id) => assertHrOwnsApplication(hrId, id)));
  const notEligible = applications.filter((a) => !ORG_INVITE_STATUSES.includes(a.status));
  if (notEligible.length) {
    throw new AppError(
      `Only shortlisted or selected candidates can be invited to an organizational interview: ${notEligible
        .map((a) => a._id.toString())
        .join(", ")}`,
      400
    );
  }
  const jobIds = [...new Set(applications.map((a) => a.jobId.toString()))];
  await Promise.all(jobIds.map(assertQuestionPool));

  const results: IApplication[] = [];
  for (const applicationId of applicationIds) {
    results.push(await inviteToOrgInterview(hrId, applicationId, validityDays));
  }
  return results;
};
// HR can cancel a sent interview invite, making its token link unusable for the candidate.
export const cancelOrgInterviewInvite = async (
  hrId: string,
  applicationId: string,
  reason?: string
): Promise<IApplication> => {
  const application = await assertHrOwnsApplication(hrId, applicationId);
  const { status, expiresAt } = application.orgInterview ?? {};

  if (status !== "invited" || (expiresAt && expiresAt.getTime() < Date.now())) {
    throw new AppError(
      status === "cancelled"
        ? "This invite was already cancelled"
        : "Only an active (sent, not completed or expired) invite can be cancelled",
      409
    );
  }

  const cleanReason = typeof reason === "string" ? reason.trim().slice(0, 300) : "";
  await cancelOrgInterview(application, cleanReason || "Cancelled by the hiring team.", "hr");

  const job = await Job.findById(application.jobId);
  const jobTitle = job?.title ?? "your application";
  try {
    const candidate = await User.findById(application.candidateId);
    if (candidate) {
      await sendOrgInterviewCancelled(candidate.email, candidate.name, jobTitle, cleanReason || undefined);
    }
  } catch (error) {
    console.error(`[cancelOrgInterviewInvite] Failed to send cancellation email for application ${applicationId}:`, error);
  }
  await notifyUser(
    application.candidateId.toString(),
    `Your organisational interview invite for ${jobTitle} was cancelled by the hiring team.`
  );

  emitToUser(application.candidateId.toString(), "application:org-interview", {
    applicationId: application._id,
    jobId: application.jobId,
    orgInterview: {
      status: application.orgInterview.status,
      expiresAt: application.orgInterview.expiresAt,
      cancelledAt: application.orgInterview.cancelledAt,
    },
  });

  return application;
};

// Allows HR to restart AI interviews for multiple matched applicants and email them their interview links. Unmatched applicants are skipped.
export const bulkTriggerAiInterview = async (
  hrId: string,
  applicationIds: string[]
): Promise<IApplication[]> => {
  const results: IApplication[] = [];
  for (const applicationId of applicationIds) {
    const application = await assertHrOwnsApplication(hrId, applicationId);
    if (!application.matched) {
      results.push(application);
      continue;
    }

    const job = await requireOwnedJob(hrId, application.jobId.toString());

    // If a session already exists, HR approval resends the interview link unless the interview is finished.
    if (application.interviewSessionId) {
      const existing = await InterviewSession.findById(application.interviewSessionId, "status");
      if (existing && existing.status !== "completed" && existing.status !== "expired") {
        await emailAiInterviewLink(application, job.title);
      }
      results.push(application);
      continue;
    }

    try {
      const session = await interviewService.startInterview(
        application.candidateId.toString(),
        applicationId,
        { jobTitle: job.title, requiredSkills: job.requiredSkills }
      );
      application.interviewSessionId = session._id as any;
      application.aiInterview = { scheduled: true, dateTime: new Date() };
      await application.save();
      await emailAiInterviewLink(application, job.title);
    } catch (error) {
      console.error(`[bulkTriggerAiInterview] Failed to start AI interview for application ${applicationId}:`, error);
    }
    results.push(application);
  }
  return results;
};
