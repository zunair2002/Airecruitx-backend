import { randomInt } from "crypto";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import { firebaseAuth } from "../../../config/firebase";
import { User, IUser, UserRole } from "../model/user.model";
import { PendingSignup } from "../model/pendingSignup.model";
import { AppError } from "../../../utils/AppError";
import { sendOtpEmail } from "../../email/email.service";

interface SignupInput {
  name: string;
  email: string;
  password: string;
  role: UserRole;
}

interface LoginInput {
  email: string;
  password: string;
}

const generateToken = (userId: string, version = 0) => {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new AppError("JWT_SECRET is not defined in the environment", 500);
  }
  return jwt.sign({ id: userId, version }, secret, {
    expiresIn: "1d", // Token expires in 1 day
  });
};

const OTP_VALIDITY_MS = 10 * 60 * 1000; // 10 minutes

const generateOtp = (): string => String(randomInt(100000, 1000000));

// Creates the account but does NOT log the candidate in — password-based signups must
// verify ownership of the email (via the OTP just sent) before they get a session; see
// verifyEmail below, which is where the token is actually issued. Google accounts skip
// all of this (see googleLogin) since Google has already verified the email.
export const signup = async (input: SignupInput): Promise<{ email: string }> => {
  const { name, email, password, role } = input;
  const normalizedEmail = email.toLowerCase();

  const existing = await User.findOne({ email: normalizedEmail });
  if (existing) {
    throw new AppError("Email already registered", 409);
  }

  const otp = generateOtp();
  const expiresAt = new Date(Date.now() + OTP_VALIDITY_MS);
  const [passwordHash, otpHash] = await Promise.all([bcrypt.hash(password, 10), bcrypt.hash(otp, 10)]);

  // Repeating signup before verification simply replaces the pending code. This
  // lets a user recover when the first email is delayed without creating a User.
  await PendingSignup.findOneAndUpdate({ email: normalizedEmail }, {
    name,
    email: normalizedEmail,
    passwordHash,
    role,
    otpHash,
    expiresAt,
  }, { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true });

  // Wait for SMTP acceptance so failures are visible and resend can recover.
  await sendOtpEmail(normalizedEmail, otp, "signup");

  return { email: normalizedEmail };
};

export const verifyEmail = async (
  email: string,
  otp: string
): Promise<{ token: string; user: IUser }> => {
  const normalizedEmail = email.toLowerCase();
  const existingUser = await User.findOne({ email: normalizedEmail });
  if (existingUser?.emailVerified) {
    throw new AppError("Email is already verified", 409);
  }

  const pending = await PendingSignup.findOne({ email: normalizedEmail }).select("+passwordHash +otpHash");
  if (!pending || pending.expiresAt.getTime() < Date.now()) {
    if (pending) await PendingSignup.deleteOne({ _id: pending._id });
    // Allows accounts created by the prior implementation to finish verification.
    if (existingUser) return verifyLegacyEmail(existingUser, otp);
    throw new AppError("Invalid email or code", 400);
  }
  if (!(await bcrypt.compare(otp, pending.otpHash))) {
    throw new AppError("Invalid email or code", 400);
  }

  // A Google account could have been created for this address since signup.
  if (existingUser) throw new AppError("Email already registered", 409);
  const user = await User.create({
    name: pending.name,
    email: pending.email,
    password: pending.passwordHash,
    role: pending.role,
    authProvider: "password",
    emailVerified: true,
  });
  await PendingSignup.deleteOne({ _id: pending._id });

  const token = generateToken(user._id.toString(), user.sessionVersion);
  return { token, user };
};

