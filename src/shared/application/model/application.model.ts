import { Schema, model, Document, Types } from "mongoose";

export type ApplicationStatus = "pending" | "shortlisted" | "selected" | "rejected";
export type OrgInterviewStatus = "invited" | "completed" | "expired" | "cancelled";

export type OrgInterviewViolationType =
  | "tab_hidden"
  | "window_blur"
  | "fullscreen_exit"
  | "camera_off";

export interface IOrgInterviewViolation {
  type: OrgInterviewViolationType;
  at: Date;
}

export interface IOrgInterview {
  status?: OrgInterviewStatus;
  token?: string;
  expiresAt?: Date;
  invitedAt?: Date;
  completedAt?: Date;
  startedAt?: Date;
  cancelledAt?: Date;
  cancelReason?: string;
  cancelledBy?: "proctoring" | "hr";
  violations?: IOrgInterviewViolation[];
  notes?: string;
  calendarLink?: string;
}

export interface IAiInterview {
  scheduled: boolean;
  dateTime?: Date;
  message?: string;
  calendarLink?: string;
}

export interface IApplication extends Document {
  jobId: Types.ObjectId;
  candidateId: Types.ObjectId;
  resumeSnapshotSkills: string[];
  matchScore: number;
  matched: boolean;
  status: ApplicationStatus;
  interviewSessionId?: Types.ObjectId;
  orgInterviewSessionId?: Types.ObjectId;
  aiInterview: IAiInterview;
  orgInterview: IOrgInterview;
  createdAt: Date;
  updatedAt: Date;
}

const orgInterviewSchema = new Schema<IOrgInterview>(
  {
    status: { type: String, enum: ["invited", "completed", "expired", "cancelled"], required: false },
    token: { type: String, required: false },
    expiresAt: { type: Date, required: false },
    invitedAt: { type: Date, required: false },
    completedAt: { type: Date, required: false },
    startedAt: { type: Date, required: false },
    cancelledAt: { type: Date, required: false },
    cancelReason: { type: String, required: false },
    cancelledBy: { type: String, enum: ["proctoring", "hr"], required: false },
    violations: {
      type: [
        new Schema<IOrgInterviewViolation>(
          {
            type: {
              type: String,
              enum: ["tab_hidden", "window_blur", "fullscreen_exit", "camera_off"],
              required: true,
            },
            at: { type: Date, required: true },
          },
          { _id: false }
        ),
      ],
      default: undefined,
    },
    notes: { type: String, required: false },
    calendarLink: { type: String, required: false },
  },
  { _id: false }
);

const aiInterviewSchema = new Schema<IAiInterview>(
  {
    scheduled: { type: Boolean, required: true, default: false },
    dateTime: { type: Date, required: false },
    message: { type: String, required: false },
    calendarLink: { type: String, required: false },
  },
  { _id: false }
);

const applicationSchema = new Schema<IApplication>(
  {
    jobId: {
      type: Schema.Types.ObjectId,
      ref: "Job",
      required: true,
      index: true,
    },
    candidateId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    resumeSnapshotSkills: {
      type: [String],
      default: [],
    },
    matchScore: {
      type: Number,
      required: true,
      default: 0,
    },
    matched: {
      type: Boolean,
      required: true,
      default: false,
    },
    status: {
      type: String,
      enum: ["pending", "shortlisted", "selected", "rejected"],
      required: true,
      default: "pending",
    },
    interviewSessionId: {
      type: Schema.Types.ObjectId,
      ref: "InterviewSession",
      required: false,
    },
    orgInterviewSessionId: {
      type: Schema.Types.ObjectId,
      ref: "InterviewSession",
      required: false,
    },
    aiInterview: {
      type: aiInterviewSchema,
      default: () => ({ scheduled: false }),
    },
    orgInterview: {
      type: orgInterviewSchema,
      default: () => ({}),
    },
  },
  { timestamps: true }
);

// One application per candidate per job.
applicationSchema.index({ jobId: 1, candidateId: 1 }, { unique: true });
applicationSchema.index({ "orgInterview.token": 1 }, { unique: true, sparse: true });

export const Application = model<IApplication>("Application", applicationSchema);
