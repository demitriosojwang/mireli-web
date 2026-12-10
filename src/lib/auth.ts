import type { NextAuthOptions } from 'next-auth';
import CredentialsProvider from 'next-auth/providers/credentials';
import { verifyOtp } from '@/lib/feeder/otp';
import { db } from '@/lib/db';

// Role→permission map — the SINGLE source of truth on the server.
// (Client rbac.ts mirrors this for UI only; the server never trusts it.)
export const SERVER_ROLE_PERMISSIONS: Record<string, string[]> = {
  passenger: ['booking:create', 'booking:read:own', 'booking:cancel:own'],
  driver: ['trip:read:assigned', 'trip:update:status', 'location:broadcast', 'location:read:assigned'],
  sacco_manager: ['admin:read:fleet', 'admin:manage:drivers'],
  admin: [
    'admin:read:all',
    'admin:manage:drivers',
    'admin:manage:pricing',
    'admin:refund:payments',
    'admin:autoassign',
    'admin:view:audit',
  ],
};

export function permissionsForRoles(roles: string[]): string[] {
  const set = new Set<string>();
  for (const role of roles) {
    for (const p of SERVER_ROLE_PERMISSIONS[role] ?? []) set.add(p);
  }
  return Array.from(set);
}

// Server-owned admin roster. In production: DB-backed with TOTP 2FA.
const ADMIN_IDENTIFIERS = new Set(
  (process.env.MSAFIRI_ADMIN_IDENTIFIERS ?? 'admin@msafiri.co.ke')
    .split(',')
    .map(s => s.trim().toLowerCase())
    .filter(Boolean),
);

function rolesForIdentifier(identifier: string): string[] {
  const normalized = identifier.trim().toLowerCase();
  if (ADMIN_IDENTIFIERS.has(normalized)) return ['admin'];
  // Every verified phone/email is a passenger by default. Drivers get their
  // role from the DriverProfile table when one is linked to this identity.
  return ['passenger'];
}

async function driverProfileIdFor(identifier: string): Promise<string | undefined> {
  try {
    const profile = await db.driverProfile.findFirst({
      where: { user: { OR: [{ phone: identifier }, { email: identifier }] } },
      select: { id: true },
    });
    return profile?.id ?? undefined;
  } catch {
    return undefined; // dev DB may be empty
  }
}

export const authOptions: NextAuthOptions = {
  session: { strategy: 'jwt', maxAge: 12 * 60 * 60 },
  secret: process.env.NEXTAUTH_SECRET,
  providers: [
    CredentialsProvider({
      id: 'otp',
      name: 'Phone OTP',
      credentials: {
        identifier: { label: 'Phone or email', type: 'text' },
        code: { label: 'OTP code', type: 'text' },
      },
      async authorize(credentials) {
        const identifier = credentials?.identifier;
        const code = credentials?.code;
        if (!identifier || !code) return null;

        const result = verifyOtp(identifier, code);
        if (!result.ok) return null;

        const roles = rolesForIdentifier(result.identifier);
        const driverProfileId = await driverProfileIdFor(result.identifier);
        if (driverProfileId && !roles.includes('driver')) roles.push('driver');

        // Materialize the user row (best effort — login must survive a dev DB
        // being down). Ownership checks fall back to the identifier/phone.
        let userId = result.identifier;
        try {
          const isEmail = result.identifier.includes('@');
          const user = isEmail
            ? await db.user.upsert({
                where: { email: result.identifier },
                create: { email: result.identifier, name: result.identifier.split('@')[0] },
                update: {},
                select: { id: true },
              })
            : await db.user.upsert({
                where: { phone: result.identifier },
                create: { phone: result.identifier, name: 'Msafiri Passenger' },
                update: {},
                select: { id: true },
              });
          userId = user.id;
        } catch {
          /* dev DB unavailable — identifier remains the claim id */
        }

        // The JWT carries the claims; guards below trust ONLY these.
        return {
          id: userId,
          identifier: result.identifier,
          roles,
          driverProfileId: driverProfileId ?? null,
        } as unknown as import('next-auth').User;
      },
    }),
  ],
  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        const u = user as unknown as {
          id: string;
          identifier: string;
          roles: string[];
          driverProfileId: string | null;
        };
        token.userId = u.id;
        token.identifier = u.identifier;
        token.roles = u.roles;
        token.driverProfileId = u.driverProfileId;
        token.permissions = permissionsForRoles(u.roles);
      }
      return token;
    },
    async session({ session, token }) {
      session.user.id = (token.userId as string) ?? (token.identifier as string) ?? '';
      session.user.identifier = (token.identifier as string) ?? '';
      session.user.roles = (token.roles as string[]) ?? ['passenger'];
      session.user.driverProfileId = (token.driverProfileId as string | null) ?? null;
      session.user.permissions = (token.permissions as string[]) ?? permissionsForRoles(session.user.roles);
      return session;
    },
  },
};
