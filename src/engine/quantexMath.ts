export interface Candle {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface EnrichedCandle extends Candle {
  delta: number;
  upperWick: number;
  lowerWick: number;
  body: number;
  wbr: number; // Wick-to-Body Ratio: (upperWick + lowerWick) / body
  candleRange: number; // high - low
  sweepRatio: number; // (upperWick + lowerWick) / candleRange
  wickRatio: number; // (candleRange - body) / candleRange (same as sweepRatio)
  volatility: number; // rolling 5-period std of deltas
  velocity: number; // df['velocity'] = df['delta'].abs()
  crowdSentiment: -1 | 0 | 1;
}

export type PredictionType = 'CALL' | 'PUT' | 'NO TRADE';

export interface AnalysisConfig {
  minCandlesForAnalysis: number; // default 14 for EMA/ATR
  autocorrThreshold: number; // default 0.30
  sentimentThreshold: number; // default 0.40
  seedStateThreshold: number; // default 0.40
  soundAlertConfidence: number; // default 80
  closedCandlesOnly: boolean; // default true
}

export const CONFIDENCE_THRESHOLD = 80; // Threshold for trade signals & high confluence setup

export const DEFAULT_ANALYSIS_CONFIG: AnalysisConfig = {
  minCandlesForAnalysis: 14,
  autocorrThreshold: 0.30,
  sentimentThreshold: 0.40,
  seedStateThreshold: 0.40,
  soundAlertConfidence: CONFIDENCE_THRESHOLD,
  closedCandlesOnly: true,
};

export interface BlackBoxMetrics {
  ema14: number;
  stdDev: number;
  zScore: number;
  atr14: number;
  wickRatio: number;
  liqHigh: number;
  liqLow: number;
  lastClose: number;
  reasons: string[];
}

export interface RuleTrigger {
  ruleName: string;
  active: boolean;
  direction: 'CALL' | 'PUT' | 'NEUTRAL';
  signalImpact: number;
  confidenceImpact: number;
  detail: string;
}

export interface MarketAnalysisResult {
  ready: boolean;
  candleCount: number;
  latestCandle: EnrichedCandle | null;
  liveCandle: Candle | null;
  prevDelta: number;
  autocorr: number;
  seedState: number;
  crowdBias: number;
  recentSentiment: number;
  wbr: number;
  sweepRatio: number;
  wickRatio: number;
  volatility: number;
  avgVolatility: number;
  volatilityCycleActive: boolean;
  gridSize: number;
  distanceToBoundary: number;
  gridBoundaryAligned: boolean;
  nearestRound: number;
  distanceToRound: number;
  roundMagnetActive: boolean;
  markovPattern: string;
  markovStreak: number;
  currentHour: number;
  peakSessionActive: boolean;
  velocity: number;
  avgVelocity: number;
  velocitySurge: boolean;
  // Black Box Decoder Metrics
  blackBoxMetrics: BlackBoxMetrics | null;
  zScore: number;
  atr14: number;
  ema14: number;
  liqHigh: number;
  liqLow: number;
  reasons: string[];
  highConfluence: boolean;
  rawSignalScore: number;
  prediction: PredictionType;
  confidence: number;
  rules: RuleTrigger[];
  enrichedCandles: EnrichedCandle[];
}

/**
 * Python-compatible modulo: np.mod(a, n) always returns a value in [0, n)
 */
function pyMod(a: number, n: number): number {
  return ((a % n) + n) % n;
}

/**
 * Exact replica of detect_modulo_grid(df) from the Python script.
 * Detects the 'Modulo Grid' size (1 to 20 pips) by analyzing price deltas.
 */
export function detectModuloGrid(deltas: number[]): number {
  if (deltas.length < 10) {
    return 5; // Default grid size
  }

  const maxAbs = Math.max(...deltas.map((d) => Math.abs(d)));
  const scale = maxAbs > 0 && maxAbs < 0.05 ? 100000 : maxAbs < 5 ? 1000 : 1;

  let bestGrid = 5;
  let bestScore = 0;

  for (let gridSize = 1; gridSize <= 20; gridSize++) {
    const counts = new Map<string, number>();
    let maxCount = 0;

    for (const d of deltas) {
      const scaledDelta = Math.round(d * scale);
      const rem = pyMod(scaledDelta, gridSize).toFixed(4);
      const nextCount = (counts.get(rem) || 0) + 1;
      counts.set(rem, nextCount);
      if (nextCount > maxCount) {
        maxCount = nextCount;
      }
    }

    const score = maxCount / deltas.length;
    if (score > bestScore) {
      bestScore = score;
      bestGrid = gridSize;
    }
  }

  return bestGrid;
}

/**
 * Exact implementation of pandas Series.autocorr(lag=1)
 */
export function computeLag1Autocorrelation(deltas: number[]): number {
  if (deltas.length < 3) return 0.0;

  const x = deltas.slice(0, deltas.length - 1);
  const y = deltas.slice(1);
  const n = x.length;

  const meanX = x.reduce((acc, v) => acc + v, 0) / n;
  const meanY = y.reduce((acc, v) => acc + v, 0) / n;

  let num = 0;
  let denX = 0;
  let denY = 0;

  for (let i = 0; i < n; i++) {
    const dx = x[i] - meanX;
    const dy = y[i] - meanY;
    num += dx * dy;
    denX += dx * dx;
    denY += dy * dy;
  }

  const denom = Math.sqrt(denX * denY);
  if (denom === 0 || Number.isNaN(denom)) return 0.0;
  const corr = num / denom;
  return Number.isFinite(corr) ? corr : 0.0;
}

/**
 * Deduplicate and sort candles by timestamp bucket
 */
function deduplicateCandles(list: Candle[]): Candle[] {
  const bucketMap = new Map<number, Candle>();
  for (const c of list) {
    const existing = bucketMap.get(c.timestamp);
    if (existing) {
      bucketMap.set(c.timestamp, {
        timestamp: c.timestamp,
        open: existing.open,
        high: Math.max(existing.high, c.high),
        low: Math.min(existing.low, c.low),
        close: c.close,
      });
    } else {
      bucketMap.set(c.timestamp, { ...c });
    }
  }
  return Array.from(bucketMap.values()).sort((a, b) => a.timestamp - b.timestamp);
}

function computeRollingStdAtIndex(deltas: number[], index: number, window = 5): number {
  if (index < window - 1) return 0.0;
  const slice = deltas.slice(index - window + 1, index + 1);
  const n = slice.length;
  if (n < 2) return 0.0;
  const mean = slice.reduce((a, b) => a + b, 0) / n;
  const variance = slice.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / (n - 1);
  return Math.sqrt(Math.max(0, variance));
}

function enrichCandleList(candles: Candle[]): EnrichedCandle[] {
  const deltas = candles.map((c, idx) => (idx === 0 ? 0 : c.close - candles[idx - 1].close));

  return candles.map((c, idx) => {
    const delta = deltas[idx];
    const upperWick = c.high - Math.max(c.open, c.close);
    const lowerWick = Math.min(c.open, c.close) - c.low;
    const body = Math.abs(c.close - c.open);

    const wbr = body > 0 ? (upperWick + lowerWick) / body : 0.0;
    const candleRange = Math.max(0, c.high - c.low);
    const sweepRatio = candleRange > 0 ? (upperWick + lowerWick) / candleRange : 0.0;
    const wickRatio = sweepRatio;
    const volatility = computeRollingStdAtIndex(deltas, idx, 5);
    const velocity = Math.abs(delta);

    let crowdSentiment: -1 | 0 | 1 = 0;
    if (body > 0) {
      if (upperWick > 2 * body) {
        crowdSentiment = 1;
      }
      if (lowerWick > 2 * body) {
        crowdSentiment = -1;
      }
    }

    return {
      ...c,
      delta,
      upperWick,
      lowerWick,
      body,
      wbr,
      candleRange,
      sweepRatio,
      wickRatio,
      volatility,
      velocity,
      crowdSentiment,
    };
  });
}

export function estimateSeedState(deltas: number[]): number {
  const recentDeltas = deltas.slice(-10);
  const maxD = recentDeltas.length > 0 ? Math.max(...recentDeltas.map((d) => Math.abs(d))) : 0;
  if (maxD > 0 && recentDeltas.length > 0) {
    const last3 = recentDeltas.slice(-3).map((d) => d / maxD);
    return last3.reduce((acc, v) => acc + v, 0) / last3.length;
  }
  return 0.0;
}

export function calculateCrowdBias(enrichedCandles: EnrichedCandle[]): number {
  const last5Sentiments = enrichedCandles.slice(-5).map((c) => c.crowdSentiment);
  return last5Sentiments.length > 0
    ? last5Sentiments.reduce<number>((acc, v) => acc + v, 0) / last5Sentiments.length
    : 0.0;
}

export function computeEMA14(closes: number[]): number {
  if (closes.length === 0) return 0;
  const alpha = 2 / (14 + 1);
  let ema = closes[0];
  for (let i = 1; i < closes.length; i++) {
    ema = alpha * closes[i] + (1 - alpha) * ema;
  }
  return ema;
}

export function computeSampleStd(values: number[]): number {
  if (values.length < 2) return 0;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((sum, v) => sum + Math.pow(v - mean, 2), 0) / (values.length - 1);
  return Math.sqrt(Math.max(0, variance));
}

export function computeATR14(candles: Candle[]): number {
  if (candles.length === 0) return 0;
  const trs: number[] = [];
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    if (i === 0) {
      trs.push(c.high - c.low);
    } else {
      const prevClose = candles[i - 1].close;
      const tr1 = c.high - c.low;
      const tr2 = Math.abs(c.high - prevClose);
      const tr3 = Math.abs(c.low - prevClose);
      trs.push(Math.max(tr1, tr2, tr3));
    }
  }

  const window14 = trs.slice(-14);
  if (window14.length > 0) {
    return window14.reduce((a, b) => a + b, 0) / window14.length;
  }
  return trs.reduce((a, b) => a + b, 0) / (trs.length || 1);
}

