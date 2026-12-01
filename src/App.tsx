import React, { useEffect, useRef, useState, useMemo } from 'react';
import {
  Volume2,
  VolumeX,
  Download,
  RefreshCw,
  Play,
  Pause,
  Sliders,
  Sun,
  Moon,
  ArrowUpRight,
  ArrowDownRight,
  Minus,
} from 'lucide-react';
import {
  Candle,
  AnalysisConfig,
  DEFAULT_ANALYSIS_CONFIG,
  analyzeMarket,
} from './engine/quantexMath';
import { playSignalSound } from './engine/soundAlert';
import { CandlestickChart } from './components/CandlestickChart';

interface SignalLogEntry {
  id: string;
  candleTimestamp: number;
  triggeredAt: string;
  symbol: string;
  prediction: 'CALL' | 'PUT';
  confidence: number;
  entryPrice: number;
  closePrice?: number;
  outcome?: 'WIN' | 'LOSS' | 'TIE' | 'PENDING';
  zScore?: number;
  atr14?: number;
  ema14?: number;
  wickRatio?: number;
  reasons?: string[];
  highConfluence?: boolean;
  autocorr: number;
  crowdBias: number;
  sentiment: number;
  seedState: number;
  wbr: number;
  sweepRatio: number;
  volatility: number;
  velocity?: number;
  avgVelocity?: number;
  markovPattern?: string;
  gridSize: number;
  distanceToBoundary: number;
  distanceToRound: number;
}

const OTC_PAIRS = [
  { symbol: 'EURUSD_otc', label: 'EUR/USD OTC', payout: '92%' },
  { symbol: 'GBPUSD_otc', label: 'GBP/USD OTC', payout: '91%' },
  { symbol: 'USDJPY_otc', label: 'USD/JPY OTC', payout: '90%' },
  { symbol: 'AUDCAD_otc', label: 'AUD/CAD OTC', payout: '89%' },
  { symbol: 'USDINR_otc', label: 'USD/INR OTC', payout: '93%' },
  { symbol: 'USDBRL_otc', label: 'USD/BRL OTC', payout: '92%' },
  { symbol: 'EURGBP_otc', label: 'EUR/GBP OTC', payout: '88%' },
  { symbol: 'NZDUSD_otc', label: 'NZD/USD OTC', payout: '89%' },
];

const TIMEFRAMES = [
  { label: 'S15 (15s)', seconds: 15, tf: 'S15' },
  { label: 'S30 (30s)', seconds: 30, tf: 'S30' },
  { label: 'M1 (60s)', seconds: 60, tf: 'M1' },
  { label: 'M5 (300s)', seconds: 300, tf: 'M5' },
];

