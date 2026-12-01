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

  // Determine pip scale if deltas are fractional FX prices (e.g. 0.00015 -> 1.5 or 15 pips)
  const maxAbs = Math.max(...deltas.map((d) => Math.abs(d)));
  const scale = maxAbs > 0 && maxAbs < 0.05 ? 100000 : maxAbs < 5 ? 1000 : 1;

  let bestGrid = 5;
  let bestScore = 0;

  // Try grid sizes from 1 to 20 pips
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
 * Computes Pearson correlation between series[1..N-1] and series[0..N-2]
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
  // Sample variance (degrees of freedom = 1, matching pandas default Series.std())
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

    // 4. Wick-to-Body Ratio (WBR): df['wbr'] = (df['upper_wick'] + df['lower_wick']) / df['body'].replace(0, np.nan)
    const wbr = body > 0 ? (upperWick + lowerWick) / body : 0.0;

    // 5. Liquidity Sweep Detection:
    // df['candle_range'] = df['high'] - df['low']
    // df['sweep_ratio'] = (df['upper_wick'] + df['lower_wick']) / df['candle_range'].replace(0, np.nan)
    const candleRange = Math.max(0, c.high - c.low);
    const sweepRatio = candleRange > 0 ? (upperWick + lowerWick) / candleRange : 0.0;
    const wickRatio = sweepRatio; // (candleRange - body) / candleRange

    // 6. Volatility Cycle Detector: df['volatility'] = df['delta'].rolling(window=5).std()
    const volatility = computeRollingStdAtIndex(deltas, idx, 5);

    // 7. Price Velocity: df['velocity'] = df['delta'].abs()
    const velocity = Math.abs(delta);

    // Crowd Sentiment:
    // df.loc[df['upper_wick'] > 2 * safe_body, 'crowd_sentiment'] = 1   # Upper rejection -> Trap
    // df.loc[df['lower_wick'] > 2 * safe_body, 'crowd_sentiment'] = -1  # Lower rejection -> Trap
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

/**
 * Exact replica of estimate_seed_state(df) from Python script:
 * Normalized recent momentum over trailing 10 deltas, averaged over last 3.
 */
export function estimateSeedState(deltas: number[]): number {
  const recentDeltas = deltas.slice(-10);
  const maxD = recentDeltas.length > 0 ? Math.max(...recentDeltas.map((d) => Math.abs(d))) : 0;
  if (maxD > 0 && recentDeltas.length > 0) {
    const last3 = recentDeltas.slice(-3).map((d) => d / maxD);
    return last3.reduce((acc, v) => acc + v, 0) / last3.length;
  }
  return 0.0;
}

/**
 * Exact replica of calculate_crowd_bias(df) from Python script:
 * Evaluates the mean crowd sentiment (+1 upper trap, -1 lower trap) across the trailing 5 candles.
 */
export function calculateCrowdBias(enrichedCandles: EnrichedCandle[]): number {
  const last5Sentiments = enrichedCandles.slice(-5).map((c) => c.crowdSentiment);
  return last5Sentiments.length > 0
    ? last5Sentiments.reduce<number>((acc, v) => acc + v, 0) / last5Sentiments.length
    : 0.0;
}

/**
 * EMA 14 calculation matching pandas df['close'].ewm(span=14, adjust=False).mean()
 */
export function computeEMA14(closes: number[]): number {
  if (closes.length === 0) return 0;
  const alpha = 2 / (14 + 1); // 2/15
  let ema = closes[0];
  for (let i = 1; i < closes.length; i++) {
    ema = alpha * closes[i] + (1 - alpha) * ema;
  }
  return ema;
}

/**
 * Sample standard deviation matching pandas df['close'].std() (ddof=1)
 */
export function computeSampleStd(values: number[]): number {
  if (values.length < 2) return 0;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((sum, v) => sum + Math.pow(v - mean, 2), 0) / (values.length - 1);
  return Math.sqrt(Math.max(0, variance));
}

/**
 * ATR 14 calculation matching:
 * tr1 = high - low
 * tr2 = (high - close.shift()).abs()
 * tr3 = (low - close.shift()).abs()
 * tr = max(tr1, tr2, tr3)
 * atr_14 = tr.rolling(window=14).mean().iloc[-1]
 */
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

