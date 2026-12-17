/**
 * Mongoose model for the `users` collection.
 *
 * The persisted shape (UserRecord) is deliberately separate from the public response shape
 * (UserResponse in services/userService.ts): storage can evolve through migrations while the
 * HTTP contract that other repositories depend on changes only on purpose.
 */
import mongoose from 'mongoose';

export const USER_PLANS = ['free', 'pro'] as const;
export type UserPlan = (typeof USER_PLANS)[number];

export interface UserRecord {
  _id: mongoose.Types.ObjectId;
  fullName: string;
  email: string;
  plan: UserPlan;
  createdAt: Date;
  updatedAt: Date;
}

const userSchema = new mongoose.Schema<UserRecord>(
  {
    fullName: { type: String, required: true, trim: true, maxlength: 120 },
    email: { type: String, required: true, trim: true, lowercase: true, maxlength: 254 },
    plan: { type: String, enum: USER_PLANS, default: 'free' },
  },
  { timestamps: true },
);

export const User = mongoose.model<UserRecord>('User', userSchema);
