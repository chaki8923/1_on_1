import { randomUUID } from 'node:crypto';

export const deepgramModel = 'nova-3';
const nanosPerDollar = 1_000_000_000;
const checkedOn = '2026-12-20';
const deepgramTariff = { per_minute: 4_300_000, checked_on: checkedOn };
// USD nanodollars per token at the standard API rates.
const openAiTariffs = {
  'gpt-6-luna': { input: 100, output: 500, cached: 10, write30m: 125, write12h: 250,
    longContext: { after: 272_000, input: 200, output: 750, cached: 20, write30m: 250, write12h: 500 } },
  'gpt-5.4-mini': { input: 750, output: 4_500, cached: 75 },
};

function tariffFor(provider, model) {
  if (provider === 'deepgram' && model === deepgramModel) return deepgramTariff;
  if (provider !== 'openai') return null;
  const name = model.replace(/-\d{4}-\d{2}-\d{2}$/, '');
  return Object.hasOwn(openAiTariffs, name) ? { ...openAiTariffs[name], checked_on: checkedOn } : null;
}

const tokenCount = n => Number.isSafeInteger(n) && n >= 0 ? n : null;

export function estimateUsage(provider, tariff, raw) {
  if (provider === 'deepgram') {
    const seconds = Number.isFinite(raw?.seconds) && raw.seconds > 0 ? raw.seconds : null;
    const channels = tokenCount(raw?.channels);
    return {
      usage: seconds === null ? null : { seconds, channels: channels || 1 },
      usdNanos: tariff && seconds !== null ? Math.round(seconds * (channels || 1) * tariff.per_minute / 60) : null,
    };
  }
  const input = tokenCount(raw?.input_tokens);
  const output = tokenCount(raw?.output_tokens);
  if (input === null || output === null) return { usage: null, usdNanos: null };

  const details = raw.input_tokens_details;
  const cached = tokenCount(details?.cached_tokens) ?? 0;
  const writes = tokenCount(details?.cache_write_tokens) ?? 0;
  const writes12h = tokenCount(details?.cache_write_tokens_details?.ttl_12h_tokens) ?? 0;
  const usage = { input, output, cached, writes, writes12h };
  const rate = tariff?.longContext && input > tariff.longContext.after ? tariff.longContext : tariff;
  if (!rate || cached + writes > input || writes12h > writes || (writes && !rate.write30m)) {
    return { usage, usdNanos: null };
  }
  const nanos = (input - cached - writes) * rate.input + cached * rate.cached
    + output * rate.output + (writes - writes12h) * (rate.write30m ?? 0) + writes12h * (rate.write12h ?? 0);
  return { usage, usdNanos: Number.isSafeInteger(nanos) ? nanos : null };
}

function toJpy(usdNanos, rate) {
  return usdNanos / nanosPerDollar * rate;
}

export function summarizeCosts(entries) {
  const parts = {
    deepgram: { attempts: 0, unpriced: 0, usdNanos: null, jpy: null, audioSeconds: null },
    openai: { attempts: 0, unpriced: 0, usdNanos: null, jpy: null },
  };
  const references = new Map();
  for (const entry of entries) {
    const part = parts[entry.provider];
    part.attempts += 1;
    if (entry.provider === 'deepgram' && entry.usage?.seconds) {
      part.audioSeconds = (part.audioSeconds ?? 0) + entry.usage.seconds;
    }
    if (entry.usd_nanos === null) {
      part.unpriced += 1;
      continue;
    }
    const amount = Number(entry.usd_nanos);
    const rate = Number(entry.jpy_per_usd);
    part.usdNanos = (part.usdNanos ?? 0) + amount;
    part.jpy = (part.jpy ?? 0) + toJpy(amount, rate);
    references.set(entry.exchange_rate_on + '/' + rate, { rate, date: entry.exchange_rate_on });
  }
  const priced = Object.values(parts).filter(part => part.usdNanos !== null);
  return {
    attempts: entries.length, unpriced: parts.deepgram.unpriced + parts.openai.unpriced, parts,
    usdNanos: priced.length ? priced.reduce((sum, part) => sum + part.usdNanos, 0) : null,
    jpy: priced.length ? priced.reduce((sum, part) => sum + part.jpy, 0) : null,
    exchangeRates: [...references.values()],
  };
}

export function processingCosts(config, db, limits) {
  const currency = config.processingExchangeRate ?? { rate: 161, date: '2026-12-18' };
  const model = config.openAiModel ?? 'gpt-6-luna';
  const openAiTariff = tariffFor('openai', model);
  const thirtyMinuteQuote = config.deepgramKey && config.openAiKey && openAiTariff ? (() => {
    const deepgram = estimateUsage('deepgram', deepgramTariff, { seconds: 1800, channels: 1 }).usdNanos;
    const openai = estimateUsage('openai', openAiTariff, { input_tokens: 14_000, output_tokens: 2500 }).usdNanos;
    return { jpy: toJpy(deepgram + openai, currency.rate), usdNanos: deepgram + openai, ...currency };
  })() : null;

  function forSession(session) {
    return (provider, requestedModel, perform) => limits.provider(provider, session.owner_id, async () => {
      const id = randomUUID();
      const tariff = tariffFor(provider, requestedModel);
      await db.data('processing_usage', {}, { service: true, method: 'POST', body: {
        id, owner_id: session.owner_id, session_id: session.id, provider, model: requestedModel, tariff,
        jpy_per_usd: currency.rate, exchange_rate_on: currency.date,
      } });
      // The attempt remains visible as unpriced if no usage arrived or the result could not be saved.
      return perform(async ({ requestId, raw }) => {
        const { usage, usdNanos } = estimateUsage(provider, tariff, raw);
        try {
          await db.data('processing_usage', { id: 'eq.' + id, owner_id: 'eq.' + session.owner_id, session_id: 'eq.' + session.id },
            { service: true, method: 'PATCH', body: { provider_request_id: requestId || null, usage, usd_nanos: usdNanos } });
        } catch {
          console.warn('Processing usage could not be saved.');
        }
      });
    });
  }

  return { forSession, thirtyMinuteQuote };
}
