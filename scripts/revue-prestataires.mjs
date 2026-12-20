// État de la configuration du processus uniquement. Aucune valeur journalisée.
const providers = {
  Supabase: ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"],
  Vercel: ["VERCEL"],
  Stripe: ["STRIPE_SECRET_KEY"],
  Resend: ["RESEND_API_KEY"],
  Sentry: ["SENTRY_DSN", "NEXT_PUBLIC_SENTRY_DSN"],
  Upstash: ["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN"],
  Anthropic: ["ANTHROPIC_API_KEY"],
  GoCardless: ["GOCARDLESS_SECRET_KEY", "GOCARDLESS_PAYMENTS_WEBHOOK_SECRET"],
  Powens: ["POWENS_CLIENT_SECRET"],
  Qonto: ["QONTO_CLIENT_ID", "QONTO_CLIENT_SECRET"],
  DocuSign: ["DOCUSIGN_PRIVATE_KEY", "DOCUSIGN_API_KEY"],
  OpenAI: ["OPENAI_API_KEY"],
  Google: ["GOOGLE_AI_API_KEY"],
  Mistral: ["MISTRAL_API_KEY"],
  Braintrust: ["BRAINTRUST_API_KEY"],
  Zendesk: ["NEXT_PUBLIC_ZENDESK_KEY"],
  INSEE: ["INSEE_API_KEY"],
  PISTE: ["PISTE_CLIENT_SECRET"],
  "PA B2B": ["PA_API_KEY", "PA_AUTH_CLIENT_SECRET"],
};
for (const [provider, keys] of Object.entries(providers)) {
  const present = keys.some((key) => process.env[key]?.trim());
  console.log(provider, present ? "indice présent" : "à vérifier");
}
