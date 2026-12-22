import jwt, { type SignOptions } from 'jsonwebtoken';
import { z } from 'zod';
import { userRoleSchema, type UserRole } from '@krikbuzz/shared';

export const jwtClaimsSchema = z.object({
  sub: z.string().uuid(),
  email: z.string().email(),
  role: userRoleSchema,
  iat: z.number().int().optional(),
  exp: z.number().int().optional(),
  iss: z.string().optional(),
  aud: z.union([z.string(), z.array(z.string())]).optional(),
});

export type JwtClaims = z.infer<typeof jwtClaimsSchema>;

export interface JwtConfig {
  readonly secret: string;
  readonly expiresIn: string;
  readonly issuer: string;
  readonly audience: string;
}

export function signAuthToken(
  payload: { readonly id: string; readonly email: string; readonly role: UserRole },
  config: JwtConfig,
): string {
  const options: SignOptions = {
    algorithm: 'HS256',
    expiresIn: config.expiresIn as NonNullable<SignOptions['expiresIn']>,
    issuer: config.issuer,
    audience: config.audience,
    subject: payload.id,
  };

  return jwt.sign({ email: payload.email, role: payload.role }, config.secret, options);
}

export function verifyAuthToken(token: string, config: JwtConfig): JwtClaims {
  const decoded = jwt.verify(token, config.secret, {
    algorithms: ['HS256'],
    issuer: config.issuer,
    audience: config.audience,
  });

  return jwtClaimsSchema.parse(decoded);
}
