import express from 'express';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import fs from 'fs';
import dotenv from 'dotenv';

dotenv.config();

const PORT = Number(process.env.PORT) || 3000;
const API_KEY = (process.env.QUANTEX_API_KEY || '').trim();
const BASE_URL = (
  process.env.QUANTEX_BASE_URL || 'https://api.quantexbot.pro/v1'
).replace(/\/+$/, '');
const DATA_FILE = path.join(process.cwd(), 'quotex_otc_data.csv');

// Map frontend pair names to exact Quantex API symbols where Quotex uses inverted quotes
const UPSTREAM_PAIR_ALIASES: Record<string, string> = {
  USDBRL_otc: 'BRLUSD_otc',
};

function getUpstreamSymbol(symbol: string): string {
  return UPSTREAM_PAIR_ALIASES[symbol] || symbol;
}

interface Candle {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

interface PairState {
  symbol: string;
  basePrice: number;
  pipSize: number;
  lastPrice: number;
  regime: 'reversal' | 'trend' | 'trap_upper' | 'trap_lower';
  regimeTicksLeft: number;
  trendDir: number;
  lastDelta: number;
  candles: Candle[];
}

const PAIR_CONFIGS: Record<string, { basePrice: number; pipSize: number }> = {
  EURUSD_otc: { basePrice: 1.08450, pipSize: 0.00012 },
  GBPUSD_otc: { basePrice: 1.29320, pipSize: 0.00015 },
  USDJPY_otc: { basePrice: 152.450, pipSize: 0.015 },
  AUDCAD_otc: { basePrice: 0.91240, pipSize: 0.00011 },
  USDINR_otc: { basePrice: 84.0850, pipSize: 0.0080 },
  USDBRL_otc: { basePrice: 0.17700, pipSize: 0.00010 },
  BRLUSD_otc: { basePrice: 0.17700, pipSize: 0.00010 },
  EURGBP_otc: { basePrice: 0.83860, pipSize: 0.00009 },
  NZDUSD_otc: { basePrice: 0.59820, pipSize: 0.00011 },
};

const pairStates = new Map<string, PairState>();

function saveCandlesToCsv(candles: Candle[]) {
  try {
    const header = 'timestamp,open,high,low,close';
    const rows = candles.map(
      (c) =>
        `${c.timestamp},${c.open.toFixed(5)},${c.high.toFixed(5)},${c.low.toFixed(5)},${c.close.toFixed(5)}`
    );
    fs.writeFileSync(DATA_FILE, [header, ...rows].join('\n'), 'utf-8');
  } catch {
    // Ignore file write errors in read-only environments
  }
}

function normalizeQuantexCandles(payload: any): {
  candles: Candle[];
  payout: number | null;
} {
  const nestedData =
    payload?.data && typeof payload.data === 'object' && !Array.isArray(payload.data)
      ? payload.data
      : null;

  const rawCandles = Array.isArray(nestedData?.candles)
    ? nestedData.candles
    : Array.isArray(payload?.candles)
      ? payload.candles
      : Array.isArray(payload?.data)
        ? payload.data
        : Array.isArray(payload)
          ? payload
          : payload && typeof payload === 'object' && (payload.close || payload.c)
            ? [payload]
            : [];

  const normalized: Candle[] = [];
  let latestPayout: number | null = null;

  for (const c of rawCandles) {
    if (!c || typeof c !== 'object') continue;

    let t = Number(c.epoch ?? c.timestamp ?? c.t);
    if (!Number.isFinite(t)) {
      const parsedMs = Date.parse(String(c.time ?? c.timestamp ?? ''));
      t = Number.isFinite(parsedMs) ? Math.floor(parsedMs / 1000) : NaN;
    }
    if (t > 1e11) t = Math.floor(t / 1000);

    const o = Number(c.open ?? c.o);
    const h = Number(c.high ?? c.h);
    const l = Number(c.low ?? c.l);
    const cl = Number(c.close ?? c.c);
    const payoutNum = Number(c.payout);
    if (Number.isFinite(payoutNum)) latestPayout = payoutNum;

    if (
      Number.isFinite(t) &&
      t > 0 &&
      Number.isFinite(o) &&
      Number.isFinite(h) &&
      Number.isFinite(l) &&
      Number.isFinite(cl)
    ) {
      normalized.push({ timestamp: t, open: o, high: h, low: l, close: cl });
    }
  }

  normalized.sort((a, b) => a.timestamp - b.timestamp);
  return { candles: normalized, payout: latestPayout };
}

async function fetchLiveCandles(
  symbol: string,
  tf: string,
  limit: number
): Promise<
  | { ok: true; candles: Candle[]; payout: number | null; rawPayload: any; upstreamSymbol: string }
  | { ok: false; reason: string; upstreamSymbol: string }
> {
  const upstreamSymbol = getUpstreamSymbol(symbol);
  if (!API_KEY) {
    console.error('[QUANTEX] Missing QUANTEX_API_KEY in Render Environment');
    return { ok: false, reason: 'missing_api_key', upstreamSymbol };
  }

  const upstreamUrl = new URL(`${BASE_URL}/candles`);
  upstreamUrl.searchParams.set('broker', 'quotex');
  upstreamUrl.searchParams.set('pair', upstreamSymbol);
  upstreamUrl.searchParams.set('tf', tf);
  upstreamUrl.searchParams.set('limit', String(limit));
  upstreamUrl.searchParams.set('api_key', API_KEY);

  try {
    const upstreamRes = await fetch(upstreamUrl.toString(), {
      signal: AbortSignal.timeout(10000),
      headers: {
        Accept: 'application/json',
        'User-Agent': 'QuantexAnalyzer/1.0',
      },
    });

    const text = await upstreamRes.text();
    let payload: any;
    try {
      payload = JSON.parse(text);
    } catch {
      console.error(`[QUANTEX] Non-JSON response (${upstreamSymbol}): HTTP ${upstreamRes.status}`);
      return { ok: false, reason: `invalid_json_http_${upstreamRes.status}`, upstreamSymbol };
    }

    if (!upstreamRes.ok || payload?.ok === false) {
      const reason =
        payload?.error?.code ||
        payload?.error?.message ||
        payload?.error ||
        `http_${upstreamRes.status}`;
      console.error(`[QUANTEX] Upstream error (${upstreamSymbol}):`, reason);
      return { ok: false, reason: String(reason), upstreamSymbol };
    }

    const { candles, payout } = normalizeQuantexCandles(payload);
    if (candles.length === 0) {
      return { ok: false, reason: 'empty_candles', upstreamSymbol };
    }

    return { ok: true, candles, payout, rawPayload: payload, upstreamSymbol };
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'network_error';
    console.error(`[QUANTEX] Fetch failed (${upstreamSymbol}):`, reason);
    return { ok: false, reason, upstreamSymbol };
  }
}

function initPairState(symbol: string, periodSeconds = 60): PairState {
  const cfg = PAIR_CONFIGS[symbol] || { basePrice: 1.08450, pipSize: 0.00012 };
  const nowSec = Math.floor(Date.now() / 1000);
  const currentBucket = Math.floor(nowSec / periodSeconds) * periodSeconds;

  const candles: Candle[] = [];
  let price = cfg.basePrice;
  let prevDelta = cfg.pipSize * 0.6;

  for (let i = 50; i >= 1; i--) {
    const ts = currentBucket - i * periodSeconds;
    const open = Number(price.toFixed(5));
    const mode = i % 9;
    let delta: number;
    if (mode <= 3) {
      delta =
        -prevDelta * (0.85 + Math.random() * 0.35) +
        (Math.random() - 0.5) * cfg.pipSize * 0.3;
    } else if (mode <= 6) {
      delta =
        prevDelta * (0.85 + Math.random() * 0.3) +
        (Math.sign(prevDelta) || 1) * cfg.pipSize * 0.25;
    } else {
      delta = (Math.random() - 0.48) * cfg.pipSize * 1.8;
    }

    const maxStep = cfg.pipSize * 3.5;
    delta = Math.max(-maxStep, Math.min(maxStep, delta));
    if (Math.abs(delta) < cfg.pipSize * 0.15) {
      delta = (delta >= 0 ? 1 : -1) * cfg.pipSize * 0.35;
    }

    const close = Number((open + delta).toFixed(5));
    const body = Math.abs(close - open);
    let upperWick = body * (0.25 + Math.random() * 0.6);
    let lowerWick = body * (0.25 + Math.random() * 0.6);
    if (i % 4 === 0) upperWick = body * (2.4 + Math.random() * 1.2);
    else if (i % 5 === 0) lowerWick = body * (2.4 + Math.random() * 1.2);

    const high = Number((Math.max(open, close) + upperWick).toFixed(5));
    const low = Number((Math.min(open, close) - lowerWick).toFixed(5));

    candles.push({ timestamp: ts, open, high, low, close });
    price = close;
    prevDelta = close - open;
  }

  const state: PairState = {
    symbol,
    basePrice: cfg.basePrice,
    pipSize: cfg.pipSize,
    lastPrice: price,
    regime: 'reversal',
    regimeTicksLeft: 18,
    trendDir: 1,
    lastDelta: prevDelta,
    candles,
  };
  pairStates.set(symbol, state);
  return state;
}

function stepSimulatedTick(symbol: string): { price: number; timestamp: number } {
  let state = pairStates.get(symbol);
  if (!state) state = initPairState(symbol);

  state.regimeTicksLeft -= 1;
  if (state.regimeTicksLeft <= 0) {
    const regimes: PairState['regime'][] = ['reversal', 'trend', 'trap_upper', 'trap_lower'];
    state.regime = regimes[Math.floor(Math.random() * regimes.length)];
    state.regimeTicksLeft = 12 + Math.floor(Math.random() * 16);
    state.trendDir = Math.random() > 0.5 ? 1 : -1;
  }

  const secInMinute = (Date.now() / 1000) % 60;
  let tickShock = (Math.random() - 0.5) * state.pipSize * 0.85;

  if (state.regime === 'trend') {
    tickShock += state.trendDir * state.pipSize * 0.22;
  } else if (state.regime === 'reversal') {
    const reversionPull =
      secInMinute > 35
        ? -Math.sign(state.lastDelta || 1) * state.pipSize * 0.28
        : state.trendDir * state.pipSize * 0.2;
    tickShock += reversionPull;
  } else if (state.regime === 'trap_upper') {
    if (secInMinute >= 15 && secInMinute <= 32) tickShock += state.pipSize * 0.45;
    else if (secInMinute > 32) tickShock -= state.pipSize * 0.38;
  } else if (state.regime === 'trap_lower') {
    if (secInMinute >= 15 && secInMinute <= 32) tickShock -= state.pipSize * 0.45;
    else if (secInMinute > 32) tickShock += state.pipSize * 0.38;
  }

  const nextPrice = Math.max(
    state.basePrice * 0.5,
    Number((state.lastPrice + tickShock).toFixed(5))
  );
  state.lastDelta = nextPrice - state.lastPrice;
  state.lastPrice = nextPrice;

  const nowSec = Date.now() / 1000;
  const candleTime = Math.floor(nowSec / 60) * 60;
  const lastCandle = state.candles[state.candles.length - 1];

  if (!lastCandle || lastCandle.timestamp < candleTime) {
    if (state.candles.length > 100) state.candles.shift();
    saveCandlesToCsv(state.candles);
    state.candles.push({
      timestamp: candleTime,
      open: nextPrice,
      high: nextPrice,
      low: nextPrice,
      close: nextPrice,
    });
  } else {
    lastCandle.high = Math.max(lastCandle.high, nextPrice);
    lastCandle.low = Math.min(lastCandle.low, nextPrice);
    lastCandle.close = nextPrice;
  }

  return { price: nextPrice, timestamp: nowSec };
}

async function startServer() {
  const app = express();
  app.use(express.json());

  // Debug endpoint to test live Quantex API directly in browser
  app.get('/api/debug-upstream', async (req, res) => {
    const pair = String(req.query.pair || 'EURUSD_otc');
    const result = await fetchLiveCandles(pair, 'M1', 5);
    if (!result.ok) {
      return res.json({
        ok: false,
        has_api_key: Boolean(API_KEY),
        base_url: BASE_URL,
        pair,
        upstream_pair: result.upstreamSymbol,
        reason: result.reason,
      });
    }
    return res.json({
      ok: true,
      has_api_key: Boolean(API_KEY),
      base_url: BASE_URL,
      pair,
      upstream_pair: result.upstreamSymbol,
      candles_count: result.candles.length,
      payout: result.payout,
      latest_candle: result.candles[result.candles.length - 1],
    });
  });

  // 1. Historical & Live Candle Endpoint (/api/candles)
  app.get('/api/candles', async (req, res) => {
    const symbol = String(req.query.pair || 'EURUSD_otc');
    const tf = String(req.query.tf || 'M1');
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
    const periodSec = tf === 'M5' ? 300 : tf === 'S30' ? 30 : tf === 'S15' ? 15 : 60;

    const live = await fetchLiveCandles(symbol, tf, limit);
    if (live.ok) {
      saveCandlesToCsv(live.candles);
      return res.json({
        source: 'quantex_live',
        broker: 'quotex',
        pair: symbol,
        upstream_pair: live.upstreamSymbol,
        tf,
        limit,
        payout: live.payout,
        candles: live.candles,
        rawPayload: live.rawPayload,
      });
    }

    // Fallback to synchronized OTC generator only when external API fails
    let state = pairStates.get(symbol);
    if (!state) state = initPairState(symbol, periodSec);

    const tick = stepSimulatedTick(symbol);
    const bucketTime = Math.floor(tick.timestamp / periodSec) * periodSec;
    const lastCandle = state.candles[state.candles.length - 1];

    if (!lastCandle || lastCandle.timestamp < bucketTime) {
      const openPrice = lastCandle ? lastCandle.close : tick.price;
      state.candles.push({
        timestamp: bucketTime,
        open: openPrice,
        high: Math.max(openPrice, tick.price),
        low: Math.min(openPrice, tick.price),
        close: tick.price,
      });
      if (state.candles.length > 100) state.candles.shift();
    } else {
      lastCandle.high = Math.max(lastCandle.high, tick.price);
      lastCandle.low = Math.min(lastCandle.low, tick.price);
      lastCandle.close = tick.price;
    }

    const slice = state.candles.slice(-limit);
    return res.json({
      source: 'quantex_otc_engine',
      upstream_note: live.reason,
      broker: 'quotex',
      pair: symbol,
      tf,
      limit,
      candles: slice,
      rawPayload: { status: 'ok', broker: 'quotex', pair: symbol, tf, candles: slice },
    });
  });

  // 2. Real-Time SSE Tick Stream Proxy (/api/stream/ticks)
  app.get('/api/stream/ticks', async (req, res) => {
    const symbol = String(req.query.pairs || req.query.pair || 'EURUSD_otc');
    const upstreamSymbol = getUpstreamSymbol(symbol);
    const mode = String(req.query.mode || 'auto');

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    let closed = false;
    req.on('close', () => {
      closed = true;
    });

    if (mode !== 'simulated' && API_KEY) {
      // First try Quantex native SSE stream
      try {
        const upstreamStreamUrl = new URL(`${BASE_URL}/stream/ticks`);
        upstreamStreamUrl.searchParams.set('broker', 'quotex');
        upstreamStreamUrl.searchParams.set('pairs', upstreamSymbol);
        upstreamStreamUrl.searchParams.set('api_key', API_KEY);

        const controller = new AbortController();
        const connectTimeout = setTimeout(() => controller.abort(), 5000);
        req.on('close', () => controller.abort());

        const upstreamResponse = await fetch(upstreamStreamUrl.toString(), {
          signal: controller.signal,
          headers: { Accept: 'text/event-stream' },
        });
        clearTimeout(connectTimeout);

        if (upstreamResponse.ok && upstreamResponse.body) {
          res.write(
            `data: ${JSON.stringify({ type: 'status', source: 'quantex_live', symbol })}\n\n`
          );
          const reader = upstreamResponse.body.getReader();
          const decoder = new TextDecoder();

          while (!closed) {
            const { done, value } = await reader.read();
            if (done) break;
            const chunk = decoder.decode(value, { stream: true });
            const lines = chunk.split('\n');
            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed || trimmed.startsWith(':')) continue;
              const rawJson = trimmed.startsWith('data:')
                ? trimmed.replace(/^data:\s*/, '')
                : trimmed;
              try {
                const parsed = JSON.parse(rawJson);
                const inner = parsed?.data && typeof parsed.data === 'object' ? parsed.data : parsed;
                const price = Number(inner.price ?? inner.p ?? inner.close ?? inner.c ?? 0);
                let timestamp = Number(
                  inner.epoch ?? inner.timestamp ?? inner.t ?? Date.now() / 1000
                );
                if (!Number.isFinite(timestamp)) timestamp = Date.now() / 1000;
                if (timestamp > 1e11) timestamp = timestamp / 1000;

                if (price > 0) {
                  res.write(
                    `data: ${JSON.stringify({ price, timestamp, symbol, source: 'quantex_live' })}\n\n`
                  );
                }
              } catch {
                // Ignore non-JSON heartbeat lines
              }
            }
          }
          return;
        }
      } catch {
        // Upstream SSE unavailable; fall back to live /candles polling below
      }

      if (closed) return;

      // Second: Live /candles polling every 1.5s so SSE mode still stays 100% live
      const firstLive = await fetchLiveCandles(symbol, 'M1', 2);
      if (firstLive.ok && !closed) {
        res.write(
          `data: ${JSON.stringify({ type: 'status', source: 'quantex_live', symbol })}\n\n`
        );
        const latest = firstLive.candles[firstLive.candles.length - 1];
        res.write(
          `data: ${JSON.stringify({
            price: latest.close,
            timestamp: Date.now() / 1000,
            symbol,
            source: 'quantex_live',
          })}\n\n`
        );

        let inFlight = false;
        const pollInterval = setInterval(async () => {
          if (closed) {
            clearInterval(pollInterval);
            return;
          }
          if (inFlight) return;
          inFlight = true;
          try {
            const live = await fetchLiveCandles(symbol, 'M1', 2);
            if (live.ok && !closed) {
              const bar = live.candles[live.candles.length - 1];
              res.write(
                `data: ${JSON.stringify({
                  price: bar.close,
                  timestamp: Date.now() / 1000,
                  symbol,
                  source: 'quantex_live',
                })}\n\n`
              );
            }
          } finally {
            inFlight = false;
          }
        }, 1500);

        req.on('close', () => {
          clearInterval(pollInterval);
        });
        return;
      }
    }

    if (closed) return;

    // Final fallback: Simulated OTC stream only if API is completely unavailable
    res.write(
      `data: ${JSON.stringify({ type: 'status', source: 'quantex_otc_engine', symbol })}\n\n`
    );

    const initialTick = stepSimulatedTick(symbol);
    res.write(
      `data: ${JSON.stringify({ ...initialTick, symbol, source: 'quantex_otc_engine' })}\n\n`
    );

    const interval = setInterval(() => {
      if (closed) {
        clearInterval(interval);
        return;
      }
      const tick = stepSimulatedTick(symbol);
      res.write(
        `data: ${JSON.stringify({ ...tick, symbol, source: 'quantex_otc_engine' })}\n\n`
      );
    }, 650);

    req.on('close', () => {
      clearInterval(interval);
    });
  });

  // 3. Serve live persisted quotex_otc_data.csv
  app.get('/api/quotex_otc_data.csv', (_req, res) => {
    if (fs.existsSync(DATA_FILE)) {
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', 'attachment; filename="quotex_otc_data.csv"');
      return res.sendFile(DATA_FILE);
    }
    return res.status(404).send('No CSV data recorded yet.');
  });

  const distPath = path.join(process.cwd(), 'dist');
  const hasBuiltDist = fs.existsSync(path.join(distPath, 'index.html'));

  if (process.env.NODE_ENV === 'production' || hasBuiltDist) {
    app.use(express.static(distPath));
    app.use((_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Quantex OTC Live Analyzer Server listening on http://0.0.0.0:${PORT}`);
    console.log(`Quantex API configured: ${API_KEY ? 'YES' : 'NO'} | Base URL: ${BASE_URL}`);
  });
}

startServer();
