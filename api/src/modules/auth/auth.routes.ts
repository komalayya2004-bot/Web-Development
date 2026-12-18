import { Router } from 'express';
import { z } from 'zod';
import { invalidCredentials, login } from './auth.service.js';

const loginSchema = z.object({
  email: z.string().trim().min(1).max(254),
  password: z.string().min(1).max(200),
});

export const authRouter = Router();

// Fixed address required by the client: POST /api/v1/auth/login
authRouter.post('/auth/login', async (req, res) => {
  const body = loginSchema.safeParse(req.body);
  // A malformed body is treated as wrong credentials, with the same message.
  if (!body.success) throw invalidCredentials();
  res.json(await login(body.data.email, body.data.password));
});
