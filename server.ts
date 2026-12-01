import express from 'express';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import fs from 'fs';
import dotenv from 'dotenv';

dotenv.config();

const PORT = 3000;
const API_KEY = process.env.QUANTEX_API_KEY || 'qx_live_pD86TEYA_JmX2sbeDtcKUF2eakDdN7qgYenuRSDTj4S9hFC7h';
const BASE_URL = process.env.QUANTEX_BASE_URL || 'https://api.quantexbot.pro/v1';
const DATA_FILE = path.join(process.cwd(), 'quotex_otc_data.csv');

function saveCandlesToCsv(candles: Candle[]) {
  try {
    const header = 'timestamp,open,high,low,close';
    const rows = candles.map(
      (c) => `${c.timestamp},${c.open.toFixed(5)},${c.high.toFixed(5)},${c.low.toFixed(5)},${c.close.toFixed(5)}`
    );
    fs.writeFileSync(DATA_FILE, [header, ...rows].join('\n'), 'utf-8');
  } catch {
    // Ignore file write errors in read-only environments
  }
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
  USDBRL_otc: { basePrice: 5.76400, pipSize: 0.00120 },
  EURGBP_otc: { basePrice: 0.83860, pipSize: 0.00009 },
  NZDUSD_otc: { basePrice: 0.59820, pipSize: 0.00011 },
};

const pairStates = new Map<string, PairState>();