export const resendOtp = async (email: string): Promise<{ otp: string }> => {
  const normalizedEmail = email.toLowerCase();
  const user = await User.findOne({ email: normalizedEmail });
  if (user?.emailVerified) {
    throw new AppError("Email is already verified", 409);
  }

  const otp = generateOtp();
  const pending = await PendingSignup.findOne({ email: normalizedEmail });
  if (pending) {
    pending.otpHash = await bcrypt.hash(otp, 10);
    pending.expiresAt = new Date(Date.now() + OTP_VALIDITY_MS);
    await pending.save();
    await sendOtpEmail(pending.email, otp, "resend");
    return { otp };
  }

  if (!user) throw new AppError("Invalid email or code", 400);
  // Compatibility for unverified users created before pending signups existed.
  user.emailOtp = otp;
  user.emailOtpExpiresAt = new Date(Date.now() + OTP_VALIDITY_MS);
  await user.save();

  await sendOtpEmail(user.email, otp, "resend");
  return { otp };
};

const verifyLegacyEmail = async (user: IUser, otp: string): Promise<{ token: string; user: IUser }> => {
  const stored = await User.findById(user._id).select("+emailOtp +emailOtpExpiresAt");
  if (!stored || !stored.emailOtp || !stored.emailOtpExpiresAt || stored.emailOtpExpiresAt.getTime() < Date.now()) {
    throw new AppError("Code has expired. Request a new one.", 410);
  }
  if (stored.emailOtp !== otp) throw new AppError("Invalid email or code", 400);
  stored.emailVerified = true;
  stored.emailOtp = undefined;
  stored.emailOtpExpiresAt = undefined;
  await stored.save();
  return { token: generateToken(stored._id.toString(), stored.sessionVersion), user: stored };
};

export const login = async (
  input: LoginInput
): Promise<{ token: string; user: IUser }> => {
  const { email, password } = input;

  // Find the user and explicitly select the password field (it's select:false by default)
  const user = await User.findOne({ email: email.toLowerCase() }).select(
    "+password"
  );

  if (!user || !user.password) {
    // No user, or user signed up via Google and has no password to compare against
    throw new AppError("Invalid email or password", 401);
  }
  if (!user.isActive) {
    throw new AppError("Account is deactivated", 403);
  }

  const isMatch = await user.comparePassword(password);
  if (!isMatch) {
    throw new AppError("Invalid email or password", 401);
  }
  if (!user.emailVerified) {
    throw new AppError("Please verify your email before logging in", 403);
  }

  const token = generateToken(user._id.toString(), user.sessionVersion);

  user.password = undefined;
  return { token, user };
};

export const googleLogin = async (
  idToken: string,
  role: UserRole = "candidate"
): Promise<{ token: string; user: IUser }> => {
  let decoded;
  try {
    decoded = await firebaseAuth.verifyIdToken(idToken);
  } catch (error) {
    throw new AppError("Invalid or expired Google ID token", 401);
  }

  if (!decoded.email) {
    throw new AppError("Google account has no email", 400);
  }

  const existing = await User.findOne({ email: decoded.email.toLowerCase() });

  if (existing) {
    if (existing.authProvider !== "google") {
      throw new AppError(
        "This email is already registered with a password. Please log in manually.",
        409
      );
    }
    if (!existing.isActive) {
      throw new AppError("Account is deactivated", 403);
    }
    // Existing Google user: no password involved, just issue our own session token.
    const token = generateToken(existing._id.toString(), existing.sessionVersion);
    return { token, user: existing };
  }

  // New Google user: no password field is ever set, matching the schema's optional
  // password. Google has already verified this email, so no OTP step is needed.
  const newUser = await User.create({
    firebaseUid: decoded.uid,
    name: decoded.name || decoded.email.split("@")[0],
    email: decoded.email,
    role,
    authProvider: "google",
    avatarUrl: decoded.picture,
    emailVerified: true,
  });

  const token = generateToken(newUser._id.toString(), newUser.sessionVersion);
  return { token, user: newUser };
};

export const getProfile = async (userId: string): Promise<IUser> => {
  const user = await User.findById(userId);
  if (!user) {
    throw new AppError("User profile not found", 404);
  }
  return user;
};
