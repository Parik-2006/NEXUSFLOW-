/**
 * RefreshSession — NEXUSFLOW Phase 5.1 (Task 3)
 * One document per issued web refresh token (stored as a SHA-256 hash only).
 * Tokens of one login form a "family"; rotation marks the old token rotated
 * and links its successor. Reuse outside the grace window revokes the family.
 */
import mongoose from "mongoose";

const RefreshSessionSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    familyId: { type: String, required: true },
    tokenHash: { type: String, required: true, unique: true },
    tokenVersion: { type: Number, default: 0 }, // user's tokenVersion at issue
    expiresAt: { type: Date, required: true },
    rotatedAt: { type: Date, default: null },
    replacedByHash: { type: String, default: null },
    revokedAt: { type: Date, default: null },
    revokedReason: { type: String, default: null },
  },
  { timestamps: true }
);

RefreshSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 }); // storage reclamation only
RefreshSessionSchema.index({ userId: 1, revokedAt: 1 });
RefreshSessionSchema.index({ familyId: 1 });

export default mongoose.model("RefreshSession", RefreshSessionSchema);