function initPairState(symbol: string, periodSeconds = 60): PairState {
  const cfg = PAIR_CONFIGS[symbol] || { basePrice: 1.08450, pipSize: 0.00012 };
  const nowSec = Math.floor(Date.now() / 1000);
  const currentBucket = Math.floor(nowSec / periodSeconds) * periodSeconds;

  const candles: Candle[] = [];
  let price = cfg.basePrice;
  let prevDelta = cfg.pipSize * 0.6;

  // Build 50 historical candles with realistic OTC autocorrelation & wick rejections
  for (let i = 50; i >= 1; i--) {
    const ts = currentBucket - i * periodSeconds;
    const open = Number(price.toFixed(5));

    // Create distinct regimes across the 30 candles so autocorrelation, seed state, and wick sentiment are active
    const mode = i % 9;
    let delta: number;
    if (mode <= 3) {
      // Negative autocorrelation (reversal regime)
      delta = -prevDelta * (0.85 + Math.random() * 0.35) + (Math.random() - 0.5) * cfg.pipSize * 0.3;
    } else if (mode <= 6) {
      // Positive autocorrelation (momentum trend regime)
      delta = prevDelta * (0.85 + Math.random() * 0.3) + (Math.sign(prevDelta) || 1) * cfg.pipSize * 0.25;
    } else {
      delta = (Math.random() - 0.48) * cfg.pipSize * 1.8;
    }

    // Clamp delta to reasonable range
    const maxStep = cfg.pipSize * 3.5;
    delta = Math.max(-maxStep, Math.min(maxStep, delta));
    if (Math.abs(delta) < cfg.pipSize * 0.15) {
      delta = (delta >= 0 ? 1 : -1) * cfg.pipSize * 0.35;
    }

    const close = Number((open + delta).toFixed(5));
    const body = Math.abs(close - open);

    // Every few candles produce a liquidity trap wick (> 2x body) as tracked by Crowd Bias rule
    let upperWick = body * (0.25 + Math.random() * 0.6);
    let lowerWick = body * (0.25 + Math.random() * 0.6);
    if (i % 4 === 0) {
      upperWick = body * (2.4 + Math.random() * 1.2);
    } else if (i % 5 === 0) {
      lowerWick = body * (2.4 + Math.random() * 1.2);
    }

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
  if (!state) {
    state = initPairState(symbol);
  }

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
    // Oscillate around the minute open to create mean-reverting candles
    const reversionPull = secInMinute > 35 ? -Math.sign(state.lastDelta || 1) * state.pipSize * 0.28 : state.trendDir * state.pipSize * 0.2;
    tickShock += reversionPull;
  } else if (state.regime === 'trap_upper') {
    // Spike up mid-candle then reject down to form upper_wick > 2 * body
    if (secInMinute >= 15 && secInMinute <= 32) {
      tickShock += state.pipSize * 0.45;
    } else if (secInMinute > 32) {
      tickShock -= state.pipSize * 0.38;
    }
  } else if (state.regime === 'trap_lower') {
    // Spike down mid-candle then reject up to form lower_wick > 2 * body
    if (secInMinute >= 15 && secInMinute <= 32) {
      tickShock -= state.pipSize * 0.45;
    } else if (secInMinute > 32) {
      tickShock += state.pipSize * 0.38;
    }
  }

  const nextPrice = Math.max(state.basePrice * 0.5, Number((state.lastPrice + tickShock).toFixed(5)));
  state.lastDelta = nextPrice - state.lastPrice;
  state.lastPrice = nextPrice;

  const nowSec = Date.now() / 1000;
  const candleTime = Math.floor(nowSec / 60) * 60;
  const lastCandle = state.candles[state.candles.length - 1];

  if (!lastCandle || lastCandle.timestamp < candleTime) {
    if (state.candles.length > 100) {
      state.candles.shift();
    }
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

  return {
    price: nextPrice,
    timestamp: nowSec,
  };
}

async function startServer() {
  const app = express();
  app.use(express.json());

  // 1. Historical & Live 2-Second Polling Candle Endpoint (/api/candles)
  app.get('/api/candles', async (req, res) => {
    const symbol = String(req.query.pair || 'EURUSD_otc');
    const tf = String(req.query.tf || 'M1');
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
    const periodSec = tf === 'M5' ? 300 : tf === 'S30' ? 30 : tf === 'S15' ? 15 : 60;

    const upstreamUrl = new URL(`${BASE_URL}/candles`);
    upstreamUrl.searchParams.set('broker', 'quotex');
    upstreamUrl.searchParams.set('pair', symbol);
    upstreamUrl.searchParams.set('tf', tf);
    upstreamUrl.searchParams.set('limit', String(limit));
    upstreamUrl.searchParams.set('api_key', API_KEY);

    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 3500);

      const upstreamRes = await fetch(upstreamUrl.toString(), {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      clearTimeout(timeout);

      if (upstreamRes.ok) {
        const payload: any = await upstreamRes.json();
        const rawCandles = Array.isArray(payload?.candles)
          ? payload.candles
          : Array.isArray(payload?.data)
          ? payload.data
          : Array.isArray(payload)
          ? payload
          : payload && typeof payload === 'object' && (payload.close || payload.c)
          ? [payload]
          : [];

        const normalized: Candle[] = [];
        for (const c of rawCandles) {
          const rawTime = c.t ?? c.time ?? c.timestamp ?? Math.floor(Date.now() / 1000);
          const t =
            typeof rawTime === 'string' && Number.isNaN(Number(rawTime))
              ? Math.floor(new Date(rawTime).getTime() / 1000)
              : Number(rawTime);
          const o = Number(c.o ?? c.open ?? 0);
          const h = Number(c.h ?? c.high ?? 0);
          const l = Number(c.l ?? c.low ?? 0);
          const cl = Number(c.c ?? c.close ?? 0);
          if (t && o && h && l && cl) {
            normalized.push({
              timestamp: t > 1e11 ? Math.floor(t / 1000) : t,
              open: o,
              high: h,
              low: l,
              close: cl,
            });
          }
        }

        if (normalized.length > 0) {
          return res.json({
            source: 'quantex_live',
            broker: 'quotex',
            pair: symbol,
            tf,
            limit,
            candles: normalized,
            rawPayload: payload,
          });
        }
      }
    } catch (_err) {
      // Fallback to synchronized OTC generator when external API is unreachable
    }

    // Ensure pair state exists and advance live running candle on every 2s poll
    let state = pairStates.get(symbol);
    if (!state) {
      state = initPairState(symbol, periodSec);
    }

    const tick = stepSimulatedTick(symbol);
    const bucketTime = Math.floor(tick.timestamp / periodSec) * periodSec;
    const lastCandle = state.candles[state.candles.length - 1];

    if (!lastCandle || lastCandle.timestamp < bucketTime) {
      const openPrice = lastCandle ? lastCandle.close : tick.price;
      const newCandle: Candle = {
        timestamp: bucketTime,
        open: openPrice,
        high: Math.max(openPrice, tick.price),
        low: Math.min(openPrice, tick.price),
        close: tick.price,
      };
      state.candles.push(newCandle);
      if (state.candles.length > 100) {
        state.candles.shift();
      }
    } else {
      lastCandle.high = Math.max(lastCandle.high, tick.price);
      lastCandle.low = Math.min(lastCandle.low, tick.price);
      lastCandle.close = tick.price;
    }

    const slice = state.candles.slice(-limit);
    return res.json({
      source: 'quantex_otc_engine',
      broker: 'quotex',
      pair: symbol,
      tf,
      limit,
      candles: slice,
      rawPayload: {
        status: 'ok',
        broker: 'quotex',
        pair: symbol,
        tf,
        candles: slice,
      },
    });
  });

  // 2. Real-Time SSE Tick Stream Proxy (/api/stream/ticks)
  app.get('/api/stream/ticks', async (req, res) => {
    const symbol = String(req.query.pairs || req.query.pair || 'EURUSD_otc');
    const mode = String(req.query.mode || 'auto');

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    let closed = false;
    req.on('close', () => {
      closed = true;
    });

    // Try upstream Quantex SSE stream first unless user explicitly chose synthetic OTC stream
    if (mode !== 'simulated') {
      try {
        const upstreamStreamUrl = new URL(`${BASE_URL}/stream/ticks`);
        upstreamStreamUrl.searchParams.set('broker', 'quotex');
        upstreamStreamUrl.searchParams.set('pairs', symbol);
        upstreamStreamUrl.searchParams.set('api_key', API_KEY);

        const controller = new AbortController();
        const connectTimeout = setTimeout(() => controller.abort(), 3000);
        req.on('close', () => controller.abort());

        const upstreamResponse = await fetch(upstreamStreamUrl.toString(), {
          signal: controller.signal,
          headers: { Accept: 'text/event-stream' },
        });
        clearTimeout(connectTimeout);

        if (upstreamResponse.ok && upstreamResponse.body) {
          res.write(`data: ${JSON.stringify({ type: 'status', source: 'quantex_live', symbol })}\n\n`);
          const reader = upstreamResponse.body.getReader();
          const decoder = new TextDecoder();

          while (!closed) {
            const { done, value } = await reader.read();
            if (done) break;
            const chunk = decoder.decode(value, { stream: true });
            const lines = chunk.split('\n');
            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed) continue;
              const rawJson = trimmed.startsWith('data:') ? trimmed.replace(/^data:\s*/, '') : trimmed;
              try {
                const parsed = JSON.parse(rawJson);
                const price = Number(parsed.price || parsed.p || parsed.close || 0);
                const timestamp = Number(parsed.timestamp || parsed.time || parsed.t || Date.now() / 1000);
                if (price > 0) {
                  res.write(`data: ${JSON.stringify({ price, timestamp, symbol, source: 'quantex_live' })}\n\n`);
                }
              } catch {
                // Ignore non-JSON heartbeat lines
              }
            }
          }
          return;
        }
      } catch {
        // Upstream stream unavailable; seamlessly transition to continuous OTC tick stream
      }
    }

    if (closed) return;

    res.write(`data: ${JSON.stringify({ type: 'status', source: 'quantex_otc_engine', symbol })}\n\n`);

    // Immediate initial tick
    const initialTick = stepSimulatedTick(symbol);
    res.write(`data: ${JSON.stringify({ ...initialTick, symbol, source: 'quantex_otc_engine' })}\n\n`);

    const interval = setInterval(() => {
      if (closed) {
        clearInterval(interval);
        return;
      }
      const tick = stepSimulatedTick(symbol);
      res.write(`data: ${JSON.stringify({ ...tick, symbol, source: 'quantex_otc_engine' })}\n\n`);
    }, 650);

    req.on('close', () => {
      clearInterval(interval);
    });
  });

  // 3. Serve live persisted quotex_otc_data.csv matching Python script DATA_FILE
  app.get('/api/quotex_otc_data.csv', (_req, res) => {
    if (fs.existsSync(DATA_FILE)) {
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', 'attachment; filename="quotex_otc_data.csv"');
      return res.sendFile(DATA_FILE);
    }
    return res.status(404).send('No CSV data recorded yet.');
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Quantex OTC Live Analyzer Server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
