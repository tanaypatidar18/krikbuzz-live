import { z } from 'zod';

export const ballsQuerySchema = z.object({
  since: z.coerce.number().int().min(0).default(0),
});

export const simulateRequestSchema = z
  .object({
    action: z.enum(['step', 'start', 'pause', 'reset']).default('step'),
    count: z.coerce.number().int().min(1).max(12).default(1),
    seed: z.string().min(1).max(128).optional(),
    intervalMs: z.coerce.number().int().min(500).max(60_000).optional(),
    confirmReset: z.boolean().optional(),
  })
  .strict();

export const matchIdParamSchema = z.object({
  id: z.string().trim().min(1).max(128),
});

export type BallsQuery = z.infer<typeof ballsQuerySchema>;
export type SimulateRequest = z.infer<typeof simulateRequestSchema>;
