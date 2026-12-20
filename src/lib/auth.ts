import NextAuth from "next-auth";
import Credentials from "next-auth/providers/credentials";
import { authorizeCredentials } from "./auth-credentials";
import { jwtCallback, sessionCallback } from "./auth-jwt";

export const { handlers, auth, signIn, signOut, unstable_update: update } = NextAuth({
  trustHost: true,
  session: {
    strategy: "jwt",
    maxAge: 24 * 60 * 60, // 24 heures
  },
  pages: {
    signIn: "/login",
    error: "/login",
  },
  providers: [
    Credentials({
      name: "credentials",
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Mot de passe", type: "password" },
      },
      authorize: authorizeCredentials,
    }),
  ],
  callbacks: {
    // Le client ne peut jamais modifier requires2FA / twoFactorVerified (voir auth-jwt.ts).
    jwt: (params) => jwtCallback(params),
    session: async (params) => {
      const session = sessionCallback(params);
      if (params.token.id && !params.token.requires2FA && !params.token.twoFactorVerified) {
        const { requiresTwoFactor } = await import("./plan-limits");
        if (await requiresTwoFactor(params.token.id)) {
          return Object.assign(session, { requires2FA: true, enrollmentRequired: true });
        }
      }
      return session;
    },
  },
});
