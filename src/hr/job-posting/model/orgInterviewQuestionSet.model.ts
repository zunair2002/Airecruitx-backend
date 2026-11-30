import { Schema, model, Document, Types } from "mongoose";

// The AI generates interview questions and grading criteria; reference answers are never shown to candidates.
export interface IOrgInterviewQuestion {
  question: string;
  referenceAnswer: string;
  marks: number;
}

export interface IOrgInterviewQuestionSet extends Document {
  jobId: Types.ObjectId;
  hrId: Types.ObjectId;
  questions: IOrgInterviewQuestion[];
  questionsPerInterview?: number;
  createdAt: Date;
  updatedAt: Date;
}

const questionSchema = new Schema<IOrgInterviewQuestion>(
  {
    question: { type: String, required: true },
    referenceAnswer: { type: String, required: true },
    marks: { type: Number, required: true, min: 1 },
  },
  { _id: false }
);

const orgInterviewQuestionSetSchema = new Schema<IOrgInterviewQuestionSet>(
  {
    jobId: {
      type: Schema.Types.ObjectId,
      ref: "Job",
      required: true,
      unique: true,
      index: true,
    },
    hrId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    questions: {
      type: [questionSchema],
      required: true,
      validate: {
        validator: (v: unknown[]) => Array.isArray(v) && v.length > 0,
        message: "questions must be a non-empty array",
      },
    },
    questionsPerInterview: { type: Number, required: false, min: 1 },
  },
  { timestamps: true }
);

export const OrgInterviewQuestionSet = model<IOrgInterviewQuestionSet>(
  "OrgInterviewQuestionSet",
  orgInterviewQuestionSetSchema
);