export function calculateBlackBoxMetrics(candles: Candle[]): BlackBoxMetrics | null {
  if (candles.length < 14) {
    return null;
  }

  const closes = candles.map((c) => c.close);
  const ema14 = computeEMA14(closes);

  const stdDev = computeSampleStd(closes);
  const lastClose = closes[closes.length - 1];
  const zScore = stdDev !== 0 ? (lastClose - ema14) / stdDev : 0.0;

  const atr14 = computeATR14(candles);

  const lastCandle = candles[candles.length - 1];
  const body = Math.abs(lastCandle.close - lastCandle.open);
  const range_ = lastCandle.high - lastCandle.low;
  const wickRatio = range_ !== 0 ? (range_ - body) / range_ : 0.0;

  let liqHigh: number;
  let liqLow: number;
  if (candles.length >= 6) {
    const prev5 = candles.slice(-6, -1);
    liqHigh = Math.max(...prev5.map((c) => c.high));
    liqLow = Math.min(...prev5.map((c) => c.low));
  } else {
    liqHigh = Math.max(...candles.map((c) => c.high));
    liqLow = Math.min(...candles.map((c) => c.low));
  }

  return {
    ema14,
    stdDev,
    zScore,
    atr14,
    wickRatio,
    liqHigh,
    liqLow,
    lastClose,
    reasons: [],
  };
}

