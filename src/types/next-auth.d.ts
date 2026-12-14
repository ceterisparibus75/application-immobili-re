import "next-auth";

declare module "next-auth" {
  interface Session {
    user: {
      id: string;
      name?: string | null;
      email?: string | null;
      image?: string | null;
    };
    requires2FA?: boolean;
    twoFactorVerified?: boolean;
    /** Présent seulement pendant la saisie du second facteur. */
    twoFactorNonce?: string;
    /** Uniquement dans unstable_update() côté serveur, jamais renvoyé au client. */
    twoFactorProof?: string;
  }

  interface User {
    id: string;
    email: string;
    name?: string | null;
    image?: string | null;
    requires2FA?: boolean;
  }
}

declare module "next-auth/jwt" {
  interface JWT {
    id?: string;
    requires2FA?: boolean;
    twoFactorVerified?: boolean;
    twoFactorNonce?: string;
  }
}
