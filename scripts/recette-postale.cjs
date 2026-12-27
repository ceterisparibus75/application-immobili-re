const e = process.env;
const ref = 'axwbsivmgrrpcquwexzx';
if (e.VERCEL_GIT_COMMIT_REF !== 'codex/recette-postale' ||
    ![e.POSTAL_TEST_VAT_FR,e.POSTAL_TEST_VAT_RE].every(t => /^txr_[a-zA-Z0-9]+$/.test(t)) ||
    e.POSTAL_TEST_VAT_FR === e.POSTAL_TEST_VAT_RE ||
    e.VERCEL_ENV !== 'preview' ||
    ![e.DATABASE_URL,e.DIRECT_URL].every(url => url && ((new URL(url).hostname === 'aws-1-eu-west-1.pooler.supabase.com' && new URL(url).username === 'postgres.'+ref) || new URL(url).hostname === 'db.'+ref+'.supabase.co')) ||
    e.NEXT_PUBLIC_SUPABASE_URL !== 'https://'+ref+'.supabase.co' ||
    e.AUTH_URL !== 'https://mygestia-recette-postale.vercel.app' ||
    e.SKIP_PRISMA_MIGRATE !== '1' ||
    !/^[rs]k_test_/.test(e.STRIPE_SECRET_KEY) ||
    !/^test_/.test(e.MYSENDINGBOX_API_KEY) ||
    !/^whsec_/.test(e.STRIPE_WEBHOOK_SECRET)) {
  throw Error('Configuration de recette postale absente ou incompatible');
}
