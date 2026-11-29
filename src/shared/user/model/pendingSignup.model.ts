import { Document, model, Schema } from "mongoose";
import { UserRole } from "./user.model";

/**
 * A short-lived password-signup request.  A real User is created only after
 * the owner proves access to the email address with the OTP.
 */
export interface IPendingSignup extends Document {
  name: string;
  email: string;
  passwordHash: string;
  role: UserRole;
  otpHash: string;
  expiresAt: Date;
}

const pendingSignupSchema = new Schema<IPendingSignup>(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true, select: false },
    role: { type: String, enum: ["candidate", "hr", "admin"], required: true },
    otpHash: { type: String, required: true, select: false },
    // MongoDB removes expired requests automatically. The expiry check in the
    // service remains necessary because the TTL monitor runs periodically.
    expiresAt: { type: Date, required: true, index: { expires: 0 } },
  },
  { timestamps: true },
);

export const PendingSignup = model<IPendingSignup>("PendingSignup", pendingSignupSchema);
