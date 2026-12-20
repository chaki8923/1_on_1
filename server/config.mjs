export function readConfig(env, vercel = false) {
  const production = vercel || env.NODE_ENV !== 'development';
  const port = Number(env.PORT ?? 3030);
  const origin = new URL(env.APP_ORIGIN || (vercel && env.VERCEL_PROJECT_PRODUCTION_URL
    ? 'https://' + env.VERCEL_PROJECT_PRODUCTION_URL : 'http://localhost:' + port));
  const supabaseUrl = new URL(env.SUPABASE_URL ?? 'https://missing.invalid');
  const deepgramHost = new URL(env.DEEPGRAM_HOST ?? 'https://api.deepgram.com');
  const isLocal = url => ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);

  if (!env.SUPABASE_URL || !env.SUPABASE_PUBLISHABLE_KEY || !env.SUPABASE_SECRET_KEY
    || !/^[a-f0-9]{64}$/.test(env.SUPABASE_GATEWAY_TOKEN ?? '')) {
    throw new Error('Set the Supabase URL, both keys and the 64-character gateway token in .env.');
  }
  if ((production && (origin.protocol !== 'https:' || supabaseUrl.protocol !== 'https:'))
    || (!production && !isLocal(origin))) {
    throw new Error('Use HTTPS origins in production and a localhost app origin in development.');
  }
  if (deepgramHost.protocol !== 'https:') throw new Error('DEEPGRAM_HOST must use HTTPS.');
  if (env.SUPABASE_PUBLISHABLE_KEY === env.SUPABASE_SECRET_KEY || env.SUPABASE_PUBLISHABLE_KEY.startsWith('sb_secret_')) {
    throw new Error('The publishable and secret keys must have their intended roles.');
  }

  let processingExchangeRate;
  if (env.PROCESSING_JPY_PER_USD || env.PROCESSING_EXCHANGE_RATE_ON) {
    const rate = Number(env.PROCESSING_JPY_PER_USD);
    const date = env.PROCESSING_EXCHANGE_RATE_ON;
    if (!Number.isFinite(rate) || rate <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(date ?? '')
      || new Date(date).toJSON()?.slice(0, 10) !== date) {
      throw new Error('Set PROCESSING_JPY_PER_USD and PROCESSING_EXCHANGE_RATE_ON (YYYY-MM-DD) together.');
    }
    processingExchangeRate = { rate, date };
  }

  return {
    vercel,
    port,
    production,
    origin: origin.origin,
    supabaseUrl: supabaseUrl.origin,
    publicKey: env.SUPABASE_PUBLISHABLE_KEY,
    secretKey: env.SUPABASE_SECRET_KEY,
    gatewayToken: env.SUPABASE_GATEWAY_TOKEN,
    deepgramKey: env.DEEPGRAM_API_KEY,
    deepgramHost: deepgramHost.origin,
    openAiKey: env.OPENAI_API_KEY,
    openAiModel: env.OPENAI_MODEL || 'gpt-6-luna',
    processingExchangeRate,
  };
}
