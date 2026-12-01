import { z } from 'zod';

export const authStatusSchema = z.object({
  enabled: z.boolean(),
  authenticated: z.boolean(),
});

export const authSetupSchema = z.object({
  passcode: z.string().min(4).max(128),
  currentPasscode: z.string().optional(),
});

export const authLoginSchema = z.object({
  passcode: z.string().min(1),
});

export type AuthStatus = z.infer<typeof authStatusSchema>;
