import { z } from 'zod';

const email = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email({ message: 'Enter a valid email address' }))
  .pipe(z.string().max(191));
const password = z.string().min(1, 'Enter your password').max(200);
const newPassword = z.string().min(10, 'Use at least 10 characters').max(200);
const code = z
  .string()
  .trim()
  .regex(/^\d{6}$/, 'Enter the 6-digit code');

export const registerSchema = z.object({
  name: z.string().trim().min(2, 'Enter your name').max(120),
  email,
  password: newPassword,
  workspaceName: z.string().trim().min(2).max(120).optional(),
  country: z.string().length(2).toUpperCase().optional(),
  inviteToken: z.string().max(200).optional(),
  // Referral code (also read from the ?ref cookie set on the marketing site).
  ref: z.string().trim().max(16).optional(),
  // Marketers programme (D-213): the ID of the marketer who brought them, or sign up as a marketer.
  marketerId: z.string().trim().max(24).optional(),
  asMarketer: z.boolean().optional(),
  phone: z.string().trim().max(32).optional(),
  // Hidden from people; bots fill it (D-204).
  website2: z.string().max(500).optional(),
});

export const loginSchema = z.object({ email, password });
export const login2faSchema = z.union([
  z.object({ code }),
  z.object({ recoveryCode: z.string().trim().min(8).max(20) }),
]);
export const tokenSchema = z.object({ token: z.string().min(10).max(200) });
export const forgotSchema = z.object({ email });
export const resetSchema = z.object({ token: z.string().min(10).max(200), password: newPassword });
export const enable2faSchema = z.object({ code });
export const disable2faSchema = z.object({ password, code });
export const profileSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  locale: z.string().max(16).optional(),
  timezone: z.string().max(64).nullable().optional(),
});
export const emailChangeSchema = z.object({
  newEmail: z.email().trim().toLowerCase().max(254),
  password: z.string().min(1).max(200),
});
export const passwordChangeSchema = z.object({ currentPassword: password, newPassword });
export const deleteAccountSchema = z.object({ password, confirm: z.literal('DELETE') });
export const idParam = z.object({ id: z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/) });
