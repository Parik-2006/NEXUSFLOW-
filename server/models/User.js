import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import { randomBytes } from "crypto";

const UserSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, "Name is required"],
      trim: true,
    },
    email: {
      type: String,
      required: [true, "Email is required"],
      unique: true,
      lowercase: true,
      trim: true,
      index: true,
    },
    password: {
      type: String,
      required: [true, "Password is required"],
      select: false, // Do not return password by default in queries
    },
    avatar: {
      type: String,
      default: "", // Base64 data URL or image URL
    },
    bio: {
      type: String,
      default: "",
    },
    role: {
      type: String,
      default: "Product Builder",
    },
    experience: {
      type: String,
      default: "Mid-level",
    },
    skills: {
      type: [String],
      default: ["Frontend"],
    },
    googleId: {
      type: String,
      default: "",
      index: true,
    },
    authProvider: {
      type: String,
      enum: ["local", "google"],
      default: "local",
    },
    // Phase 2: bumped on password reset (and future "log out everywhere");
    // tokens carry it as "tv" and are rejected when it no longer matches.
    tokenVersion: {
      type: Number,
      default: 0,
    },
    passwordChangedAt: {
      type: Date,
      default: null,
    },
    chatRead: {
      // Map of "<scope>" -> ISO timestamp of the last read message
      // scope = "global" for global chat, "<teamId>" for team chat.
      type: Map,
      of: Date,
      default: () => new Map(),
    },
  },
  {
    timestamps: true,
  }
);

// Hash password before saving if modified
// Mongoose 9: async pre middleware without next(); a thrown error aborts the save.
UserSchema.pre("save", async function () {
  if (!this.isModified("password")) return;
  const salt = await bcrypt.genSalt(10);
  this.password = await bcrypt.hash(this.password, salt);
});

// Compare password method for login authentication
UserSchema.methods.comparePassword = async function (candidatePassword) {
  return bcrypt.compare(candidatePassword, this.password);
};

// Release hardening (2026-12-15): when no account matches, the login handler
// still performs one bcrypt comparison at the same cost against a random
// per-process hash, so response time does not reveal whether an address is
// registered (before: ~1 ms for unknown vs ~150 ms for known accounts).
let dummyHash = null;
export async function equalizeLoginTiming(candidatePassword) {
  dummyHash ??= bcrypt.hash(randomBytes(18).toString("base64"), 10);
  await bcrypt.compare(String(candidatePassword ?? ""), await dummyHash);
  return false;
}

export default mongoose.model("User", UserSchema);