export default function App() {
  const [darkMode, setDarkMode] = useState<boolean>(true);
  const [activeTab, setActiveTab] = useState<'analyzer' | 'signals' | 'ledger' | 'rules'>('analyzer');
  const [symbol, setSymbol] = useState<string>('EURUSD_otc');
  const [periodSeconds, setPeriodSeconds] = useState<number>(60);
  const [feedMode, setFeedMode] = useState<'poll_2s' | 'sse_stream'>('sse_stream');
  const [isStreaming, setIsStreaming] = useState<boolean>(true);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(true);
  const [streamSource, setStreamSource] = useState<string>('Connecting...');
  const [tickCount, setTickCount] = useState<number>(0);
  const [latestRawJson, setLatestRawJson] = useState<string>('');
  const [streamLogs, setStreamLogs] = useState<string[]>([]);
  const [lastAnalysisTimeStr, setLastAnalysisTimeStr] = useState<string>('On Startup');
  const [currentTimeStr, setCurrentTimeStr] = useState<string>(() =>
    new Date().toLocaleTimeString([], { hour12: false })
  );
  const [secondsRemaining, setSecondsRemaining] = useState<number>(60);

  // State matching Python script
  const [candles, setCandles] = useState<Candle[]>([]);
  const [currentCandle, setCurrentCandle] = useState<Candle | null>(null);
  const [signalLogs, setSignalLogs] = useState<SignalLogEntry[]>([]);
  const [ledgerFilter, setLedgerFilter] = useState<'all' | 'bull' | 'bear' | 'trap'>('all');
  const [config, setConfig] = useState<AnalysisConfig>(DEFAULT_ANALYSIS_CONFIG);
  const [showConfigModal, setShowConfigModal] = useState<boolean>(false);

  const candlesRef = useRef<Candle[]>([]);
  const currentCandleRef = useRef<Candle | null>(null);
  const lastCandleAnalysisTimeRef = useRef<number>(0);
  const loggedSignalIdsRef = useRef<Set<string>>(new Set());
  const soundEnabledRef = useRef<boolean>(soundEnabled);
  const configRef = useRef<AnalysisConfig>(config);
  const symbolRef = useRef<string>(symbol);
  const periodRef = useRef<number>(periodSeconds);

  useEffect(() => {
    soundEnabledRef.current = soundEnabled;
  }, [soundEnabled]);

  useEffect(() => {
    configRef.current = config;
  }, [config]);

  useEffect(() => {
    symbolRef.current = symbol;
  }, [symbol]);

  useEffect(() => {
    periodRef.current = periodSeconds;
  }, [periodSeconds]);

  // Keep dark mode synced on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [darkMode]);

  // 1-second clock for time and M1 bar countdown
  useEffect(() => {
    const timer = setInterval(() => {
      const now = new Date();
      setCurrentTimeStr(now.toLocaleTimeString([], { hour12: false }));
      const epochSec = Math.floor(now.getTime() / 1000);
      const rem = periodRef.current - (epochSec % periodRef.current);
      setSecondsRemaining(rem);
    }, 500);
    return () => clearInterval(timer);
  }, []);

  // Evaluate closed candles (analyze_market() in updated Python script) and trigger audio / signal logs
  const runCandleCloseAnalysis = (closedCandle: Candle) => {
    const pSec = periodRef.current;
    const nowSec = Date.now() / 1000;

    // Enforce: if time.time() - last_candle_analysis_time >= PERIOD (or initial analysis)
    if (
      configRef.current.closedCandlesOnly &&
      lastCandleAnalysisTimeRef.current > 0 &&
      nowSec - lastCandleAnalysisTimeRef.current < pSec * 0.85
    ) {
      return;
    }

    lastCandleAnalysisTimeRef.current = nowSec;
    setLastAnalysisTimeStr(new Date().toLocaleTimeString([], { hour12: false }));

    const result = analyzeMarket(candlesRef.current, currentCandleRef.current, configRef.current);

    if (
      result.ready &&
      result.prediction !== 'NO TRADE' &&
      result.confidence >= configRef.current.soundAlertConfidence
    ) {
      if (soundEnabledRef.current) {
        playSignalSound(result.prediction, result.confidence, false);
      }

      const sigId = `${symbolRef.current}-${closedCandle.timestamp}`;
      if (loggedSignalIdsRef.current.has(sigId)) {
        return;
      }
      loggedSignalIdsRef.current.add(sigId);

      const newEntry: SignalLogEntry = {
        id: sigId,
        candleTimestamp: closedCandle.timestamp + pSec,
        triggeredAt: new Date().toLocaleTimeString([], { hour12: false }),
        symbol: symbolRef.current,
        prediction: result.prediction as 'CALL' | 'PUT',
        confidence: result.confidence,
        entryPrice: closedCandle.close,
        outcome: 'PENDING',
        zScore: result.zScore,
        atr14: result.atr14,
        ema14: result.ema14,
        wickRatio: result.wickRatio,
        reasons: result.reasons,
        highConfluence: result.highConfluence,
        autocorr: result.autocorr,
        crowdBias: result.crowdBias,
        sentiment: result.recentSentiment,
        seedState: result.seedState,
        wbr: result.wbr,
        sweepRatio: result.sweepRatio,
        volatility: result.volatility,
        velocity: result.velocity,
        avgVelocity: result.avgVelocity,
        markovPattern: result.markovPattern,
        gridSize: result.gridSize,
        distanceToBoundary: result.distanceToBoundary,
        distanceToRound: result.distanceToRound,
      };
      setSignalLogs((prev) => [newEntry, ...prev.filter((item) => item.id !== sigId)].slice(0, 60));
    }
  };

  // Resolve pending signals when the subsequent candle closes
  const resolveClosedCandleSignals = (closedCandle: Candle) => {
    setSignalLogs((prevLogs) =>
      prevLogs.map((entry) => {
        if (entry.outcome === 'PENDING' && closedCandle.timestamp >= entry.candleTimestamp) {
          const diff = closedCandle.close - entry.entryPrice;
          let outcome: 'WIN' | 'LOSS' | 'TIE' = 'TIE';
          if (diff > 0) outcome = entry.prediction === 'CALL' ? 'WIN' : 'LOSS';
          if (diff < 0) outcome = entry.prediction === 'PUT' ? 'WIN' : 'LOSS';
          return {
            ...entry,
            closePrice: closedCandle.close,
            outcome,
          };
        }
        return entry;
      })
    );
  };

  // Process a fetched latest candle (from limit=1 2-second polling)
  const processPolledCandle = (polled: Candle) => {
    const active = currentCandleRef.current;
    if (active === null) {
      const lastHist = candlesRef.current[candlesRef.current.length - 1];
      if (lastHist && lastHist.timestamp === polled.timestamp) {
        const poppedHistory = candlesRef.current.slice(0, -1);
        candlesRef.current = poppedHistory;
        setCandles(poppedHistory);
      }
      currentCandleRef.current = polled;
      setCurrentCandle(polled);
    } else if (active.timestamp === polled.timestamp) {
      const merged: Candle = {
        timestamp: active.timestamp,
        open: active.open,
        high: Math.max(active.high, polled.high, polled.close),
        low: Math.min(active.low, polled.low, polled.close),
        close: polled.close,
      };
      currentCandleRef.current = merged;
      setCurrentCandle(merged);
      if (!configRef.current.closedCandlesOnly) {
        runCandleCloseAnalysis(merged);
      }
    } else if (polled.timestamp > active.timestamp) {
      // Old candle closed! Append to candles history and run analyze_market() on closed candles
      const closedCandle = { ...active };
      const filteredHistory = candlesRef.current.filter((c) => c.timestamp !== closedCandle.timestamp);
      const updatedHistory = [...filteredHistory, closedCandle];
      if (updatedHistory.length > 100) {
        updatedHistory.shift();
      }
      candlesRef.current = updatedHistory;
      setCandles(updatedHistory);

      resolveClosedCandleSignals(closedCandle);
      currentCandleRef.current = polled;
      setCurrentCandle(polled);

      // Analyze ONLY on candle close (every 60 seconds)
      runCandleCloseAnalysis(closedCandle);
    }
  };

  // Exact replica of process_tick(price, tick_time) from the updated Python script
  const processIncomingTick = (price: number, tickTime: number) => {
    const pSec = periodRef.current;
    const candleTime = Math.floor(tickTime / pSec) * pSec;
    const active = currentCandleRef.current;

    if (active === null) {
      const lastHist = candlesRef.current[candlesRef.current.length - 1];
      if (lastHist && lastHist.timestamp === candleTime) {
        const poppedHistory = candlesRef.current.slice(0, -1);
        candlesRef.current = poppedHistory;
        setCandles(poppedHistory);
        const mergedCandle: Candle = {
          timestamp: candleTime,
          open: lastHist.open,
          high: Math.max(lastHist.high, price),
          low: Math.min(lastHist.low, price),
          close: price,
        };
        currentCandleRef.current = mergedCandle;
        setCurrentCandle(mergedCandle);
      } else {
        const nextCandle: Candle = {
          timestamp: candleTime,
          open: price,
          high: price,
          low: price,
          close: price,
        };
        currentCandleRef.current = nextCandle;
        setCurrentCandle(nextCandle);
      }
    } else if (active.timestamp === candleTime) {
      const updatedCandle: Candle = {
        ...active,
        high: Math.max(active.high, price),
        low: Math.min(active.low, price),
        close: price,
      };
      currentCandleRef.current = updatedCandle;
      setCurrentCandle(updatedCandle);
      if (!configRef.current.closedCandlesOnly) {
        runCandleCloseAnalysis(updatedCandle);
      }
    } else if (candleTime > active.timestamp) {
      // New candle started, close the old one
      const closedCandle = { ...active };
      const filteredHistory = candlesRef.current.filter((c) => c.timestamp !== closedCandle.timestamp);
      const updatedHistory = [...filteredHistory, closedCandle];
      if (updatedHistory.length > 100) {
        updatedHistory.shift();
      }
      candlesRef.current = updatedHistory;
      setCandles(updatedHistory);

      resolveClosedCandleSignals(closedCandle);

      // Start new candle
      const freshCandle: Candle = {
        timestamp: candleTime,
        open: price,
        high: price,
        low: price,
        close: price,
      };
      currentCandleRef.current = freshCandle;
      setCurrentCandle(freshCandle);

      // Analyze ONLY on candle close (every 60 seconds)
      runCandleCloseAnalysis(closedCandle);
    }
  };

  // Load initial 30 historical candles, then run either SSE stream or 2-second REST polling
  useEffect(() => {
    let eventSource: EventSource | null = null;
    let pollInterval: ReturnType<typeof setInterval> | null = null;
    let cancelled = false;

    const tfObj = TIMEFRAMES.find((t) => t.seconds === periodSeconds) || TIMEFRAMES[2];
    lastCandleAnalysisTimeRef.current = 0;

    async function loadHistoryAndStartFeed() {
      setStreamSource('Fetching M1 history...');
      setStreamLogs([`[INFO] Fetching ${tfObj.tf} history for ${symbol}...`]);
      try {
        const res = await fetch(
          `/api/candles?broker=quotex&pair=${encodeURIComponent(symbol)}&tf=${tfObj.tf}&limit=50`
        );
        if (res.ok && !cancelled) {
          const data = await res.json();
          const loaded: Candle[] = Array.isArray(data.candles) ? data.candles : [];
          if (loaded.length > 0) {
            const uniqueMap = new Map<number, Candle>();
            for (const c of loaded) {
              uniqueMap.set(c.timestamp, c);
            }
            const deduped = Array.from(uniqueMap.values()).sort((a, b) => a.timestamp - b.timestamp);
            candlesRef.current = deduped;
            currentCandleRef.current = null;
            setCandles(deduped);
            setCurrentCandle(null);
            setStreamLogs((prev) => [
              ...prev,
              `[SUCCESS] Loaded ${deduped.length} historical candles.`,
            ]);

            // Run initial evaluation on the 30 loaded closed candles
            runCandleCloseAnalysis(deduped[deduped.length - 1]);
            // Reset timer so the first live candle rollover is also allowed to analyze
            lastCandleAnalysisTimeRef.current = 0;
          }
          if (data.rawPayload) {
            setLatestRawJson(JSON.stringify(data.rawPayload));
          }
          setStreamSource(
            data.source === 'quantex_live'
              ? `Quantex Live (${feedMode === 'sse_stream' ? 'SSE' : '2s Poll'})`
              : `Quantex OTC (${feedMode === 'sse_stream' ? 'SSE' : '2s Poll'})`
          );
        }
      } catch (err) {
        if (!cancelled) {
          setStreamSource('Reconnecting...');
          setStreamLogs((prev) => [
            ...prev,
            `[WARNING] History fetch skipped: ${String(err)}. Building from live stream...`,
          ]);
        }
      }

      if (cancelled || !isStreaming) return;

      if (feedMode === 'poll_2s') {
        setStreamLogs((prev) => [...prev, `Fetching latest candle every 2 seconds...`]);
        const fetchLatestCandle = async () => {
          if (cancelled) return;
          try {
            const pollRes = await fetch(
              `/api/candles?broker=quotex&pair=${encodeURIComponent(symbol)}&tf=${tfObj.tf}&limit=1`
            );
            if (!pollRes.ok || cancelled) return;
            const payload = await pollRes.json();
            if (payload.rawPayload) {
              setLatestRawJson(JSON.stringify(payload.rawPayload));
            }
            setStreamSource(
              payload.source === 'quantex_live'
                ? 'Quantex API (2s Poll · limit=1)'
                : 'Quantex OTC (2s Poll · limit=1)'
            );
            const arr: Candle[] = Array.isArray(payload.candles) ? payload.candles : [];
            if (arr.length > 0) {
              setTickCount((c) => c + 1);
              processPolledCandle(arr[arr.length - 1]);
            }
          } catch {
            if (!cancelled) {
              setStreamSource('Poll retry in 2s...');
            }
          }
        };

        fetchLatestCandle();
        pollInterval = setInterval(fetchLatestCandle, 2000);
      } else {
        setStreamLogs((prev) => [...prev, `[CONNECTING] Connecting to Quantex SSE stream...`]);
        eventSource = new EventSource(`/api/stream/ticks?pairs=${encodeURIComponent(symbol)}`);

        eventSource.onmessage = (event) => {
          if (cancelled) return;
          try {
            const payload = JSON.parse(event.data);
            if (payload.type === 'status') {
              setStreamSource(
                payload.source === 'quantex_live' ? 'Quantex Live SSE' : 'Quantex OTC SSE'
              );
              setStreamLogs((prev) =>
                prev.includes('[CONNECTED] Receiving live ticks...')
                  ? prev
                  : [...prev, '[CONNECTED] Receiving live ticks...']
              );
              return;
            }

            const price = Number(payload.price);
            const tickTime = Number(payload.timestamp || Date.now() / 1000);
            if (!price || price <= 0) return;

            setLatestRawJson(JSON.stringify({ price, timestamp: Number(tickTime.toFixed(2)), pair: symbol }));
            setTickCount((c) => c + 1);
            processIncomingTick(price, tickTime);
          } catch {
            // Ignore malformed frame
          }
        };

        eventSource.onerror = () => {
          if (!cancelled) {
            setStreamSource('SSE Reconnecting in 3s...');
            setStreamLogs((prev) => [
              ...prev.slice(-4),
              '[RECONNECTING] Connection dropped. Retrying in 3s...',
            ]);
          }
        };
      }
    }

    loadHistoryAndStartFeed();

    return () => {
      cancelled = true;
      if (pollInterval) {
        clearInterval(pollInterval);
      }
      if (eventSource) {
        eventSource.close();
      }
    };
  }, [symbol, periodSeconds, feedMode, isStreaming]);

  // Memoized market analysis (uses closed candles only when config.closedCandlesOnly is true)
  const analysis = useMemo(() => {
    return analyzeMarket(candles, currentCandle, config);
  }, [candles, currentCandle, config]);

  // Export CSV matching DATA_FILE = "quotex_otc_data.csv"
  const handleDownloadCsv = () => {
    const rows = analysis.enrichedCandles;
    if (rows.length === 0) return;

    const headers = [
      'timestamp',
      'iso_time',
      'open',
      'high',
      'low',
      'close',
      'delta',
      'upper_wick',
      'lower_wick',
      'body',
      'candle_range',
      'wbr',
      'sweep_ratio',
      'volatility',
      'velocity',
      'crowd_sentiment',
    ];
    const csvLines = [
      headers.join(','),
      ...rows.map((r) =>
        [
          r.timestamp,
          new Date(r.timestamp * 1000).toISOString(),
          r.open.toFixed(5),
          r.high.toFixed(5),
          r.low.toFixed(5),
          r.close.toFixed(5),
          r.delta.toFixed(5),
          r.upperWick.toFixed(5),
          r.lowerWick.toFixed(5),
          r.body.toFixed(5),
          r.candleRange.toFixed(5),
          r.wbr.toFixed(2),
          r.sweepRatio.toFixed(2),
          r.volatility.toFixed(6),
          r.velocity.toFixed(5),
          r.crowdSentiment,
        ].join(',')
      ),
    ];

    const blob = new Blob([csvLines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `quotex_otc_data_${symbol.toLowerCase()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Filtered ledger rows
  const filteredCandles = useMemo(() => {
    const reversed = [...analysis.enrichedCandles].reverse();
    if (ledgerFilter === 'bull') return reversed.filter((c) => c.close >= c.open);
    if (ledgerFilter === 'bear') return reversed.filter((c) => c.close < c.open);
    if (ledgerFilter === 'trap') return reversed.filter((c) => c.crowdSentiment !== 0);
    return reversed;
  }, [analysis.enrichedCandles, ledgerFilter]);

  // Win rate statistics from logged signals
  const signalStats = useMemo(() => {
    const resolved = signalLogs.filter((s) => s.outcome === 'WIN' || s.outcome === 'LOSS');
    const wins = resolved.filter((s) => s.outcome === 'WIN').length;
    const winRate = resolved.length > 0 ? Math.round((wins / resolved.length) * 100) : 0;
    return { total: signalLogs.length, resolved: resolved.length, wins, winRate };
  }, [signalLogs]);

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 transition-colors">
      {/* Top Bar Contract: Zone 1 (Brand) — Zone 2 (4 Nav Links) — Zone 3 (1 Primary Action) */}
      <header className="flex items-center justify-between gap-8 px-6 py-3.5 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
        <a
          href="#analyzer"
          onClick={(e) => {
            e.preventDefault();
            setActiveTab('analyzer');
          }}
          className="text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0"
        >
          Quantex OTC Analyzer
        </a>

        <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600 dark:text-slate-400">
          <button
            onClick={() => setActiveTab('analyzer')}
            className={`hover:text-slate-900 dark:hover:text-slate-100 transition-colors whitespace-nowrap shrink-0 py-1 border-b-2 cursor-pointer ${
              activeTab === 'analyzer'
                ? 'border-slate-900 dark:border-slate-100 text-slate-900 dark:text-slate-100 font-semibold'
                : 'border-transparent'
            }`}
          >
            Live Analyzer
          </button>
          <button
            onClick={() => setActiveTab('signals')}
            className={`hover:text-slate-900 dark:hover:text-slate-100 transition-colors whitespace-nowrap shrink-0 py-1 border-b-2 cursor-pointer ${
              activeTab === 'signals'
                ? 'border-slate-900 dark:border-slate-100 text-slate-900 dark:text-slate-100 font-semibold'
                : 'border-transparent'
            }`}
          >
            Signal Log ({signalLogs.length})
          </button>
          <button
            onClick={() => setActiveTab('ledger')}
            className={`hover:text-slate-900 dark:hover:text-slate-100 transition-colors whitespace-nowrap shrink-0 py-1 border-b-2 cursor-pointer ${
              activeTab === 'ledger'
                ? 'border-slate-900 dark:border-slate-100 text-slate-900 dark:text-slate-100 font-semibold'
                : 'border-transparent'
            }`}
          >
            Candle Ledger ({analysis.candleCount})
          </button>
          <button
            onClick={() => setActiveTab('rules')}
            className={`hover:text-slate-900 dark:hover:text-slate-100 transition-colors whitespace-nowrap shrink-0 py-1 border-b-2 cursor-pointer ${
              activeTab === 'rules'
                ? 'border-slate-900 dark:border-slate-100 text-slate-900 dark:text-slate-100 font-semibold'
                : 'border-transparent'
            }`}
          >
            Algorithm Matrix
          </button>
        </nav>

        <div className="flex items-center gap-3 shrink-0">
          <button
            onClick={handleDownloadCsv}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-slate-900 dark:bg-emerald-600 rounded-lg hover:bg-slate-800 dark:hover:bg-emerald-500 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Download CSV
          </button>
        </div>
      </header>

      {/* Workspace Control Strip (Below the Header) */}
      <div className="border-b border-slate-200 dark:border-slate-800 bg-slate-100/70 dark:bg-slate-900/50 px-6 py-2.5">
        <div className="max-w-[1400px] mx-auto flex flex-wrap items-center justify-between gap-4">
          {/* Pair Selector, Timeframe & Feed Mode */}
          <div className="flex flex-wrap items-center gap-3">
            <label className="text-xs font-medium text-slate-500 dark:text-slate-400">
              OTC Asset
            </label>
            <select
              value={symbol}
              onChange={(e) => setSymbol(e.target.value)}
              className="px-3 py-1.5 text-xs font-semibold bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            >
              {OTC_PAIRS.map((p) => (
                <option key={p.symbol} value={p.symbol}>
                  {p.label} ({p.payout})
                </option>
              ))}
            </select>

            <div className="flex items-center gap-1 p-0.5 bg-slate-200/80 dark:bg-slate-800 rounded-md">
              {TIMEFRAMES.map((tf) => (
                <button
                  key={tf.tf}
                  onClick={() => setPeriodSeconds(tf.seconds)}
                  className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    periodSeconds === tf.seconds
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {tf.label}
                </button>
              ))}
            </div>

            {/* Evaluation Mode: Closed Candles Only (every 60s) vs Live Running Tick */}
            <div className="flex items-center gap-1 p-0.5 bg-slate-200/80 dark:bg-slate-800 rounded-md">
              <button
                onClick={() => setConfig((c) => ({ ...c, closedCandlesOnly: true }))}
                className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  config.closedCandlesOnly
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
                title="Analyze ONLY on closed candles (every 60s)"
              >
                Closed Candles Only
              </button>
              <button
                onClick={() => setConfig((c) => ({ ...c, closedCandlesOnly: false }))}
                className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  !config.closedCandlesOnly
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
                title="Include running candle in live analysis"
              >
                Live Tick Eval
              </button>
            </div>

            {/* Feed Mode Selector: SSE Stream vs 2s REST Polling (limit=1) */}
            <div className="flex items-center gap-1 p-0.5 bg-slate-200/80 dark:bg-slate-800 rounded-md">
              <button
                onClick={() => setFeedMode('sse_stream')}
                className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  feedMode === 'sse_stream'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                SSE Stream
              </button>
              <button
                onClick={() => setFeedMode('poll_2s')}
                className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  feedMode === 'poll_2s'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                2s Poll (limit=1)
              </button>
            </div>
          </div>

          {/* Interactive Stream, Audio & Parameter Controls */}
          <div className="flex items-center gap-2">
            <button
              onClick={() => setIsStreaming((s) => !s)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 rounded-md hover:bg-slate-50 dark:hover:bg-slate-700/80 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {isStreaming ? (
                <>
                  <Pause className="w-3.5 h-3.5 text-amber-500" />
                  Pause
                </>
              ) : (
                <>
                  <Play className="w-3.5 h-3.5 text-emerald-500" />
                  Resume
                </>
              )}
            </button>

            <button
              onClick={() => setSoundEnabled((s) => !s)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 rounded-md hover:bg-slate-50 dark:hover:bg-slate-700/80 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              title="Toggle 1200Hz CALL / 500Hz PUT Audio Beep Alerts"
            >
              {soundEnabled ? (
                <>
                  <Volume2 className="w-3.5 h-3.5 text-emerald-500" />
                  Audio: On
                </>
              ) : (
                <>
                  <VolumeX className="w-3.5 h-3.5 text-slate-400" />
                  Audio: Muted
                </>
              )}
            </button>

            <button
              onClick={() => playSignalSound('CALL', 80, true)}
              className="px-2.5 py-1.5 text-xs font-mono font-medium border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 rounded-md hover:bg-slate-50 dark:hover:bg-slate-700/80 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              title="Test 1200Hz CALL Beep"
            >
              Test 1200Hz
            </button>

            <button
              onClick={() => setShowConfigModal((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 rounded-md hover:bg-slate-50 dark:hover:bg-slate-700/80 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Sliders className="w-3.5 h-3.5" />
              Thresholds
            </button>

            <button
              onClick={() => setDarkMode((d) => !d)}
              className="p-1.5 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 rounded-md hover:bg-slate-50 dark:hover:bg-slate-700/80 transition-colors cursor-pointer"
              aria-label="Toggle Light/Dark Theme"
            >
              {darkMode ? <Sun className="w-3.5 h-3.5 text-amber-400" /> : <Moon className="w-3.5 h-3.5 text-slate-700" />}
            </button>
          </div>
        </div>
      </div>

      {/* Collapsible Threshold Tuning Drawer */}
      {showConfigModal && (
        <div className="border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-6 py-4">
          <div className="max-w-[1400px] mx-auto flex flex-wrap items-center justify-between gap-6">
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-6 flex-1">
              <div>
                <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                  Autocorrelation Threshold (±{config.autocorrThreshold.toFixed(2)})
                </label>
                <input
                  type="range"
                  min="0.10"
                  max="0.60"
                  step="0.05"
                  value={config.autocorrThreshold}
                  onChange={(e) =>
                    setConfig((c) => ({ ...c, autocorrThreshold: parseFloat(e.target.value) }))
                  }
                  className="w-full accent-emerald-600"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                  Crowd Sentiment Trap (±{config.sentimentThreshold.toFixed(2)})
                </label>
                <input
                  type="range"
                  min="0.15"
                  max="0.80"
                  step="0.05"
                  value={config.sentimentThreshold}
                  onChange={(e) =>
                    setConfig((c) => ({ ...c, sentimentThreshold: parseFloat(e.target.value) }))
                  }
                  className="w-full accent-emerald-600"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                  Seed State Momentum (±{config.seedStateThreshold.toFixed(2)})
                </label>
                <input
                  type="range"
                  min="0.15"
                  max="0.80"
                  step="0.05"
                  value={config.seedStateThreshold}
                  onChange={(e) =>
                    setConfig((c) => ({ ...c, seedStateThreshold: parseFloat(e.target.value) }))
                  }
                  className="w-full accent-emerald-600"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                  Audio Alert Min Confidence ({config.soundAlertConfidence}%)
                </label>
                <input
                  type="range"
                  min="55"
                  max="90"
                  step="5"
                  value={config.soundAlertConfidence}
                  onChange={(e) =>
                    setConfig((c) => ({ ...c, soundAlertConfidence: parseInt(e.target.value, 10) }))
                  }
                  className="w-full accent-emerald-600"
                />
              </div>
            </div>

            <button
              onClick={() => setConfig(DEFAULT_ANALYSIS_CONFIG)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap shrink-0"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Reset Defaults
            </button>
          </div>
        </div>
      )}

      {/* Main Content Container */}
      <main className="max-w-[1400px] mx-auto px-6 py-6 space-y-6">
        {/* Top Quantitative Metric Strip (10 Columns with Black Box Decoder Metrics) */}
        <section className="grid grid-cols-2 sm:grid-cols-5 lg:grid-cols-10 gap-2.5">
          {/* Last Close & Running Price */}
          <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 rounded-lg p-3">
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              {config.closedCandlesOnly ? 'Last Closed' : 'Live Price'}
            </div>
            <div className="mt-0.5 text-base font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {analysis.latestCandle ? analysis.latestCandle.close.toFixed(5) : '—'}
            </div>
            <div className="mt-0.5 text-[10.5px] text-slate-500 dark:text-slate-400 font-mono tabular-nums truncate">
              Live: {analysis.liveCandle ? analysis.liveCandle.close.toFixed(5) : '—'}
            </div>
          </div>

          {/* Z-Score (Layer 1 Central Extrema) */}
          <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 rounded-lg p-3">
            <div className="text-[11px] text-slate-500 dark:text-slate-400">Z-Score (Mean Dist)</div>
            <div
              className={`mt-0.5 text-base font-bold font-mono tabular-nums ${
                analysis.zScore > 2.5
                  ? 'text-rose-600 dark:text-rose-400 font-extrabold'
                  : analysis.zScore < -2.5
                  ? 'text-emerald-600 dark:text-emerald-400 font-extrabold'
                  : 'text-slate-900 dark:text-slate-100'
              }`}
            >
              {analysis.zScore >= 0 ? '+' : ''}
              {analysis.zScore.toFixed(2)}
            </div>
            <div className="mt-0.5 text-[10.5px] text-slate-500 dark:text-slate-400 truncate">
              {analysis.zScore > 2.5
                ? 'Extreme Over (PUT)'
                : analysis.zScore < -2.5
                ? 'Extreme Under (CALL)'
                : 'Normal Range (±2.5)'}
            </div>
          </div>

          {/* ATR 14 (Range & Volatility) */}
          <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 rounded-lg p-3">
            <div className="text-[11px] text-slate-500 dark:text-slate-400">ATR (14) Volatility</div>
            <div className="mt-0.5 text-base font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {analysis.atr14.toFixed(5)}
            </div>
            <div className="mt-0.5 text-[10.5px] text-slate-500 dark:text-slate-400 truncate font-mono">
              {analysis.atr14 > 0.00012 ? 'Expansion (+5%)' : 'Standard Range'}
            </div>
          </div>

          {/* EMA 14 (Central Tendency) */}
          <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 rounded-lg p-3">
            <div className="text-[11px] text-slate-500 dark:text-slate-400">EMA (14) Central</div>
            <div className="mt-0.5 text-base font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {analysis.ema14.toFixed(5)}
            </div>
            <div className="mt-0.5 text-[10.5px] text-slate-500 dark:text-slate-400 truncate font-mono">
              {analysis.latestCandle && analysis.latestCandle.close > analysis.ema14 ? 'Above (Bullish)' : 'Below (Bearish)'}
            </div>
          </div>

          {/* Wick Ratio (Layer 2 Sweep Filter) */}
          <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 rounded-lg p-3">
            <div className="text-[11px] text-slate-500 dark:text-slate-400">Wick Ratio (Trap)</div>
            <div
              className={`mt-0.5 text-base font-bold font-mono tabular-nums ${
                analysis.wickRatio > 0.55
                  ? 'text-purple-600 dark:text-purple-400 font-extrabold'
                  : 'text-slate-900 dark:text-slate-100'
              }`}
            >
              {analysis.wickRatio.toFixed(2)}
            </div>
            <div className="mt-0.5 text-[10.5px] text-slate-500 dark:text-slate-400 truncate">
              {analysis.wickRatio > 0.55 ? 'Sweep Rejection (>0.55)' : 'Normal Structure'}
            </div>
          </div>

          {/* Prior Liquidity Levels (High / Low) */}
          <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 rounded-lg p-3">
            <div className="text-[11px] text-slate-500 dark:text-slate-400">Prior 5-Bar Liq</div>
            <div className="mt-0.5 text-[13px] font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100 truncate">
              H: {analysis.liqHigh.toFixed(5)}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums truncate">
              L: {analysis.liqLow.toFixed(5)}
            </div>
          </div>

          {/* Autocorrelation (Regime) */}
          <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 rounded-lg p-3">
            <div className="text-[11px] text-slate-500 dark:text-slate-400">Autocorrelation</div>
            <div
              className={`mt-0.5 text-base font-bold font-mono tabular-nums ${
                analysis.autocorr < -config.autocorrThreshold
                  ? 'text-amber-600 dark:text-amber-400'
                  : analysis.autocorr > config.autocorrThreshold
                  ? 'text-sky-600 dark:text-sky-400'
                  : 'text-slate-900 dark:text-slate-100'
              }`}
            >
              {analysis.autocorr >= 0 ? '+' : ''}
              {analysis.autocorr.toFixed(2)}
            </div>
            <div className="mt-0.5 text-[10.5px] text-slate-500 dark:text-slate-400 truncate">
              {analysis.autocorr < -config.autocorrThreshold
                ? 'Reversal (<-0.30)'
                : analysis.autocorr > config.autocorrThreshold
                ? 'Trend (>+0.30)'
                : 'Neutral Drift'}
            </div>
          </div>

          {/* Markov Chain State */}
          <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 rounded-lg p-3">
            <div className="text-[11px] text-slate-500 dark:text-slate-400">Markov Chain</div>
            <div
              className={`mt-0.5 text-base font-bold font-mono tabular-nums ${
                analysis.markovPattern === 'B-B-B'
                  ? 'text-emerald-600 dark:text-emerald-400 font-extrabold'
                  : analysis.markovPattern === 'S-S-S'
                  ? 'text-rose-600 dark:text-rose-400 font-extrabold'
                  : 'text-slate-900 dark:text-slate-100'
              }`}
            >
              {analysis.markovPattern}
            </div>
            <div className="mt-0.5 text-[10.5px] text-slate-500 dark:text-slate-400 truncate font-mono">
              Streak: {analysis.markovStreak > 0 ? `+${analysis.markovStreak}B` : analysis.markovStreak < 0 ? `${analysis.markovStreak}S` : '0'}
            </div>
          </div>

          {/* Price Velocity */}
          <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 rounded-lg p-3">
            <div className="text-[11px] text-slate-500 dark:text-slate-400">Price Velocity</div>
            <div
              className={`mt-0.5 text-base font-bold font-mono tabular-nums ${
                analysis.velocitySurge
                  ? 'text-amber-500 dark:text-amber-400 font-extrabold'
                  : 'text-slate-900 dark:text-slate-100'
              }`}
            >
              {(analysis.velocity * 10000).toFixed(1)}
            </div>
            <div className="mt-0.5 text-[10.5px] text-slate-500 dark:text-slate-400 truncate font-mono">
              {analysis.velocitySurge
                ? 'Surge (>1.5×)'
                : `Avg ${(analysis.avgVelocity * 10000).toFixed(1)}`}
            </div>
          </div>

          {/* Active Signal Verdict */}
          <div
            className={`border rounded-lg p-3 ${
              analysis.prediction === 'CALL'
                ? 'border-emerald-500/60 bg-emerald-500/10'
                : analysis.prediction === 'PUT'
                ? 'border-rose-500/60 bg-rose-500/10'
                : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900'
            }`}
          >
            <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
              <span>Decoder Signal</span>
              <span className="font-mono tabular-nums font-semibold text-slate-700 dark:text-slate-300">
                {analysis.confidence}%
              </span>
            </div>
            <div className="mt-0.5 flex items-center gap-1">
              {analysis.prediction === 'CALL' && (
                <>
                  <ArrowUpRight className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  <span className="text-sm font-bold font-mono text-emerald-600 dark:text-emerald-400">
                    CALL
                  </span>
                  {analysis.confidence >= 80 && (
                    <span className="text-[9px] font-bold px-1 rounded bg-amber-500/20 text-amber-600 dark:text-amber-400">
                      HIGH
                    </span>
                  )}
                </>
              )}
              {analysis.prediction === 'PUT' && (
                <>
                  <ArrowDownRight className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
                  <span className="text-sm font-bold font-mono text-rose-600 dark:text-rose-400">
                    PUT
                  </span>
                  {analysis.confidence >= 80 && (
                    <span className="text-[9px] font-bold px-1 rounded bg-amber-500/20 text-amber-600 dark:text-amber-400">
                      HIGH
                    </span>
                  )}
                </>
              )}
              {analysis.prediction === 'NO TRADE' && (
                <>
                  <Minus className="w-4 h-4 text-slate-400 shrink-0" />
                  <span className="text-xs font-bold font-mono text-slate-600 dark:text-slate-300">
                    WAIT
                  </span>
                </>
              )}
            </div>
            <div className="mt-0.5 text-[10.5px] text-slate-500 dark:text-slate-400 font-mono tabular-nums truncate">
              {analysis.highConfluence ? 'Confluence ≥80%' : `M1: ${secondsRemaining}s`}
            </div>
          </div>
        </section>

        {/* TAB 1: LIVE ANALYZER */}
        {activeTab === 'analyzer' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
            {/* Left 8 Columns: Real-time M1 Candlestick Chart & Rule Breakdown */}
            <div className="lg:col-span-8 space-y-6">
              <CandlestickChart
                candles={analysis.enrichedCandles}
                symbol={symbol}
                periodSeconds={periodSeconds}
                secondsRemaining={secondsRemaining}
              />

              {/* Quantitative Rule Evaluation Table */}
              <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 rounded-lg p-5">
                <div className="flex items-center justify-between pb-3 mb-3 border-b border-slate-100 dark:border-slate-800">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Quantitative Factor Breakdown ({config.closedCandlesOnly ? 'Closed Candles Only' : 'Including Running Candle'})
                  </h2>
                  <span className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                    Evaluated on {analysis.candleCount} Closed M1 Candles
                  </span>
                </div>

                <div className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {analysis.rules.map((r, i) => (
                    <div key={i} className="py-3 flex flex-wrap items-center justify-between gap-4 text-xs">
                      <div className="space-y-0.5">
                        <div className="font-semibold text-slate-900 dark:text-slate-100">
                          {r.ruleName}
                        </div>
                        <div className="text-slate-500 dark:text-slate-400 font-mono">
                          {r.detail}
                        </div>
                      </div>

                      <div className="flex items-center gap-4 font-mono tabular-nums shrink-0">
                        <span
                          className={
                            r.direction === 'CALL'
                              ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                              : r.direction === 'PUT'
                              ? 'text-rose-600 dark:text-rose-400 font-semibold'
                              : 'text-slate-400'
                          }
                        >
                          {r.active ? `${r.direction} (${r.signalImpact >= 0 ? '+' : ''}${r.signalImpact})` : 'INACTIVE'}
                        </span>
                        <span className="text-slate-500 dark:text-slate-400 w-16 text-right">
                          +{r.confidenceImpact}% conf
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* Right 4 Columns: Python CLI Terminal Replica + Recent Signals */}
            <div className="lg:col-span-4 flex flex-col gap-6">
              {/* Exact Python Console Dashboard Output */}
              <div className="border border-slate-200 dark:border-slate-800 bg-slate-900 text-slate-100 rounded-lg p-5 font-mono text-xs leading-relaxed">
                <div className="flex items-center justify-between pb-2.5 mb-3 border-b border-slate-800 text-[11px] text-slate-400">
                  <span>QUANTEX CLI OUTPUT MIRROR</span>
                  <span>{feedMode === 'sse_stream' ? 'SSE STREAM' : 'POLL: 2s (limit=1)'}</span>
                </div>
                {streamLogs.length > 0 && (
                  <div className="mb-2.5 pb-2.5 border-b border-slate-800/80 text-[11px] text-emerald-400/90 space-y-0.5">
                    {streamLogs.map((line, idx) => (
                      <div key={idx}>{line}</div>
                    ))}
                  </div>
                )}
                <pre className="overflow-x-auto whitespace-pre text-[11.5px] leading-5 text-slate-200 select-all">
{`=============================================
  QUANTEX OTC BLACK BOX DECODER - ${symbol}
  Time: ${currentTimeStr} | TF: ${TIMEFRAMES.find((t) => t.seconds === periodSeconds)?.tf || 'M1'}
=============================================
  Last Close   : ${analysis.latestCandle ? analysis.latestCandle.close.toFixed(5) : '0.00000'}
  EMA 14       : ${analysis.ema14.toFixed(5)}
  Z-Score      : ${analysis.zScore >= 0 ? '+' : ''}${analysis.zScore.toFixed(2)}
  ATR (14)     : ${analysis.atr14.toFixed(5)}
  Wick Ratio   : ${analysis.wickRatio.toFixed(2)}
  Liq High (5) : ${analysis.liqHigh.toFixed(5)}
  Liq Low (5)  : ${analysis.liqLow.toFixed(5)}
---------------------------------------------
  Autocorr     : ${analysis.autocorr >= 0 ? '+' : ''}${analysis.autocorr.toFixed(2)}  |  Seed: ${analysis.seedState >= 0 ? '+' : ''}${analysis.seedState.toFixed(2)}
  Markov State : [${analysis.markovPattern}]  |  Velocity: ${(analysis.velocity * 10000).toFixed(1)}
---------------------------------------------
${
  analysis.prediction === 'CALL'
    ? `  >>> SIGNAL     : [ CALL (BUY) ] <<<\n  >>> CONFIDENCE : ${analysis.confidence}%\n  >>> REASON     : ${analysis.reasons.length > 0 ? analysis.reasons.join(', ') : 'Z-Score Underextension'}\n  >>> SOUND      : CALL 1200Hz (${analysis.confidence >= 90 ? '350ms' : '200ms'})`
    : analysis.prediction === 'PUT'
    ? `  >>> SIGNAL     : [ PUT (SELL) ] <<<\n  >>> CONFIDENCE : ${analysis.confidence}%\n  >>> REASON     : ${analysis.reasons.length > 0 ? analysis.reasons.join(', ') : 'Z-Score Overextension'}\n  >>> SOUND      : PUT 500Hz (${analysis.confidence >= 90 ? '350ms' : '200ms'})`
    : `  >>> SIGNAL     : [ WAITING / NO TRADE ]\n  >>> CONFIDENCE : 0%`
}
=============================================
${analysis.highConfluence ? `  >>> HIGH CONFLUENCE SETUP IDENTIFIED (${analysis.confidence}%) <<<\n=============================================\n` : ''}  Streaming live data... (${isStreaming ? 'Press Pause to stop' : 'STOPPED'})`}
                </pre>
                {latestRawJson && (
                  <div className="mt-3 pt-3 border-t border-slate-800 text-[11px] text-slate-400 break-all">
                    <span className="text-slate-500">Latest Tick ({tickCount}): </span>
                    <span className="text-emerald-400/90">{latestRawJson}</span>
                  </div>
                )}
              </div>

              {/* Recent High-Confidence Signal Triggers */}
              <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 rounded-lg p-5 flex-1 flex flex-col">
                <div className="flex items-center justify-between pb-3 mb-3 border-b border-slate-100 dark:border-slate-800">
                  <div className="flex items-center gap-2">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      High Confluence Alerts (≥{config.soundAlertConfidence}%)
                    </h2>
                    <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 font-semibold border border-emerald-500/20">
                      OTC M1
                    </span>
                  </div>
                  <button
                    onClick={() => setActiveTab('signals')}
                    className="text-xs text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer"
                  >
                    View All
                  </button>
                </div>

                {signalLogs.length === 0 ? (
                  <div className="my-auto py-8 text-center text-xs text-slate-500 dark:text-slate-400 space-y-2">
                    <p>Waiting for candle-close signal with confidence ≥ {config.soundAlertConfidence}%.</p>
                    <p className="font-mono text-[11px]">
                      Current Closed Confidence: {analysis.confidence}% ({analysis.prediction}) · Z-Score: {analysis.zScore >= 0 ? '+' : ''}{analysis.zScore.toFixed(2)} · ATR: {analysis.atr14.toFixed(5)}
                    </p>
                  </div>
                ) : (
                  <div className="divide-y divide-slate-100 dark:divide-slate-800/70 overflow-y-auto max-h-64">
                    {signalLogs.slice(0, 6).map((sig, idx) => (
                      <div key={`${sig.id}-${idx}`} className="py-2.5 flex items-center justify-between gap-2 text-xs font-mono tabular-nums">
                        <div>
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`font-bold ${
                                sig.prediction === 'CALL'
                                   ? 'text-emerald-600 dark:text-emerald-400'
                                   : 'text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              {sig.prediction}
                            </span>
                            {sig.highConfluence && (
                              <span className="text-[9.5px] font-bold px-1 py-0.5 rounded bg-amber-500/20 text-amber-600 dark:text-amber-400">
                                HIGH CONFLUENCE
                              </span>
                            )}
                            <span className="text-slate-400">·</span>
                            <span className="text-slate-700 dark:text-slate-300 font-medium">{sig.entryPrice.toFixed(5)}</span>
                          </div>
                          <div className="text-[11px] text-slate-400 mt-0.5">
                            {sig.triggeredAt} · Conf {sig.confidence}% · Z: {(sig.zScore ?? 0) >= 0 ? '+' : ''}{(sig.zScore ?? 0).toFixed(2)} · ATR {(sig.atr14 ?? 0).toFixed(5)} · WBR {(sig.wickRatio ?? 0).toFixed(2)}
                          </div>
                        </div>

                        <div className="text-right">
                          <span
                            className={`font-semibold ${
                              sig.outcome === 'WIN'
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : sig.outcome === 'LOSS'
                                ? 'text-rose-600 dark:text-rose-400'
                                : 'text-amber-600 dark:text-amber-400'
                            }`}
                          >
                            {sig.outcome}
                          </span>
                          {sig.closePrice && (
                            <div className="text-[11px] text-slate-400">
                              Close {sig.closePrice.toFixed(5)}
                            </div>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: SIGNAL LOG */}
        {activeTab === 'signals' && (
          <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 rounded-lg p-6">
            <div className="flex flex-wrap items-center justify-between gap-4 pb-4 mb-4 border-b border-slate-100 dark:border-slate-800">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  Candle-Close Signal Execution & Verification Ledger
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Signals evaluated on closed candles with confidence ≥ {config.soundAlertConfidence}% and verified on the next M1 close.
                </p>
              </div>
              <div className="flex items-center gap-3 text-xs font-mono tabular-nums">
                <span>Total Signals: <strong>{signalStats.total}</strong></span>
                <span aria-hidden="true">·</span>
                <span>Verified Wins: <strong className="text-emerald-600 dark:text-emerald-400">{signalStats.wins}</strong></span>
                <span aria-hidden="true">·</span>
                <span>Win Rate: <strong>{signalStats.winRate}%</strong></span>
                {signalLogs.length > 0 && (
                  <button
                    onClick={() => {
                      loggedSignalIdsRef.current.clear();
                      setSignalLogs([]);
                    }}
                    className="ml-2 px-2.5 py-1 border border-slate-200 dark:border-slate-700 rounded hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    Clear Log
                  </button>
                )}
              </div>
            </div>

            {signalLogs.length === 0 ? (
              <div className="py-12 text-center text-sm text-slate-500 dark:text-slate-400 space-y-3">
                <p>No signals have crossed the {config.soundAlertConfidence}% confidence threshold yet.</p>
                <button
                  onClick={() => setConfig((c) => ({ ...c, soundAlertConfidence: 60 }))}
                  className="px-4 py-2 text-xs font-medium text-white bg-slate-900 dark:bg-emerald-600 rounded-lg hover:opacity-90 cursor-pointer"
                >
                  Lower Alert Threshold to 60%
                </button>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs font-mono tabular-nums">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                      <th className="py-2.5 px-3">Time</th>
                      <th className="py-2.5 px-3">Pair</th>
                      <th className="py-2.5 px-3">Direction</th>
                      <th className="py-2.5 px-3 text-right">Confidence</th>
                      <th className="py-2.5 px-3 text-right">Z-Score</th>
                      <th className="py-2.5 px-3 text-right">ATR (14)</th>
                      <th className="py-2.5 px-3 text-right">EMA 14</th>
                      <th className="py-2.5 px-3 text-right">Entry Close</th>
                      <th className="py-2.5 px-3 text-right">Next Close</th>
                      <th className="py-2.5 px-3 text-right">Wick Ratio</th>
                      <th className="py-2.5 px-3">Primary Reason</th>
                      <th className="py-2.5 px-3 text-right">Outcome</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
                    {signalLogs.map((item, idx) => (
                      <tr key={`${item.id}-${idx}`} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="py-2.5 px-3">{item.triggeredAt}</td>
                        <td className="py-2.5 px-3 font-sans font-medium">{item.symbol}</td>
                        <td
                          className={`py-2.5 px-3 font-bold ${
                            item.prediction === 'CALL'
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          <span>{item.prediction}</span>
                          {item.highConfluence && (
                            <span className="ml-1.5 text-[9px] font-bold px-1 py-0.5 rounded bg-amber-500/20 text-amber-600 dark:text-amber-400 font-sans">
                              HIGH
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right font-semibold">{item.confidence}%</td>
                        <td
                          className={`py-2.5 px-3 text-right font-semibold ${
                            (item.zScore || 0) > 2.0
                              ? 'text-rose-600 dark:text-rose-400'
                              : (item.zScore || 0) < -2.0
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : ''
                          }`}
                        >
                          {(item.zScore || 0) >= 0 ? '+' : ''}
                          {(item.zScore || 0).toFixed(2)}
                        </td>
                        <td className="py-2.5 px-3 text-right">{(item.atr14 || 0).toFixed(5)}</td>
                        <td className="py-2.5 px-3 text-right">{(item.ema14 || 0).toFixed(5)}</td>
                        <td className="py-2.5 px-3 text-right">{item.entryPrice.toFixed(5)}</td>
                        <td className="py-2.5 px-3 text-right">
                          {item.closePrice ? item.closePrice.toFixed(5) : 'Running...'}
                        </td>
                        <td
                          className={`py-2.5 px-3 text-right font-semibold ${
                            (item.wickRatio || 0) > 0.55 ? 'text-amber-600 dark:text-amber-400' : ''
                          }`}
                        >
                          {(item.wickRatio || 0).toFixed(2)}
                        </td>
                        <td className="py-2.5 px-3 text-slate-600 dark:text-slate-300 max-w-xs truncate">
                          {item.reasons && item.reasons.length > 0
                            ? item.reasons.join(', ')
                            : `${item.prediction} rule confluence`}
                        </td>
                        <td
                          className={`py-2.5 px-3 text-right font-bold ${
                            item.outcome === 'WIN'
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : item.outcome === 'LOSS'
                              ? 'text-rose-600 dark:text-rose-400'
                              : 'text-amber-600 dark:text-amber-400'
                          }`}
                        >
                          {item.outcome}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* TAB 3: CANDLE LEDGER */}
        {activeTab === 'ledger' && (
          <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 rounded-lg p-6">
            <div className="flex flex-wrap items-center justify-between gap-4 pb-4 mb-4 border-b border-slate-100 dark:border-slate-800">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  M1 OTC Candle & Wick Rejection Ledger ({symbol})
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Mirrors in-memory DataFrame exported to quotex_otc_data.csv (up to 100 rolling candles).
                </p>
              </div>

              <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
                {(['all', 'bull', 'bear', 'trap'] as const).map((f) => (
                  <button
                    key={f}
                    onClick={() => setLedgerFilter(f)}
                    className={`px-3 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                      ledgerFilter === f
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                    }`}
                  >
                    {f === 'all'
                      ? 'All Candles'
                      : f === 'bull'
                      ? 'Bullish Only'
                      : f === 'bear'
                      ? 'Bearish Only'
                      : 'Wick Traps (|Bias| = 1)'}
                  </button>
                ))}
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs font-mono tabular-nums">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                    <th className="py-2.5 px-3">Timestamp</th>
                    <th className="py-2.5 px-3 text-right">Open</th>
                    <th className="py-2.5 px-3 text-right">High</th>
                    <th className="py-2.5 px-3 text-right">Low</th>
                    <th className="py-2.5 px-3 text-right">Close</th>
                    <th className="py-2.5 px-3 text-right">Delta (Δ)</th>
                    <th className="py-2.5 px-3 text-right">Body</th>
                    <th className="py-2.5 px-3 text-right">Upper Wick</th>
                    <th className="py-2.5 px-3 text-right">Lower Wick</th>
                    <th className="py-2.5 px-3 text-right">WBR</th>
                    <th className="py-2.5 px-3 text-right">Sweep</th>
                    <th className="py-2.5 px-3 text-right">Vol (5)</th>
                    <th className="py-2.5 px-3 text-right">Velocity</th>
                    <th className="py-2.5 px-3 text-right">Crowd Sentiment</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
                  {filteredCandles.map((c, idx) => (
                    <tr key={`${c.timestamp}-${idx}`} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="py-2 px-3">
                        {new Date(c.timestamp * 1000).toLocaleTimeString([], { hour12: false })}
                        {idx === 0 && ledgerFilter === 'all' && currentCandle !== null ? ' (Running)' : ''}
                      </td>
                      <td className="py-2 px-3 text-right">{c.open.toFixed(5)}</td>
                      <td className="py-2 px-3 text-right">{c.high.toFixed(5)}</td>
                      <td className="py-2 px-3 text-right">{c.low.toFixed(5)}</td>
                      <td
                        className={`py-2 px-3 text-right font-semibold ${
                          c.close >= c.open
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {c.close.toFixed(5)}
                      </td>
                      <td
                        className={`py-2 px-3 text-right ${
                          c.delta >= 0
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {c.delta >= 0 ? '+' : ''}
                        {c.delta.toFixed(5)}
                      </td>
                      <td className="py-2 px-3 text-right">{c.body.toFixed(5)}</td>
                      <td className="py-2 px-3 text-right">{c.upperWick.toFixed(5)}</td>
                      <td className="py-2 px-3 text-right">{c.lowerWick.toFixed(5)}</td>
                      <td
                        className={`py-2 px-3 text-right font-semibold ${
                          c.wbr > 2.0 ? 'text-amber-600 dark:text-amber-400' : ''
                        }`}
                      >
                        {c.wbr.toFixed(2)}
                      </td>
                      <td
                        className={`py-2 px-3 text-right font-semibold ${
                          c.sweepRatio > 0.6 ? 'text-purple-600 dark:text-purple-400 font-bold' : ''
                        }`}
                      >
                        {c.sweepRatio.toFixed(2)}
                      </td>
                      <td className="py-2 px-3 text-right font-mono text-slate-500 dark:text-slate-400">
                        {(c.volatility * 10000).toFixed(1)}
                      </td>
                      <td className="py-2 px-3 text-right font-mono text-slate-500 dark:text-slate-400">
                        {(c.velocity * 10000).toFixed(1)}
                      </td>
                      <td className="py-2 px-3 text-right font-semibold">
                        {c.crowdSentiment === 1
                          ? '+1 (Upper Trap)'
                          : c.crowdSentiment === -1
                          ? '-1 (Lower Trap)'
                          : '0'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB 4: ALGORITHM MATRIX */}
        {activeTab === 'rules' && (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {/* Layer 1 */}
            <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 rounded-lg p-6 space-y-3">
              <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                <span>Black Box Layer 1 · Mean Reversion</span>
                <span className="font-mono text-emerald-600 dark:text-emerald-400 font-bold">85% Base Conf</span>
              </div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                01. Z-Score Statistical Extrema (±2.5σ)
              </h2>
              <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                Computes 14-period EMA and sample standard deviation of closed bars:{' '}
                <code className="font-mono text-[11px] bg-slate-100 dark:bg-slate-800 px-1 py-0.5 rounded">
                  z_score = (last_close - ema_14) / std_dev
                </code>
                . When <code className="font-mono text-[11px] bg-slate-100 dark:bg-slate-800 px-1 py-0.5 rounded">z_score &gt; 2.5</code>, overextension triggers a mean-reversion <strong>PUT</strong>. When <code className="font-mono text-[11px] bg-slate-100 dark:bg-slate-800 px-1 py-0.5 rounded">z_score &lt; -2.5</code>, underextension triggers a mean-reversion <strong>CALL</strong>.
              </p>
            </div>

            {/* Layer 2 */}
            <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 rounded-lg p-6 space-y-3">
              <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                <span>Black Box Layer 2 · Liquidity Sweep</span>
                <span className="font-mono text-emerald-600 dark:text-emerald-400 font-bold">75% Base Conf</span>
              </div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                02. Prior 5-Bar Liquidity Sweep &amp; Wick Rejection
              </h2>
              <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                Tracks highest high (<code className="font-mono text-[11px] bg-slate-100 dark:bg-slate-800 px-1 py-0.5 rounded">liq_high</code>) and lowest low (<code className="font-mono text-[11px] bg-slate-100 dark:bg-slate-800 px-1 py-0.5 rounded">liq_low</code>) across the preceding 5 completed bars. If <code className="font-mono text-[11px] bg-slate-100 dark:bg-slate-800 px-1 py-0.5 rounded">close &gt;= liq_high * 0.9998</code> and <code className="font-mono text-[11px] bg-slate-100 dark:bg-slate-800 px-1 py-0.5 rounded">wick_ratio &gt; 0.55</code>, a buyer trap is trapped at the high -&gt; <strong>PUT</strong>. If <code className="font-mono text-[11px] bg-slate-100 dark:bg-slate-800 px-1 py-0.5 rounded">close &lt;= liq_low * 1.0002</code> and <code className="font-mono text-[11px] bg-slate-100 dark:bg-slate-800 px-1 py-0.5 rounded">wick_ratio &gt; 0.55</code>, a seller trap is trapped at the low -&gt; <strong>CALL</strong>.
              </p>
            </div>

            {/* Layer 3 */}
            <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 rounded-lg p-6 space-y-3">
              <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                <span>Black Box Layer 3 · Trend Continuation</span>
                <span className="font-mono text-emerald-600 dark:text-emerald-400 font-bold">65% Base Conf</span>
              </div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                03. Momentum Expansion &amp; EMA 14 Alignment
              </h2>
              <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                Active within normal dispersion (<code className="font-mono text-[11px] bg-slate-100 dark:bg-slate-800 px-1 py-0.5 rounded">-1.5 &lt; z_score &lt; 1.5</code>) when candle body exceeds 75% of total bar range (<code className="font-mono text-[11px] bg-slate-100 dark:bg-slate-800 px-1 py-0.5 rounded">body / range &gt; 0.75</code>). Closes above EMA 14 trigger bullish expansion <strong>CALL</strong>; closes below EMA 14 trigger bearish expansion <strong>PUT</strong>.
              </p>
            </div>

            {/* Confidence Booster 1: ATR */}
            <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 rounded-lg p-6 space-y-3">
              <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                <span>Confidence Booster · Volatility</span>
                <span className="font-mono text-emerald-600 dark:text-emerald-400 font-bold">+5% Bonus</span>
              </div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                04. ATR (14) Volatility Expansion
              </h2>
              <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                Calculates rolling 14-period Average True Range{' '}
                <code className="font-mono text-[11px] bg-slate-100 dark:bg-slate-800 px-1 py-0.5 rounded">
                  max(H - L, |H - C_prev|, |L - C_prev|).rolling(14).mean()
                </code>
                . When ATR &gt; 0.00012, expanding price displacement confirms institutional presence and awards +5% confidence.
              </p>
            </div>

            {/* Confidence Booster 2: 3-Sigma */}
            <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 rounded-lg p-6 space-y-3">
              <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                <span>Confidence Booster · Dispersion</span>
                <span className="font-mono text-emerald-600 dark:text-emerald-400 font-bold">+10% Bonus</span>
              </div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                05. Extreme 3-Sigma Dispersion (|Z| &gt; 3.0)
              </h2>
              <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                When price deviation exceeds 3.0 standard deviations from the EMA central tendency (<code className="font-mono text-[11px] bg-slate-100 dark:bg-slate-800 px-1 py-0.5 rounded">abs(z_score) &gt; 3.0</code>), snap-back mean reversion probability reaches peak statistical significance (+10% bonus, capped at 100%).
              </p>
            </div>

            {/* High Confluence Threshold */}
            <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 rounded-lg p-6 space-y-3">
              <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                <span>Execution · Audio Alert</span>
                <span className="font-mono text-amber-600 dark:text-amber-400 font-bold">≥80% Threshold</span>
              </div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                06. High Confluence Alert &amp; Audio Beeps
              </h2>
              <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                When confidence reaches or exceeds 80%, a <strong>HIGH CONFLUENCE SETUP</strong> banner is broadcast. Auditory triggers fire synthesized beeps: <strong>1200Hz for CALL</strong>, <strong>500Hz for PUT</strong> (350ms duration if ≥90% confidence, 200ms otherwise) with a 5-second cooldown.
              </p>
            </div>

            {/* Rule 7 */}
            <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 rounded-lg p-6 space-y-3">
              <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                <span>Microstructure · Regime Filter</span>
                <span className="font-mono text-slate-700 dark:text-slate-300 font-bold">Lag-1 Autocorr</span>
              </div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                07. Autocorrelation (Trend vs Reversion)
              </h2>
              <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                Computes lag-1 Pearson autocorrelation on closed-candle deltas{' '}
                <code className="font-mono text-[11px] bg-slate-100 dark:bg-slate-800 px-1 py-0.5 rounded">
                  df['delta'].autocorr(lag=1)
                </code>
                . Autocorr &lt; -0.30 confirms a mean-reverting regime, while Autocorr &gt; +0.30 confirms persistent trend momentum.
              </p>
            </div>

            {/* Rule 8 */}
            <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 rounded-lg p-6 space-y-3">
              <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                <span>Microstructure · State Sequencing</span>
                <span className="font-mono text-slate-700 dark:text-slate-300 font-bold">Markov Chains</span>
              </div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                08. Markov Chain State Sequencing
              </h2>
              <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                Tracks 3-bar delta transitions (B-B-B, B-D-B, etc.) and current streak lengths to monitor directional exhaustion and clustering patterns across consecutive algorithmic ticks.
              </p>
            </div>

            {/* Rule 9 / Execution Discipline */}
            <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 rounded-lg p-6 space-y-3">
              <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                <span>Execution · Timing Discipline</span>
                <span className="font-mono text-slate-700 dark:text-slate-300 font-bold">M1 Closed Bars</span>
              </div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                09. Closed-Candle Evaluation (60s Cadence)
              </h2>
              <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                Decisions are calculated exclusively on finalized closed candles (<code className="font-mono text-[11px] bg-slate-100 dark:bg-slate-800 px-1 py-0.5 rounded">df = pd.DataFrame(candles)</code>) requiring at least 14 completed bars for EMA/ATR, eliminating mid-candle repainting.
              </p>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
