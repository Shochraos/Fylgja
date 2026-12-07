import { z } from 'zod';

export const usernameInput = z.string().trim().min(1).max(64);
