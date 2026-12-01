import React, { useState } from 'react';
import { EnrichedCandle } from '../engine/quantexMath';

interface CandlestickChartProps {
  candles: EnrichedCandle[];
  symbol: string;
  periodSeconds: number;
  secondsRemaining: number;
}

export const CandlestickChart: React.FC<CandlestickChartProps> = ({
  candles,
  symbol,
  periodSeconds,
  secondsRemaining,
}) => {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const visibleCandles = candles.slice(-36);

  if (visibleCandles.length === 0) {
    return (
      <div className="h-80 flex items-center justify-center border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 rounded-lg p-6 text-sm text-slate-500 dark:text-slate-400">
        Loading M1 OTC historical candlesticks for {symbol}...
      </div>
    );
  }

  const allHighs = visibleCandles.map((c) => c.high);
  const allLows = visibleCandles.map((c) => c.low);
  const maxHigh = Math.max(...allHighs);
  const minLow = Math.min(...allLows);
  const priceRange = Math.max(maxHigh - minLow, 0.00005);
  const pad = priceRange * 0.12;
  const topPrice = maxHigh + pad;
  const bottomPrice = minLow - pad;
  const totalSpan = topPrice - bottomPrice;

  const width = 920;
  const height = 310;
  const padLeft = 14;
  const padRight = 76;
  const padTop = 18;
  const padBottom = 28;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const priceToY = (p: number) => {
    return padTop + ((topPrice - p) / totalSpan) * plotH;
  };

  const latest = visibleCandles[visibleCandles.length - 1];
  const latestY = priceToY(latest.close);
  const hovered = hoveredIdx !== null && visibleCandles[hoveredIdx] ? visibleCandles[hoveredIdx] : latest;

  const gridLevels = 5;
  const priceGrid = Array.from({ length: gridLevels }, (_, i) => {
    const ratio = i / (gridLevels - 1);
    const val = topPrice - ratio * totalSpan;
    return { val, y: padTop + ratio * plotH };
  });

  const stepX = plotW / Math.max(visibleCandles.length, 1);
  const bodyWidth = Math.max(6, Math.min(16, stepX * 0.62));

  const formatTime = (ts: number) => {
    const d = new Date(ts * 1000);
    return d.toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: periodSeconds < 60 ? '2-digit' : undefined });
  };

  return (
    <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 rounded-lg p-4">
      {/* Header row with OHLC inspection */}
      <div className="flex flex-wrap items-center justify-between gap-4 pb-3 mb-3 border-b border-slate-100 dark:border-slate-800/80">
        <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500 dark:text-slate-400">
          <span className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
            {symbol.replace('_otc', ' OTC')}
          </span>
          <span aria-hidden="true">·</span>
          <span className="font-mono tabular-nums">
            {formatTime(hovered.timestamp)}
          </span>
          <span aria-hidden="true">·</span>
          <span className="font-mono tabular-nums">
            O: <strong className="text-slate-800 dark:text-slate-200">{hovered.open.toFixed(5)}</strong>
          </span>
          <span className="font-mono tabular-nums">
            H: <strong className="text-slate-800 dark:text-slate-200">{hovered.high.toFixed(5)}</strong>
          </span>
          <span className="font-mono tabular-nums">
            L: <strong className="text-slate-800 dark:text-slate-200">{hovered.low.toFixed(5)}</strong>
          </span>
          <span className="font-mono tabular-nums">
            C: <strong className={hovered.close >= hovered.open ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}>
              {hovered.close.toFixed(5)}
            </strong>
          </span>
          <span aria-hidden="true">·</span>
          <span className="font-mono tabular-nums">
            Δ: <strong className={hovered.delta >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}>
              {hovered.delta >= 0 ? '+' : ''}{hovered.delta.toFixed(5)}
            </strong>
          </span>
          <span aria-hidden="true">·</span>
          <span className="font-mono tabular-nums">
            WBR: <strong className={hovered.wbr > 2.0 ? 'text-amber-600 dark:text-amber-400 font-bold' : 'text-slate-800 dark:text-slate-200'}>
              {hovered.wbr.toFixed(2)}
            </strong>
          </span>
        </div>

        <div className="flex items-center gap-4 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
          <span>
            Wick Trap Markers: <strong className="text-amber-600 dark:text-amber-400">▲ / ▼</strong> (Wick &gt; 2× Body)
          </span>
          <span aria-hidden="true">·</span>
          <span>
            Next Bar: <strong className="text-slate-900 dark:text-slate-100">{secondsRemaining}s</strong>
          </span>
        </div>
      </div>

      {/* Responsive SVG Candlestick Canvas */}
      <div className="relative w-full overflow-hidden">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full h-72 select-none"
          onMouseLeave={() => setHoveredIdx(null)}
        >
          {/* Horizontal price grid lines */}
          {priceGrid.map((g, i) => (
            <g key={i}>
              <line
                x1={padLeft}
                y1={g.y}
                x2={width - padRight}
                y2={g.y}
                stroke="currentColor"
                className="text-slate-100 dark:text-slate-800/70"
                strokeDasharray="3 3"
                strokeWidth="1"
              />
              <text
                x={width - padRight + 8}
                y={g.y + 4}
                className="fill-slate-400 dark:fill-slate-500 font-mono text-[10px]"
              >
                {g.val.toFixed(5)}
              </text>
            </g>
          ))}

          {/* Candlesticks */}
          {visibleCandles.map((c, idx) => {
            const cx = padLeft + idx * stepX + stepX / 2;
            const yHigh = priceToY(c.high);
            const yLow = priceToY(c.low);
            const yOpen = priceToY(c.open);
            const yClose = priceToY(c.close);
            const isBull = c.close >= c.open;
            const bodyTop = Math.min(yOpen, yClose);
            const bodyH = Math.max(2, Math.abs(yClose - yOpen));
            const isLast = idx === visibleCandles.length - 1;
            const isHovered = hoveredIdx === idx;

            return (
              <g
                key={`${c.timestamp}-${idx}`}
                className="cursor-crosshair"
                onMouseEnter={() => setHoveredIdx(idx)}
              >
                {/* Hover highlight column */}
                {isHovered && (
                  <rect
                    x={cx - stepX / 2}
                    y={padTop}
                    width={stepX}
                    height={plotH}
                    className="fill-slate-100/70 dark:fill-slate-800/40"
                  />
                )}

                {/* High-Low Wick */}
                <line
                  x1={cx}
                  y1={yHigh}
                  x2={cx}
                  y2={yLow}
                  stroke={isBull ? '#10b981' : '#f43f5e'}
                  strokeWidth={isLast ? 1.8 : 1.3}
                />

                {/* Open-Close Body */}
                <rect
                  x={cx - bodyWidth / 2}
                  y={bodyTop}
                  width={bodyWidth}
                  height={bodyH}
                  rx={1}
                  fill={isBull ? '#10b981' : '#f43f5e'}
                  fillOpacity={isLast ? 0.95 : 0.82}
                />

                {/* Crowd Bias Wick Rejection Marker (Upper Wick > 2x Body or Lower Wick > 2x Body) */}
                {c.crowdSentiment === 1 && (
                  <text
                    x={cx}
                    y={yHigh - 4}
                    textAnchor="middle"
                    className="fill-amber-500 text-[9px] font-mono font-bold"
                  >
                    ▼
                  </text>
                )}
                {c.crowdSentiment === -1 && (
                  <text
                    x={cx}
                    y={yLow + 10}
                    textAnchor="middle"
                    className="fill-sky-500 text-[9px] font-mono font-bold"
                  >
                    ▲
                  </text>
                )}

                {/* Time Axis Labels every 6 candles */}
                {idx % 6 === 0 && (
                  <text
                    x={cx}
                    y={height - 6}
                    textAnchor="middle"
                    className="fill-slate-400 dark:fill-slate-500 font-mono text-[10px]"
                  >
                    {formatTime(c.timestamp)}
                  </text>
                )}
              </g>
            );
          })}

          {/* Live Price Horizontal Tracker Line */}
          <line
            x1={padLeft}
            y1={latestY}
            x2={width - padRight}
            y2={latestY}
            stroke={latest.close >= latest.open ? '#10b981' : '#f43f5e'}
            strokeWidth="1"
            strokeDasharray="4 2"
          />
          <rect
            x={width - padRight + 4}
            y={latestY - 9}
            width={68}
            height={18}
            rx={3}
            fill={latest.close >= latest.open ? '#059669' : '#e11d48'}
          />
          <text
            x={width - padRight + 38}
            y={latestY + 3.5}
            textAnchor="middle"
            className="fill-white font-mono text-[10px] font-semibold"
          >
            {latest.close.toFixed(5)}
          </text>
        </svg>
      </div>
    </div>
  );
};