/**
 * Upgraded Black Box Prediction Engine:
 * - Trap Filter: Skips extreme sweep candles (wickRatio > 0.70)
 * - Layer 1: Mean Reversion (Z-Score Extrema)
 * - Layer 2: Controlled Liquidity Sweep (55% - 70% wick)
 * - Layer 3: Markov Chain High-Accuracy Patterns (B-B-B -> PUT, B-S-S -> CALL)
 * - Strict Confidence Gate (>= CONFIDENCE_THRESHOLD)
 */
export function generateBlackBoxPrediction(
  candles: Candle[],
  metrics: BlackBoxMetrics | null
): {
  prediction: PredictionType;
  confidence: number;
  reasons: string[];
  rawSignal: number;
} {
  if (!metrics) {
    return {
      prediction: 'NO TRADE',
      confidence: 0,
      reasons: [],
      rawSignal: 0,
    };
  }

  // --- TRAP FILTER: High-wick sweep trap (>70%) skip karein ---
  if (metrics.wickRatio > 0.70) {
    return {
      prediction: 'NO TRADE',
      confidence: 0,
      reasons: [`Skipped: High Sweep Trap (${(metrics.wickRatio * 100).toFixed(0)}% > 70%)`],
      rawSignal: 0,
    };
  }

  const reasons: string[] = [];
  let signal = 0;
  let confidence = 50;
  const candleClose = metrics.lastClose;

  // --- LAYER 1: MEAN REVERSION (Z-Score Extrema) ---
  if (metrics.zScore > 2.5) {
    signal -= 1;
    confidence = 85;
    reasons.push(`Z-Score ${metrics.zScore.toFixed(2)} (Extreme Overextension)`);
  } else if (metrics.zScore < -2.5) {
    signal += 1;
    confidence = 85;
    reasons.push(`Z-Score ${metrics.zScore.toFixed(2)} (Extreme Underextension)`);
  }

  // --- LAYER 2: LIQUIDITY SWEEP (Controlled 55% - 70% Wick) ---
  if (signal === 0 && metrics.wickRatio > 0.55) {
    if (candleClose >= metrics.liqHigh * 0.9998) {
      signal -= 1;
      confidence = 80;
      reasons.push('Liquidity Sweep at High (Buyer Trap)');
    } else if (candleClose <= metrics.liqLow * 1.0002) {
      signal += 1;
      confidence = 80;
      reasons.push('Liquidity Sweep at Low (Seller Trap)');
    }
  }

  // --- LAYER 3: MARKOV CHAIN HIGH-ACCURACY PATTERNS (B-B-B -> PUT, B-S-S -> CALL) ---
  if (signal === 0 && candles.length >= 3) {
    const last3 = candles.slice(-3);
    const pat = last3
      .map((c) => (c.close > c.open ? 'B' : c.close < c.open ? 'S' : 'D'))
      .join('-');

    // Marubozu ke against reversal avoid karein (wickRatio >= 0.10)
    if (pat === 'B-B-B' && metrics.wickRatio >= 0.10) {
      signal -= 1;
      confidence = 85;
      reasons.push('Markov B-B-B Exhaustion Reversal (PUT)');
    } else if (pat === 'B-S-S' && metrics.wickRatio >= 0.10) {
      signal += 1;
      confidence = 85;
      reasons.push('Markov B-S-S Pullback Recovery (CALL)');
    }
  }

  // --- CONFIDENCE ADJUSTMENTS ---
  if (signal !== 0) {
    const atrThreshold = candleClose < 5 ? 0.00012 : 0.00012 * (candleClose / 1.0);
    if (metrics.atr14 > atrThreshold) {
      confidence += 5;
    }
    if (Math.abs(metrics.zScore) > 3.0) {
      confidence += 10;
    }
  }

  confidence = Math.min(confidence, 100);

  // --- STRICT CONFIDENCE GATE (>= 80%) ---
  if (signal === 0 || confidence < CONFIDENCE_THRESHOLD) {
    return {
      prediction: 'NO TRADE',
      confidence: 0,
      reasons,
      rawSignal: 0,
    };
  }

  return {
    prediction: signal > 0 ? 'CALL' : 'PUT',
    confidence,
    reasons,
    rawSignal: signal,
  };
}

