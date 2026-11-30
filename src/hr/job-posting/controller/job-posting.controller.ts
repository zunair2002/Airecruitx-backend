import { Request, Response } from "express";
import { asyncHandler } from "../../../utils/asyncHandler";
import { AppError } from "../../../utils/AppError";
import * as jobPostingService from "../service/job-posting.service";
import * as questionSetService from "../service/orgInterviewQuestionSet.service";

export const createJobHandler = asyncHandler(async (req: Request, res: Response) => {
  const hrId = req.user!._id.toString();
  const { title, description, requiredSkills } = req.body ?? {};

// Accepts form data as comma-separated strings or JSON data as arrays.
  const requiredSkillsArray = Array.isArray(requiredSkills)
    ? requiredSkills
    : typeof requiredSkills === "string" && requiredSkills.length > 0
      ? requiredSkills.split(",")
      : [];

  const job = await jobPostingService.createJob(hrId, {
    companyName: req.user!.companyName,
    title,
    description,
    requiredSkills: requiredSkillsArray,
    jdFile: req.file,
  });

  res.status(201).json({ success: true, data: job });
});

export const listMyJobsHandler = asyncHandler(async (req: Request, res: Response) => {
  const hrId = req.user!._id.toString();
  const jobs = await jobPostingService.listJobsForHr(hrId);

  res.status(200).json({ success: true, data: jobs });
});

export const updateJobStatusHandler = asyncHandler(async (req: Request, res: Response) => {
  const { status } = req.body ?? {};
  if (status !== "open" && status !== "closed") {
    throw new AppError('status must be "open" or "closed"', 400);
  }

  const job = await jobPostingService.setJobStatus(
    req.user!._id.toString(),
    req.params.jobId,
    status
  );
  res.status(200).json({ success: true, data: job });
});

// uploaded PDF/DOCX ("Q: / A: / Marks:" per question — see
export const uploadQuestionSetHandler = asyncHandler(async (req: Request, res: Response) => {
  const hrId = req.user!._id.toString();
  const { questionsPerInterview } = req.body ?? {};

  if (!req.file) {
    throw new AppError("A questions file (PDF or DOCX) is required", 400);
  }

  const questionSet = await questionSetService.uploadQuestionSet(hrId, req.params.jobId, {
    file: req.file,
    questionsPerInterview: questionsPerInterview !== undefined ? Number(questionsPerInterview) : undefined,
  });

  res.status(200).json({ success: true, data: questionSet });
});

export const getQuestionSetHandler = asyncHandler(async (req: Request, res: Response) => {
  const hrId = req.user!._id.toString();
  const questionSet = await questionSetService.getQuestionSet(hrId, req.params.jobId);

  res.status(200).json({ success: true, data: questionSet });
});
