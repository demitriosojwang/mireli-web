import type { DefaultSession } from 'next-auth';

declare module 'next-auth' {
  interface Session {
    user: {
      /** Real User row id when available; falls back to the identifier in dev. */
      id: string;
      /** Normalized login identifier (254… phone or email) — always present. */
      identifier: string;
      roles: string[];
      permissions: string[];
      driverProfileId: string | null;
    } & DefaultSession['user'];
  }
}

declare module 'next-auth/jwt' {
  interface JWT {
    userId?: string;
    identifier?: string;
    roles?: string[];
    permissions?: string[];
    driverProfileId?: string | null;
  }
}