export function analyzeMarket(
  candles: Candle[],
  currentCandle: Candle | null,
  config: AnalysisConfig = DEFAULT_ANALYSIS_CONFIG
): MarketAnalysisResult {
  const closedDeduped = deduplicateCandles(candles);
  const allWithRunning = deduplicateCandles(
    currentCandle !== null ? [...closedDeduped, currentCandle] : closedDeduped
  );

  const evalCandles = config.closedCandlesOnly ? closedDeduped : allWithRunning;
  const chartEnrichedCandles = enrichCandleList(allWithRunning);

  if (evalCandles.length < config.minCandlesForAnalysis) {
    const fallbackLatest = chartEnrichedCandles[chartEnrichedCandles.length - 1] || null;
    const currentHour = new Date().getHours();
    return {
      ready: false,
      candleCount: evalCandles.length,
      latestCandle: fallbackLatest,
      liveCandle: currentCandle || evalCandles[evalCandles.length - 1] || null,
      prevDelta: 0,
      autocorr: 0,
      seedState: 0,
      crowdBias: 0,
      recentSentiment: 0,
      wbr: fallbackLatest ? fallbackLatest.wbr : 0,
      sweepRatio: fallbackLatest ? fallbackLatest.sweepRatio : 0,
      wickRatio: fallbackLatest ? fallbackLatest.wickRatio : 0,
      volatility: fallbackLatest ? fallbackLatest.volatility : 0,
      avgVolatility: 0,
      volatilityCycleActive: false,
      gridSize: 5,
      distanceToBoundary: 0,
      gridBoundaryAligned: false,
      nearestRound: fallbackLatest ? fallbackLatest.close : 0,
      distanceToRound: 0,
      roundMagnetActive: false,
      markovPattern: 'NONE',
      markovStreak: 0,
      currentHour,
      peakSessionActive: currentHour >= 7 && currentHour <= 21,
      velocity: fallbackLatest ? fallbackLatest.velocity : 0,
      avgVelocity: 0,
      velocitySurge: false,
      blackBoxMetrics: null,
      zScore: 0,
      atr14: 0,
      ema14: fallbackLatest ? fallbackLatest.close : 0,
      liqHigh: fallbackLatest ? fallbackLatest.high : 0,
      liqLow: fallbackLatest ? fallbackLatest.low : 0,
      reasons: [],
      highConfluence: false,
      rawSignalScore: 0,
      prediction: 'NO TRADE',
      confidence: 0,
      rules: [],
      enrichedCandles: chartEnrichedCandles,
    };
  }

  const enrichedEval = enrichCandleList(evalCandles);

  const validDeltas = enrichedEval.slice(1).map((c) => c.delta);
  const autocorr = computeLag1Autocorrelation(validDeltas);
  const seedState = estimateSeedState(validDeltas);
  const crowdBias = calculateCrowdBias(enrichedEval);
  const recentSentiment = crowdBias;

  const latest = enrichedEval[enrichedEval.length - 1];
  const wbr = latest.wbr;
  const sweepRatio = latest.sweepRatio;

  const volatilities = enrichedEval.map((c) => c.volatility);
  const validVols = volatilities.slice(4).filter((v) => !Number.isNaN(v));
  const avgVolatility = validVols.length > 0 ? validVols.reduce((a, b) => a + b, 0) / validVols.length : 0.0;
  const latestVol = latest.volatility;
  const volatilityCycleActive = avgVolatility > 0 && latestVol > 2 * avgVolatility;

  const gridSize = detectModuloGrid(validDeltas);
  const lastClose = latest.close;

  const rawMod = pyMod(lastClose, gridSize);
  const rawDist = gridSize - rawMod;
  const pipMultiplier = lastClose < 5 ? 10000 : 1;
  const scaledPips = lastClose * pipMultiplier;
  const pipsMod = pyMod(scaledPips, gridSize);
  const pipsDist = gridSize - pipsMod;
  const distanceToBoundary = Number((rawDist < gridSize && rawDist >= 0 ? rawDist : pipsDist).toFixed(2));
  const gridBoundaryAligned = distanceToBoundary < 0.1 || pipsDist < 0.1 || (gridSize - pipsDist) < 0.1;

  const roundStep = lastClose < 5 ? 0.0010 : lastClose < 500 ? 1 : 10;
  const nearestRound = Number((Math.round(lastClose / roundStep) * roundStep).toFixed(5));
  const distanceToRound = Number(Math.abs(lastClose - nearestRound).toFixed(5));
  const roundMagnetActive = distanceToRound < 0.0005 || (lastClose >= 5 && distanceToRound < 0.05);

  const last3Candles = evalCandles.slice(-3);
  const last3Signs = last3Candles.map((c) => (c.close > c.open ? 'B' : c.close < c.open ? 'S' : 'D'));
  const markovPattern = last3Signs.length > 0 ? last3Signs.join('-') : 'NONE';
  const isThreeBulls = last3Signs.length === 3 && last3Signs.every((s) => s === 'B');
  const isThreeBears = last3Signs.length === 3 && last3Signs.every((s) => s === 'S');

  let markovStreak = 0;
  for (let i = validDeltas.length - 1; i >= 0; i--) {
    if (validDeltas[i] > 0 && markovStreak >= 0) markovStreak++;
    else if (validDeltas[i] < 0 && markovStreak <= 0) markovStreak--;
    else break;
  }

  const currentHour = new Date().getHours();
  const peakSessionActive = currentHour >= 7 && currentHour <= 21;

  const velocities = validDeltas.map((d) => Math.abs(d));
  const latestVelocity = velocities.length > 0 ? velocities[velocities.length - 1] : 0;
  const avgVelocity =
    velocities.length > 0 ? velocities.reduce((a, b) => a + b, 0) / velocities.length : 0;
  const velocitySurge = avgVelocity > 0 && latestVelocity > 1.5 * avgVelocity;

  const blackBoxMetrics = calculateBlackBoxMetrics(evalCandles);
  const blackBoxResult = generateBlackBoxPrediction(evalCandles, blackBoxMetrics);

  const zScore = blackBoxMetrics ? blackBoxMetrics.zScore : 0.0;
  const atr14 = blackBoxMetrics ? blackBoxMetrics.atr14 : 0.0;
  const ema14 = blackBoxMetrics ? blackBoxMetrics.ema14 : lastClose;
  const wickRatio = blackBoxMetrics ? blackBoxMetrics.wickRatio : sweepRatio;
  const liqHigh = blackBoxMetrics ? blackBoxMetrics.liqHigh : latest.high;
  const liqLow = blackBoxMetrics ? blackBoxMetrics.liqLow : latest.low;
  const reasons = blackBoxResult.reasons;
  const highConfluence =
    blackBoxResult.prediction !== 'NO TRADE' &&
    blackBoxResult.confidence >= config.soundAlertConfidence;

  let signal = blackBoxResult.rawSignal;
  let confidence = blackBoxResult.confidence;
  const prevDelta = validDeltas[validDeltas.length - 1] ?? 0;
  const rules: RuleTrigger[] = [];

  // Trap Filter Rule Display
  rules.push({
    ruleName: 'Filter: Sweep Trap Guard (<= 70%)',
    active: wickRatio > 0.70,
    direction: 'NEUTRAL',
    signalImpact: 0,
    confidenceImpact: 0,
    detail:
      wickRatio > 0.70
        ? `Blocked: Wick ratio ${(wickRatio * 100).toFixed(0)}% > 70% (High Sweep Trap)`
        : `Passed: Wick ratio ${(wickRatio * 100).toFixed(0)}% ≤ 70%`,
  });

  // Black Box Layer 1: Mean Reversion
  if (zScore > 2.5) {
    rules.push({
      ruleName: 'Layer 1: Mean Reversion (Z-Score Extrema)',
      active: true,
      direction: 'PUT',
      signalImpact: -1,
      confidenceImpact: 35,
      detail: `Z-Score (+${zScore.toFixed(2)}) > +2.50: Extreme Overextension Mean Reversion PUT`,
    });
  } else if (zScore < -2.5) {
    rules.push({
      ruleName: 'Layer 1: Mean Reversion (Z-Score Extrema)',
      active: true,
      direction: 'CALL',
      signalImpact: 1,
      confidenceImpact: 35,
      detail: `Z-Score (${zScore.toFixed(2)}) < -2.50: Extreme Underextension Mean Reversion CALL`,
    });
  } else {
    rules.push({
      ruleName: 'Layer 1: Mean Reversion (Z-Score Extrema)',
      active: false,
      direction: 'NEUTRAL',
      signalImpact: 0,
      confidenceImpact: 0,
      detail: `Z-Score: ${zScore >= 0 ? '+' : ''}${zScore.toFixed(2)} (within ±2.50 normal range)`,
    });
  }

  // Black Box Layer 2: Liquidity Sweep
  if (wickRatio > 0.55 && wickRatio <= 0.70 && lastClose >= liqHigh * 0.9998) {
    rules.push({
      ruleName: 'Layer 2: Liquidity Sweep (Buyer Trap)',
      active: true,
      direction: 'PUT',
      signalImpact: -1,
      confidenceImpact: 30,
      detail: `Sweep of prior 5-bar high (${liqHigh.toFixed(5)}) with wick ratio ${(wickRatio * 100).toFixed(0)}% -> PUT`,
    });
  } else if (wickRatio > 0.55 && wickRatio <= 0.70 && lastClose <= liqLow * 1.0002) {
    rules.push({
      ruleName: 'Layer 2: Liquidity Sweep (Seller Trap)',
      active: true,
      direction: 'CALL',
      signalImpact: 1,
      confidenceImpact: 30,
      detail: `Sweep of prior 5-bar low (${liqLow.toFixed(5)}) with wick ratio ${(wickRatio * 100).toFixed(0)}% -> CALL`,
    });
  } else {
    rules.push({
      ruleName: 'Layer 2: Liquidity Sweep (Buyer/Seller Trap)',
      active: false,
      direction: 'NEUTRAL',
      signalImpact: 0,
      confidenceImpact: 0,
      detail: `Wick ratio: ${(wickRatio * 100).toFixed(0)}% (Liq High: ${liqHigh.toFixed(5)}, Low: ${liqLow.toFixed(5)})`,
    });
  }

  // Black Box Layer 3: Markov Chain High-Accuracy Patterns
  if (markovPattern === 'B-B-B' && wickRatio >= 0.10 && wickRatio <= 0.70) {
    rules.push({
      ruleName: 'Layer 3: Markov Chain (B-B-B Exhaustion)',
      active: true,
      direction: 'PUT',
      signalImpact: -1,
      confidenceImpact: 35,
      detail: `Markov [B-B-B] with controlled wick (${(wickRatio * 100).toFixed(0)}%) -> PUT reversal`,
    });
  } else if (markovPattern === 'B-S-S' && wickRatio >= 0.10 && wickRatio <= 0.70) {
    rules.push({
      ruleName: 'Layer 3: Markov Chain (B-S-S Recovery)',
      active: true,
      direction: 'CALL',
      signalImpact: 1,
      confidenceImpact: 35,
      detail: `Markov [B-S-S] with controlled wick (${(wickRatio * 100).toFixed(0)}%) -> CALL recovery`,
    });
  } else {
    rules.push({
      ruleName: 'Layer 3: Markov Chain (B-B-B / B-S-S)',
      active: false,
      direction: 'NEUTRAL',
      signalImpact: 0,
      confidenceImpact: 0,
      detail: `Markov sequence: [${markovPattern}] (Streak: ${markovStreak > 0 ? '+' + markovStreak : markovStreak})`,
    });
  }

  // ATR & Z-Score Confidence Boosts
  const atrThreshold = lastClose < 5 ? 0.00012 : 0.00012 * (lastClose / 1.0);
  rules.push({
    ruleName: 'Confidence Filter: ATR Volatility Expansion',
    active: atr14 > atrThreshold,
    direction: signal > 0 ? 'CALL' : signal < 0 ? 'PUT' : 'NEUTRAL',
    signalImpact: 0,
    confidenceImpact: atr14 > atrThreshold ? 5 : 0,
    detail: `ATR 14 (${atr14.toFixed(5)}) vs ${atrThreshold.toFixed(5)}`,
  });

  rules.push({
    ruleName: 'Confidence Filter: Extreme Z-Score Overextension',
    active: Math.abs(zScore) > 3.0,
    direction: zScore < 0 ? 'CALL' : 'PUT',
    signalImpact: 0,
    confidenceImpact: Math.abs(zScore) > 3.0 ? 10 : 0,
    detail: `|Z-Score| (${Math.abs(zScore).toFixed(2)}) vs 3.00`,
  });

  // Auxiliary Diagnostics (Autocorr, Crowd Bias, Volatility, Velocity)
  rules.push({
    ruleName: 'Diagnostic: Autocorrelation Regime',
    active: Math.abs(autocorr) > config.autocorrThreshold,
    direction: 'NEUTRAL',
    signalImpact: 0,
    confidenceImpact: 0,
    detail: `Autocorr: ${autocorr >= 0 ? '+' : ''}${autocorr.toFixed(2)} (3-Bull: ${isThreeBulls}, 3-Bear: ${isThreeBears})`,
  });

  rules.push({
    ruleName: 'Diagnostic: Crowd Bias & Volatility',
    active: Math.abs(crowdBias) > config.sentimentThreshold || volatilityCycleActive,
    direction: 'NEUTRAL',
    signalImpact: 0,
    confidenceImpact: 0,
    detail: `Crowd Bias: ${crowdBias.toFixed(2)} | Vol Cycle: ${volatilityCycleActive ? 'ACTIVE' : 'Normal'} | Velocity Surge: ${velocitySurge ? 'YES' : 'NO'}`,
  });

  const prediction: PredictionType = blackBoxResult.prediction;
  confidence = blackBoxResult.confidence;

  return {
    ready: true,
    candleCount: evalCandles.length,
    latestCandle: latest,
    liveCandle: currentCandle || latest,
    prevDelta,
    autocorr,
    seedState,
    crowdBias,
    recentSentiment,
    wbr,
    sweepRatio,
    wickRatio,
    volatility: latestVol,
    avgVolatility,
    volatilityCycleActive,
    gridSize,
    distanceToBoundary,
    gridBoundaryAligned,
    nearestRound,
    distanceToRound,
    roundMagnetActive,
    markovPattern,
    markovStreak,
    currentHour,
    peakSessionActive,
    velocity: latestVelocity,
    avgVelocity,
    velocitySurge,
    blackBoxMetrics,
    zScore,
    atr14,
    ema14,
    liqHigh,
    liqLow,
    reasons,
    highConfluence,
    rawSignalScore: signal,
    prediction,
    confidence,
    rules,
    enrichedCandles: chartEnrichedCandles,
  };
}
