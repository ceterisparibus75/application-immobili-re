import type { NextConfig } from "next";
import path from "path";
import { withSentryConfig } from "@sentry/nextjs/config";
import { LEGACY_REVISIONS_REDIRECTS } from "./src/lib/revisions-tabs";

const enableSentryBuildUploads =
  process.env.VERCEL === "1" || process.env.SENTRY_UPLOAD_SOURCE_MAPS === "true";

// Hôte applicatif (aligné sur APP_HOST de src/lib/seo.ts) ; la valeur est une expression
// régulière ancrée par Next.js, d'où les points échappés.
const APP_HOST_PATTERN = "app\\.mygestia\\.immo";

// Worker d'analyse des PDF et ses dépendances (pdf-parse → pdfjs-dist, canevas natif).
const PDF_TEXT_WORKER_FILES = [
  "./src/lib/pdf-text-worker.mjs",
  "./node_modules/pdf-parse/package.json",
  "./node_modules/pdf-parse/dist/pdf-parse/esm/**/*.js",
  "./node_modules/pdfjs-dist/package.json",
  "./node_modules/pdfjs-dist/legacy/build/pdf.mjs",
  "./node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs",
  "./node_modules/@napi-rs/canvas*/**/*",
];

const NOINDEX_PATHS = [
  "/login",
  "/login/:path*",
  "/signup",
  "/signup/:path*",
  "/forgot-password",
  "/reset-password",
  "/portal",
  "/portal/:path*",
  "/dataroom/share/:path*",
];

const storageOrigin = process.env.NEXT_PUBLIC_SUPABASE_URL;
const storageHost = storageOrigin && URL.canParse(storageOrigin) ? new URL(storageOrigin).hostname : null;

const nextConfig: NextConfig = {
  env: { NEXT_PUBLIC_TRANSFER_MENU: process.env.TRANSFERS_ENABLED === "true" ? "on" : "off" },
  typescript: {
    // TypeScript is checked in CI separately
    ignoreBuildErrors: false,
  },
  experimental: {
    serverActions: {
      bodySizeLimit: "20mb",
    },
  },
  turbopack: {
    root: path.resolve(__dirname),
  },
  // unzipper (dépendance d'exceljs, forcé en 0.12.5 pour la faille Zip Slip) contient un
  // require facultatif de « @aws-sdk/client-s3 » que Turbopack ne sait pas résoudre :
  // chargé par Node à l'exécution plutôt qu'empaqueté.
  serverExternalPackages: ["unzipper","playwright-core","@sparticuz/chromium"],
  // Analyse des PDF dans un worker_threads (src/lib/pdf-text-worker.mjs, lancé par
  // readPdfText de src/lib/document-fulltext.ts) : le fichier est chargé par Node à
  // l'exécution, pas par le bundler, donc ni lui ni ses dépendances ne sont tracés
  // d'office. Ajoutés au paquet des routes qui extraient le texte des PDF.
  outputFileTracingIncludes: {
    "/api/dataroom/*/workspace": PDF_TEXT_WORKER_FILES,
    "/api/dataroom/*": [...PDF_TEXT_WORKER_FILES,"./src/lib/dataroom-page-worker.mjs","./node_modules/pdfjs-dist/standard_fonts/*","./node_modules/sharp/**/*","./node_modules/@img/sharp*/**/*"],
    "/dataroom/*": [...PDF_TEXT_WORKER_FILES,"./src/lib/dataroom-page-worker.mjs","./node_modules/pdfjs-dist/standard_fonts/*","./node_modules/sharp/**/*","./node_modules/@img/sharp*/**/*"],
    "/patrimoine/immeubles/*/valorisation/*": PDF_TEXT_WORKER_FILES,
    "/charges/syndics":[...PDF_TEXT_WORKER_FILES,"./node_modules/@sparticuz/chromium/bin/**"],
    "/api/cron/syndic-collect":[...PDF_TEXT_WORKER_FILES,"./node_modules/@sparticuz/chromium/bin/**"],
    ...Object.fromEntries(
    ["/api/documents/register", "/api/documents/upload-version", "/api/cron/extract-document-text"].map((route) => [
      route,
      PDF_TEXT_WORKER_FILES,
    ]),
  )},
  images: {
    formats: ["image/avif", "image/webp"],
    remotePatterns: storageHost ? [
      {
        protocol: "https",
        hostname: storageHost, port: "",
        pathname: "/storage/v1/object/**",
      },
    ] : [],
  },
  async redirects() {
    return [
      {
        // app.mygestia.immo est l'hôte de l'application : sa racine mène à la connexion
        // (le site vitrine canonique est www.mygestia.immo). Les autres chemins
        // (/login, /portal, /api, /dataroom/share…) restent servis tels quels.
        source: "/",
        has: [{ type: "host", value: APP_HOST_PATTERN }],
        destination: "/login",
        permanent: false,
      },
      // Écran unique « Révisions » (15/12/2026) : l'ancienne page /indices y mène.
      ...LEGACY_REVISIONS_REDIRECTS,
    ];
  },
  async headers() {
    return [
      { source: "/:path*", headers: [
        { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
        { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
      ] },
      {
        // Hôte applicatif : jamais indexé (doublon du site vitrine servi sur www).
        source: "/:path*",
        has: [{ type: "host", value: APP_HOST_PATTERN }],
        headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],
      },
      ...NOINDEX_PATHS.map((source) => ({
        // Pages techniques : connexion, inscription, portail locataire, liens partagés.
        source,
        headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],
      })),
      {
        // Le bloc global ajoute SAMEORIGIN à ces réponses binaires.
        // Les aperçus internes restent autorisés.
        source: "/api/storage/view",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
        ],
      },
      {
        source: "/api/invoices/:id/pdf",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
        ],
      },
      {
        source: "/api/invoices/preview-pdf",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
        ],
      },
      {
        // Toutes les routes, fichiers compris, reçoivent SAMEORIGIN
        // (permet l'encadrement par le même domaine, bloque les sites tiers)
        source: "/(.*)",
        headers: [
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
    ];
  },
};

export default withSentryConfig(nextConfig, {
  // For all available options, see:
  // https://www.npmjs.com/package/@sentry/webpack-plugin#options

  org: process.env.SENTRY_ORG || "mtg-holding",
  project: process.env.SENTRY_PROJECT || "javascript-nextjs",

  // Only print logs for uploading source maps in CI
  silent: !process.env.CI,

  telemetry: enableSentryBuildUploads,

  sourcemaps: {
    disable: !enableSentryBuildUploads,
  },

  release: {
    create: enableSentryBuildUploads,
    finalize: enableSentryBuildUploads,
  },

  // For all available options, see:
  // https://docs.sentry.io/platforms/javascript/guides/nextjs/manual-setup/

  // Upload a larger set of source maps for prettier stack traces (increases build time)
  widenClientFileUpload: true,

  // Route browser requests to Sentry through a Next.js rewrite to circumvent ad-blockers.
  // This can increase your server load as well as your hosting bill.
  // Note: Check that the configured route will not match with your Next.js middleware, otherwise reporting of client-
  // side errors will fail.
  tunnelRoute: "/monitoring",

  webpack: {
    // Enables automatic instrumentation of Vercel Cron Monitors. (Does not yet work with App Router route handlers.)
    // See the following for more information:
    // https://docs.sentry.io/product/crons/
    // https://vercel.com/docs/cron-jobs
    automaticVercelMonitors: true,

    // Tree-shaking options for reducing bundle size
    treeshake: {
      // Automatically tree-shake Sentry logger statements to reduce bundle size
      removeDebugLogging: true,
    },
  },
});
