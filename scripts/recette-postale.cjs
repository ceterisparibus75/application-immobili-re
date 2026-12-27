const e = process.env;
const ref = 'axwbsivmgrrpcquwexzx';
if (e.VERCEL_ENV !== 'preview' ||
    ![e.DATABASE_URL,e.DIRECT_URL].every(url => url && new URL(url).username === 'postgres.'+ref) ||
    e.NEXT_PUBLIC_SUPABASE_URL !== 'https://'+ref+'.supabase.co' ||
    e.AUTH_URL !== 'https://mygestia-recette-postale.vercel.app' ||
    e.SKIP_PRISMA_MIGRATE !== '1' ||
    !/^[rs]k_test_/.test(e.STRIPE_SECRET_KEY) ||
    !/^test_/.test(e.MYSENDINGBOX_API_KEY) ||
    !/^whsec_/.test(e.STRIPE_WEBHOOK_SECRET)) {
  throw Error('Configuration de recette postale absente ou incompatible');
}