/**
 * Exact replica of calculate_black_box_metrics(df) from Python script
 */
export function calculateBlackBoxMetrics(candles: Candle[]): BlackBoxMetrics | null {
  if (candles.length < 14) {
    return null;
  }

  // 1. EMA 14
  const closes = candles.map((c) => c.close);
  const ema14 = computeEMA14(closes);

  // 2. Standard Deviation & Z-Score
  const stdDev = computeSampleStd(closes);
  const lastClose = closes[closes.length - 1];
  const zScore = stdDev !== 0 ? (lastClose - ema14) / stdDev : 0.0;

  // 3. ATR 14
  const atr14 = computeATR14(candles);

  // 4. Wick / Body Structure
  const lastCandle = candles[candles.length - 1];
  const body = Math.abs(lastCandle.close - lastCandle.open);
  const range_ = lastCandle.high - lastCandle.low;
  const wickRatio = range_ !== 0 ? (range_ - body) / range_ : 0.0;

  // 5. Liquidity Levels (Previous 5 completed candles)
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
 * Exact replica of generate_prediction(df, metrics) from Python script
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

  // --- LAYER 2: LIQUIDITY SWEEP ---
  if (signal === 0) {
    if (candleClose >= metrics.liqHigh * 0.9998) {
      if (metrics.wickRatio > 0.55) {
        signal -= 1;
        confidence = 75;
        reasons.push('Liquidity Sweep at High (Buyer Trap)');
      }
    }

    if (candleClose <= metrics.liqLow * 1.0002) {
      if (metrics.wickRatio > 0.55) {
        signal += 1;
        confidence = 75;
        reasons.push('Liquidity Sweep at Low (Seller Trap)');
      }
    }
  }

  // --- LAYER 3: MOMENTUM & TREND CONTINUATION ---
  if (signal === 0) {
    if (metrics.zScore > -1.5 && metrics.zScore < 1.5) {
      const lastCandle = candles[candles.length - 1];
      const lastBody = Math.abs(lastCandle.close - lastCandle.open);
      const lastRange = lastCandle.high - lastCandle.low;
      if (lastRange > 0 && lastBody / lastRange > 0.75) {
        if (candleClose > metrics.ema14) {
          signal += 1;
          confidence = 65;
          reasons.push('Trend Continuation (Bullish Expansion above EMA)');
        } else {
          signal -= 1;
          confidence = 65;
          reasons.push('Trend Continuation (Bearish Expansion below EMA)');
        }
      }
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

  let prediction: PredictionType = 'NO TRADE';
  if (signal > 0) {
    prediction = 'CALL';
  } else if (signal < 0) {
    prediction = 'PUT';
  } else {
    prediction = 'NO TRADE';
    confidence = 0;
  }

  return {
    prediction,
    confidence,
    reasons,
    rawSignal: signal,
  };
}

/**
 * Exact replica of analyze_market() from the updated Python script:
 * - Uses closed candles for analysis (CONFIDENCE_THRESHOLD = 80 for Trade Signals)
 * - Quantitative Black Box Decoder: EMA 14, Sample Std, Z-Score, ATR 14, Wick Ratio, Liquidity Sweep
 */
export function analyzeMarket(
  candles: Candle[],
  currentCandle: Candle | null,
  config: AnalysisConfig = DEFAULT_ANALYSIS_CONFIG
): MarketAnalysisResult {
  const closedDeduped = deduplicateCandles(candles);
  const allWithRunning = deduplicateCandles(
    currentCandle !== null ? [...closedDeduped, currentCandle] : closedDeduped
  );

  // Use only closed candles for analysis (exclude current running candle) as in updated script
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

  // 1. Deltas & Autocorrelation
  // df['delta'] = df['close'].diff()
  // autocorr = df['delta'].autocorr(lag=1)
  const validDeltas = enrichedEval.slice(1).map((c) => c.delta);
  const autocorr = computeLag1Autocorrelation(validDeltas);

  // 2. Seed State Estimation
  // seed_state = estimate_seed_state(df)
  const seedState = estimateSeedState(validDeltas);

  // 3. Crowd Bias Calculation
  // crowd_bias = calculate_crowd_bias(df)
  const crowdBias = calculateCrowdBias(enrichedEval);
  const recentSentiment = crowdBias;

  // 4 & 5. Latest candle metrics & Liquidity Sweep Detection
  // df['wbr'] = (df['upper_wick'] + df['lower_wick']) / df['body'].replace(0, np.nan)
  // df['candle_range'] = df['high'] - df['low']
  // df['sweep_ratio'] = (df['upper_wick'] + df['lower_wick']) / df['candle_range'].replace(0, np.nan)
  const latest = enrichedEval[enrichedEval.length - 1];
  const wbr = latest.wbr;
  const sweepRatio = latest.sweepRatio;

  // 6. Volatility Cycle Detector
  // df['volatility'] = df['delta'].rolling(window=5).std()
  // avg_volatility = df['volatility'].mean()
  const volatilities = enrichedEval.map((c) => c.volatility);
  const validVols = volatilities.slice(4).filter((v) => !Number.isNaN(v));
  const avgVolatility = validVols.length > 0 ? validVols.reduce((a, b) => a + b, 0) / validVols.length : 0.0;
  const latestVol = latest.volatility;
  const volatilityCycleActive = avgVolatility > 0 && latestVol > 2 * avgVolatility;

  // 7. Modulo Grid Detection & Distance to Boundary
  // grid_size = detect_modulo_grid(df)
  // last_close = df['close'].iloc[-1]
  // distance_to_boundary = grid_size - (last_close % grid_size)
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

  // 8. Round Number Magnet Effect
  // nearest_round = round(last_close, -1)
  // distance_to_round = abs(last_close - nearest_round)
  const roundStep = lastClose < 5 ? 0.0010 : lastClose < 500 ? 1 : 10;
  const nearestRound = Number((Math.round(lastClose / roundStep) * roundStep).toFixed(5));
  const distanceToRound = Number(Math.abs(lastClose - nearestRound).toFixed(5));
  const roundMagnetActive = distanceToRound < 0.0005 || (lastClose >= 5 && distanceToRound < 0.05);

  // 9. Markov Chain State (last_3 deltas)
  // last_3 = df['delta'].tail(3).values
  const last3Deltas = validDeltas.slice(-3);
  const last3Signs = last3Deltas.map((d) => (d > 0 ? 'B' : d < 0 ? 'S' : 'D'));
  const markovPattern = last3Signs.length > 0 ? last3Signs.join('-') : 'NONE';
  const isThreeBulls = last3Deltas.length === 3 && last3Deltas.every((d) => d > 0);
  const isThreeBears = last3Deltas.length === 3 && last3Deltas.every((d) => d < 0);
  let markovStreak = 0;
  for (let i = validDeltas.length - 1; i >= 0; i--) {
    if (validDeltas[i] > 0 && markovStreak >= 0) markovStreak++;
    else if (validDeltas[i] < 0 && markovStreak <= 0) markovStreak--;
    else break;
  }

  // 10. Time-of-Day Volatility Window
  // current_hour = time.localtime().tm_hour
  const currentHour = new Date().getHours();
  const peakSessionActive = currentHour >= 7 && currentHour <= 21;

  // 11. Price Velocity & Velocity Surge
  // df['velocity'] = df['delta'].abs()
  // avg_velocity = df['velocity'].mean()
  const velocities = validDeltas.map((d) => Math.abs(d));
  const latestVelocity = velocities.length > 0 ? velocities[velocities.length - 1] : 0;
  const avgVelocity =
    velocities.length > 0 ? velocities.reduce((a, b) => a + b, 0) / velocities.length : 0;
  const velocitySurge = avgVelocity > 0 && latestVelocity > 1.5 * avgVelocity;

  // --- BLACK BOX DECODER ENGINE (Authoritative from updated Python script) ---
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

  // 12. Signal & Confidence Scoring
  let signal = blackBoxResult.rawSignal;
  let confidence = blackBoxResult.confidence;
  const prevDelta = validDeltas[validDeltas.length - 1] ?? 0;
  const rules: RuleTrigger[] = [];

  // Black Box Layer 1: Mean Reversion (Z-Score Extrema)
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
  if (lastClose >= liqHigh * 0.9998 && wickRatio > 0.55) {
    rules.push({
      ruleName: 'Layer 2: Liquidity Sweep (Buyer Trap)',
      active: true,
      direction: 'PUT',
      signalImpact: -1,
      confidenceImpact: 25,
      detail: `Sweep of prior 5-bar high (${liqHigh.toFixed(5)}) with wick ratio ${(wickRatio * 100).toFixed(0)}% > 55% -> PUT`,
    });
  } else if (lastClose <= liqLow * 1.0002 && wickRatio > 0.55) {
    rules.push({
      ruleName: 'Layer 2: Liquidity Sweep (Seller Trap)',
      active: true,
      direction: 'CALL',
      signalImpact: 1,
      confidenceImpact: 25,
      detail: `Sweep of prior 5-bar low (${liqLow.toFixed(5)}) with wick ratio ${(wickRatio * 100).toFixed(0)}% > 55% -> CALL`,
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

  // Black Box Layer 3: Momentum & Trend Continuation
  const lastBody = Math.abs(latest.close - latest.open);
  const lastRange = Math.max(0, latest.high - latest.low);
  const isBodyExpansion = lastRange > 0 && lastBody / lastRange > 0.75;
  if (-1.5 < zScore && zScore < 1.5 && isBodyExpansion) {
    if (lastClose > ema14) {
      rules.push({
        ruleName: 'Layer 3: Momentum & Trend Continuation',
        active: true,
        direction: 'CALL',
        signalImpact: 1,
        confidenceImpact: 15,
        detail: `Bullish body expansion (${((lastBody / lastRange) * 100).toFixed(0)}% > 75%) above EMA 14 (${ema14.toFixed(5)}) -> CALL`,
      });
    } else {
      rules.push({
        ruleName: 'Layer 3: Momentum & Trend Continuation',
        active: true,
        direction: 'PUT',
        signalImpact: -1,
        confidenceImpact: 15,
        detail: `Bearish body expansion (${((lastBody / lastRange) * 100).toFixed(0)}% > 75%) below EMA 14 (${ema14.toFixed(5)}) -> PUT`,
      });
    }
  } else {
    rules.push({
      ruleName: 'Layer 3: Momentum & Trend Continuation',
      active: false,
      direction: 'NEUTRAL',
      signalImpact: 0,
      confidenceImpact: 0,
      detail: `Z-Score: ${zScore >= 0 ? '+' : ''}${zScore.toFixed(2)}, Body/Range: ${lastRange > 0 ? ((lastBody / lastRange) * 100).toFixed(0) : 0}% vs 75%`,
    });
  }

  // Black Box Confidence Adjustments
  const atrThreshold = lastClose < 5 ? 0.00012 : 0.00012 * (lastClose / 1.0);
  if (atr14 > atrThreshold) {
    rules.push({
      ruleName: 'Confidence Filter: ATR Volatility Expansion',
      active: true,
      direction: signal > 0 ? 'CALL' : signal < 0 ? 'PUT' : 'NEUTRAL',
      signalImpact: 0,
      confidenceImpact: 5,
      detail: `ATR 14 (${atr14.toFixed(5)}) > ${atrThreshold.toFixed(5)} active volatility expansion (+5% conf)`,
    });
  } else {
    rules.push({
      ruleName: 'Confidence Filter: ATR Volatility Expansion',
      active: false,
      direction: 'NEUTRAL',
      signalImpact: 0,
      confidenceImpact: 0,
      detail: `ATR 14 (${atr14.toFixed(5)}) ≤ ${atrThreshold.toFixed(5)}`,
    });
  }

  if (Math.abs(zScore) > 3.0) {
    rules.push({
      ruleName: 'Confidence Filter: Extreme Z-Score Overextension',
      active: true,
      direction: zScore < 0 ? 'CALL' : 'PUT',
      signalImpact: 0,
      confidenceImpact: 10,
      detail: `|Z-Score| (${Math.abs(zScore).toFixed(2)}) > 3.00 statistical 3-sigma extreme (+10% conf)`,
    });
  } else {
    rules.push({
      ruleName: 'Confidence Filter: Extreme Z-Score Overextension',
      active: false,
      direction: 'NEUTRAL',
      signalImpact: 0,
      confidenceImpact: 0,
      detail: `|Z-Score| (${Math.abs(zScore).toFixed(2)}) ≤ 3.00`,
    });
  }

  // Rule 1: Liquidity Sweep (High Priority)
  // if df['sweep_ratio'].iloc[-1] > 0.6:
  //     if df['upper_wick'].iloc[-1] > df['lower_wick'].iloc[-1]:
  //         signal -= 1; confidence += 30
  //     else:
  //         signal += 1; confidence += 30
  if (sweepRatio > 0.6) {
    if (latest.upperWick > latest.lowerWick) {
      signal -= 1;
      confidence += 30;
      rules.push({
        ruleName: 'Rule 1: Liquidity Sweep (High Priority)',
        active: true,
        direction: 'PUT',
        signalImpact: -1,
        confidenceImpact: 30,
        detail: `Sweep ratio (${sweepRatio.toFixed(2)}) > 0.60 with upper wick rejection -> Bearish sweep reversal PUT`,
      });
    } else {
      signal += 1;
      confidence += 30;
      rules.push({
        ruleName: 'Rule 1: Liquidity Sweep (High Priority)',
        active: true,
        direction: 'CALL',
        signalImpact: 1,
        confidenceImpact: 30,
        detail: `Sweep ratio (${sweepRatio.toFixed(2)}) > 0.60 with lower wick rejection -> Bullish sweep reversal CALL`,
      });
    }
  } else {
    rules.push({
      ruleName: 'Rule 1: Liquidity Sweep (High Priority)',
      active: false,
      direction: 'NEUTRAL',
      signalImpact: 0,
      confidenceImpact: 0,
      detail: `Sweep ratio (${sweepRatio.toFixed(2)}) ≤ 0.60 (no liquidity sweep rejection)`,
    });
  }

  // Rule 2: Autocorrelation (Trend vs Reversion)
  // if autocorr < -0.30:
  //     if prev_delta > 0: signal -= 1; confidence += 20
  //     elif prev_delta < 0: signal += 1; confidence += 20
  // elif autocorr > 0.30:
  //     if prev_delta > 0: signal += 1; confidence += 15
  //     elif prev_delta < 0: signal -= 1; confidence += 15
  if (autocorr < -config.autocorrThreshold) {
    if (prevDelta > 0) {
      signal -= 1;
      confidence += 20;
      rules.push({
        ruleName: 'Rule 2: Autocorrelation (Mean Reversion)',
        active: true,
        direction: 'PUT',
        signalImpact: -1,
        confidenceImpact: 20,
        detail: `Autocorr (${autocorr.toFixed(2)}) < -${config.autocorrThreshold.toFixed(2)} with positive delta -> Mean-reversion PUT`,
      });
    } else if (prevDelta < 0) {
      signal += 1;
      confidence += 20;
      rules.push({
        ruleName: 'Rule 2: Autocorrelation (Mean Reversion)',
        active: true,
        direction: 'CALL',
        signalImpact: 1,
        confidenceImpact: 20,
        detail: `Autocorr (${autocorr.toFixed(2)}) < -${config.autocorrThreshold.toFixed(2)} with negative delta -> Mean-reversion CALL`,
      });
    } else {
      rules.push({
        ruleName: 'Rule 2: Autocorrelation (Mean Reversion)',
        active: false,
        direction: 'NEUTRAL',
        signalImpact: 0,
        confidenceImpact: 0,
        detail: 'Autocorr negative, but latest delta is 0',
      });
    }
  } else if (autocorr > config.autocorrThreshold) {
    if (prevDelta > 0) {
      signal += 1;
      confidence += 15;
      rules.push({
        ruleName: 'Rule 2: Autocorrelation (Trend Continuation)',
        active: true,
        direction: 'CALL',
        signalImpact: 1,
        confidenceImpact: 15,
        detail: `Autocorr (+${autocorr.toFixed(2)}) > +${config.autocorrThreshold.toFixed(2)} with positive delta -> Trend CALL`,
      });
    } else if (prevDelta < 0) {
      signal -= 1;
      confidence += 15;
      rules.push({
        ruleName: 'Rule 2: Autocorrelation (Trend Continuation)',
        active: true,
        direction: 'PUT',
        signalImpact: -1,
        confidenceImpact: 15,
        detail: `Autocorr (+${autocorr.toFixed(2)}) > +${config.autocorrThreshold.toFixed(2)} with negative delta -> Trend PUT`,
      });
    } else {
      rules.push({
        ruleName: 'Rule 2: Autocorrelation (Trend Continuation)',
        active: false,
        direction: 'NEUTRAL',
        signalImpact: 0,
        confidenceImpact: 0,
        detail: 'Autocorr positive, but latest delta is 0',
      });
    }
  } else {
    rules.push({
      ruleName: 'Rule 2: Autocorrelation Regime',
      active: false,
      direction: 'NEUTRAL',
      signalImpact: 0,
      confidenceImpact: 0,
      detail: `Autocorr (${autocorr >= 0 ? '+' : ''}${autocorr.toFixed(2)}) within neutral band`,
    });
  }

  // Rule 3: Crowd Bias (Contrarian)
  // if crowd_bias > 0.4: signal -= 1; confidence += 10
  // elif crowd_bias < -0.4: signal += 1; confidence += 10
  if (crowdBias > config.sentimentThreshold) {
    signal -= 1;
    confidence += 10;
    rules.push({
      ruleName: 'Rule 3: Crowd Bias (Contrarian Trap)',
      active: true,
      direction: 'PUT',
      signalImpact: -1,
      confidenceImpact: 10,
      detail: `Upper wick rejection trap (${crowdBias.toFixed(2)} > +${config.sentimentThreshold.toFixed(2)}) -> Contrarian PUT`,
    });
  } else if (crowdBias < -config.sentimentThreshold) {
    signal += 1;
    confidence += 10;
    rules.push({
      ruleName: 'Rule 3: Crowd Bias (Contrarian Trap)',
      active: true,
      direction: 'CALL',
      signalImpact: 1,
      confidenceImpact: 10,
      detail: `Lower wick rejection trap (${crowdBias.toFixed(2)} < -${config.sentimentThreshold.toFixed(2)}) -> Contrarian CALL`,
    });
  } else {
    rules.push({
      ruleName: 'Rule 3: Crowd Bias (Contrarian Trap)',
      active: false,
      direction: 'NEUTRAL',
      signalImpact: 0,
      confidenceImpact: 0,
      detail: `5-candle wick sentiment (${crowdBias >= 0 ? '+' : ''}${crowdBias.toFixed(2)}) within neutral band`,
    });
  }

  // Rule 4: Seed State Alignment
  // if seed_state > 0.4 and signal > 0: confidence += 10
  // elif seed_state < -0.4 and signal < 0: confidence += 10
  if (seedState > config.seedStateThreshold && signal > 0) {
    confidence += 10;
    rules.push({
      ruleName: 'Rule 4: Seed State Alignment',
      active: true,
      direction: 'CALL',
      signalImpact: 0,
      confidenceImpact: 10,
      detail: `Seed state (+${seedState.toFixed(2)}) confirms bullish signal (+10% confidence)`,
    });
  } else if (seedState < -config.seedStateThreshold && signal < 0) {
    confidence += 10;
    rules.push({
      ruleName: 'Rule 4: Seed State Alignment',
      active: true,
      direction: 'PUT',
      signalImpact: 0,
      confidenceImpact: 10,
      detail: `Seed state (${seedState.toFixed(2)}) confirms bearish signal (+10% confidence)`,
    });
  } else {
    rules.push({
      ruleName: 'Rule 4: Seed State Alignment',
      active: false,
      direction: 'NEUTRAL',
      signalImpact: 0,
      confidenceImpact: 0,
      detail: `Seed state (${seedState >= 0 ? '+' : ''}${seedState.toFixed(2)}) not aligned with directional signal`,
    });
  }

  // Rule 5: Modulo Grid Boundary
  // if distance_to_boundary < 0.1: confidence += 5
  if (distanceToBoundary < 0.1 || gridBoundaryAligned) {
    confidence += 5;
    rules.push({
      ruleName: 'Rule 5: Modulo Grid Boundary',
      active: true,
      direction: signal > 0 ? 'CALL' : signal < 0 ? 'PUT' : 'NEUTRAL',
      signalImpact: 0,
      confidenceImpact: 5,
      detail: `Distance to boundary (${distanceToBoundary.toFixed(2)}) < 0.1 on ${gridSize}-pip grid (+5% confidence)`,
    });
  } else {
    rules.push({
      ruleName: 'Rule 5: Modulo Grid Boundary',
      active: false,
      direction: 'NEUTRAL',
      signalImpact: 0,
      confidenceImpact: 0,
      detail: `Distance to boundary: ${distanceToBoundary.toFixed(2)} on ${gridSize}-pip grid (interior)`,
    });
  }

  // Rule 6: Round Number Magnet
  // if distance_to_round < 0.0005: confidence += 15
  if (distanceToRound < 0.0005 || roundMagnetActive) {
    confidence += 15;
    rules.push({
      ruleName: 'Rule 6: Round Number Magnet',
      active: true,
      direction: signal > 0 ? 'CALL' : signal < 0 ? 'PUT' : 'NEUTRAL',
      signalImpact: 0,
      confidenceImpact: 15,
      detail: `Distance to round level (${distanceToRound.toFixed(5)}) < 0.0005 near ${nearestRound.toFixed(5)} (+15% confidence)`,
    });
  } else {
    rules.push({
      ruleName: 'Rule 6: Round Number Magnet',
      active: false,
      direction: 'NEUTRAL',
      signalImpact: 0,
      confidenceImpact: 0,
      detail: `Distance to round level: ${distanceToRound.toFixed(5)} on nearest ${nearestRound.toFixed(5)} (neutral zone)`,
    });
  }

  // Rule 7: Volatility Cycle
  // if df['volatility'].iloc[-1] > 2 * avg_volatility: confidence += 10
  if (volatilityCycleActive) {
    confidence += 10;
    rules.push({
      ruleName: 'Rule 7: Volatility Cycle Detector',
      active: true,
      direction: signal > 0 ? 'CALL' : signal < 0 ? 'PUT' : 'NEUTRAL',
      signalImpact: 0,
      confidenceImpact: 10,
      detail: `Current volatility (${(latestVol * 10000).toFixed(2)}) > 2× avg (${(avgVolatility * 10000).toFixed(2)}) volatility expansion (+10% confidence)`,
    });
  } else {
    rules.push({
      ruleName: 'Rule 7: Volatility Cycle Detector',
      active: false,
      direction: 'NEUTRAL',
      signalImpact: 0,
      confidenceImpact: 0,
      detail: `Volatility: ${(latestVol * 10000).toFixed(2)} vs 2× avg: ${(2 * avgVolatility * 10000).toFixed(2)} (normal cycle)`,
    });
  }

  // Rule 8: Markov Chain State Detection
  // last_3 = df['delta'].tail(3).values
  if (isThreeBulls) {
    if (autocorr < -config.autocorrThreshold) {
      signal -= 1;
      confidence += 10;
      rules.push({
        ruleName: 'Rule 8: Markov Chain (Bull Exhaustion)',
        active: true,
        direction: 'PUT',
        signalImpact: -1,
        confidenceImpact: 10,
        detail: `Markov 3-Bull streak (B-B-B) in mean-reversion regime (${autocorr.toFixed(2)}) -> Overextension PUT reversal (+10% conf)`,
      });
    } else if (autocorr > config.autocorrThreshold) {
      signal += 1;
      confidence += 10;
      rules.push({
        ruleName: 'Rule 8: Markov Chain (Bull Trend Momentum)',
        active: true,
        direction: 'CALL',
        signalImpact: 1,
        confidenceImpact: 10,
        detail: `Markov 3-Bull streak (B-B-B) in trending regime (${autocorr.toFixed(2)}) -> Continuation CALL (+10% conf)`,
      });
    } else {
      confidence += 5;
      rules.push({
        ruleName: 'Rule 8: Markov Chain (Bull Persistence)',
        active: true,
        direction: 'CALL',
        signalImpact: 0,
        confidenceImpact: 5,
        detail: `Markov 3-Bull streak (B-B-B) in neutral regime -> Upward drift (+5% conf)`,
      });
    }
  } else if (isThreeBears) {
    if (autocorr < -config.autocorrThreshold) {
      signal += 1;
      confidence += 10;
      rules.push({
        ruleName: 'Rule 8: Markov Chain (Bear Exhaustion)',
        active: true,
        direction: 'CALL',
        signalImpact: 1,
        confidenceImpact: 10,
        detail: `Markov 3-Bear streak (S-S-S) in mean-reversion regime (${autocorr.toFixed(2)}) -> Overextension CALL reversal (+10% conf)`,
      });
    } else if (autocorr > config.autocorrThreshold) {
      signal -= 1;
      confidence += 10;
      rules.push({
        ruleName: 'Rule 8: Markov Chain (Bear Trend Momentum)',
        active: true,
        direction: 'PUT',
        signalImpact: -1,
        confidenceImpact: 10,
        detail: `Markov 3-Bear streak (S-S-S) in trending regime (${autocorr.toFixed(2)}) -> Continuation PUT (+10% conf)`,
      });
    } else {
      confidence += 5;
      rules.push({
        ruleName: 'Rule 8: Markov Chain (Bear Persistence)',
        active: true,
        direction: 'PUT',
        signalImpact: 0,
        confidenceImpact: 5,
        detail: `Markov 3-Bear streak (S-S-S) in neutral regime -> Downward drift (+5% conf)`,
      });
    }
  } else {
    rules.push({
      ruleName: 'Rule 8: Markov Chain State Detection',
      active: false,
      direction: 'NEUTRAL',
      signalImpact: 0,
      confidenceImpact: 0,
      detail: `Markov sequence: [${markovPattern}] (Streak: ${markovStreak > 0 ? '+' + markovStreak : markovStreak}) - no 3-bar monotonic run`,
    });
  }

  // Rule 9: Price Velocity Surge
  // df['velocity'] = df['delta'].abs()
  // if latest_velocity > 1.5 * avg_velocity: confidence += 10
  if (velocitySurge) {
    confidence += 10;
    rules.push({
      ruleName: 'Rule 9: Price Velocity Surge',
      active: true,
      direction: prevDelta > 0 ? 'CALL' : prevDelta < 0 ? 'PUT' : 'NEUTRAL',
      signalImpact: 0,
      confidenceImpact: 10,
      detail: `Velocity (${(latestVelocity * 10000).toFixed(2)}) > 1.5× avg (${(avgVelocity * 10000).toFixed(2)}) -> Algorithmic acceleration detected (+10% conf)`,
    });
  } else {
    rules.push({
      ruleName: 'Rule 9: Price Velocity Surge',
      active: false,
      direction: 'NEUTRAL',
      signalImpact: 0,
      confidenceImpact: 0,
      detail: `Velocity: ${(latestVelocity * 10000).toFixed(2)} vs 1.5× avg: ${(1.5 * avgVelocity * 10000).toFixed(2)} (normal displacement)`,
    });
  }

  // Rule 10: Time-of-Day Volatility Window
  // current_hour = time.localtime().tm_hour
  // Peak session: 07:00 - 21:00 UTC/Broker time -> confidence += 5
  if (peakSessionActive) {
    confidence += 5;
    rules.push({
      ruleName: 'Rule 10: Time-of-Day Volatility Window',
      active: true,
      direction: signal > 0 ? 'CALL' : signal < 0 ? 'PUT' : 'NEUTRAL',
      signalImpact: 0,
      confidenceImpact: 5,
      detail: `Current hour (${currentHour.toString().padStart(2, '0')}:00) is inside peak OTC liquidity window (07:00-21:00) (+5% conf)`,
    });
  } else {
    rules.push({
      ruleName: 'Rule 10: Time-of-Day Volatility Window',
      active: false,
      direction: 'NEUTRAL',
      signalImpact: 0,
      confidenceImpact: 0,
      detail: `Current hour (${currentHour.toString().padStart(2, '0')}:00) is outside peak OTC window (off-peak liquidity)`,
    });
  }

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
