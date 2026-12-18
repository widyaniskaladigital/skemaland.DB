import React, { useEffect, useMemo, useState } from 'react';
import { BarChart3, LineChart, PieChart } from 'lucide-react';
import type { ChartAggregation, ChartConfig, ChartType, QueryResult } from '../types/db';
import { flattenObjectForTable } from '../utils/schemaHelpers';

interface DataVisualizerProps {
  result: QueryResult | null;
  chartConfig: ChartConfig;
  onChangeChartConfig: (cfg: ChartConfig) => void;
}

const CHART_PALETTE = [
  '#4338ca',
  '#0f766e',
  '#d97706',
  '#2563eb',
  '#7c3aed',
  '#dc2626',
  '#059669',
  '#475569',
];

function formatNumberCompact(val: number): string {
  if (Math.abs(val) >= 1_000_000) return `${(val / 1_000_000).toFixed(1)}M`;
  if (Math.abs(val) >= 1_000) return `${(val / 1_000).toFixed(1)}K`;
  return Number.isInteger(val) ? String(val) : val.toFixed(2);
}

export const DataVisualizer: React.FC<DataVisualizerProps> = ({
  result,
  chartConfig,
  onChangeChartConfig,
}) => {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const flatRows = useMemo(() => {
    if (!result || result.rows.length === 0) return [];
    return result.rows.map((r) => flattenObjectForTable(r));
  }, [result]);

  const { allFields, numericFields } = useMemo(() => {
    if (flatRows.length === 0) return { allFields: [], numericFields: [] };
    const keys = Array.from(new Set(flatRows.flatMap((r) => Object.keys(r))));
    const nums = keys.filter((k) =>
      flatRows.some((r) => typeof r[k] === 'number' && !Number.isNaN(r[k] as number)),
    );
    return { allFields: keys, numericFields: nums };
  }, [flatRows]);

  // Auto-sync valid xField & yField when result changes
  useEffect(() => {
    if (allFields.length === 0) return;
    const validX = allFields.includes(chartConfig.xField)
      ? chartConfig.xField
      : allFields.find((f) => !numericFields.includes(f)) || allFields[0];
    const validY = numericFields.includes(chartConfig.yField)
      ? chartConfig.yField
      : numericFields[0] || allFields[0];

    if (validX !== chartConfig.xField || validY !== chartConfig.yField) {
      onChangeChartConfig({ ...chartConfig, xField: validX, yField: validY });
    }
  }, [allFields, numericFields, chartConfig, onChangeChartConfig]);

  const chartSeries = useMemo(() => {
    if (flatRows.length === 0 || !chartConfig.xField) return [];
    const grouped = new Map<string, number[]>();

    for (const row of flatRows) {
      const label = String(row[chartConfig.xField] ?? 'Lainnya');
      const numVal =
        chartConfig.aggregation === 'count'
          ? 1
          : Number(row[chartConfig.yField] ?? 0);
      if (!grouped.has(label)) grouped.set(label, []);
      grouped.get(label)!.push(Number.isNaN(numVal) ? 0 : numVal);
    }

    const points = Array.from(grouped.entries()).map(([label, values]) => {
      let value = 0;
      if (chartConfig.aggregation === 'count') {
        value = values.length;
      } else if (chartConfig.aggregation === 'avg') {
        value = values.reduce((a, b) => a + b, 0) / values.length;
      } else if (chartConfig.aggregation === 'sum') {
        value = values.reduce((a, b) => a + b, 0);
      } else {
        value = values[0] ?? 0;
      }
      return { label, value: Number(value.toFixed(2)) };
    });

    return points.slice(0, 16);
  }, [flatRows, chartConfig]);

  const stats = useMemo(() => {
    if (chartSeries.length === 0) return { total: 0, avg: 0, max: 0, count: 0 };
    const vals = chartSeries.map((p) => p.value);
    const total = vals.reduce((a, b) => a + b, 0);
    return {
      total,
      avg: total / vals.length,
      max: Math.max(...vals),
      count: flatRows.length,
    };
  }, [chartSeries, flatRows.length]);

  if (!result || flatRows.length === 0) {
    return (
      <div className="p-8 flex items-center justify-center h-full">
        <div
          className="max-w-md w-full p-6 rounded-xl border text-center space-y-2"
          style={{
            backgroundColor: 'var(--surface-panel)',
            borderColor: 'var(--border-hairline)',
          }}
        >
          <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
            Belum ada data untuk divisualisasikan
          </p>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            Jalankan query terlebih dahulu pada tab Query &amp; Data agar grafik interaktif dapat dibuat.
          </p>
        </div>
      </div>
    );
  }

  const maxVal = Math.max(...chartSeries.map((d) => d.value), 1);

  return (
    <div className="flex flex-col h-full overflow-y-auto p-4 lg:p-6 gap-4">
      {/* Controls Bar */}
      <section
        aria-label="Konfigurasi Grafik"
        className="rounded-xl border p-4 flex flex-wrap items-end justify-between gap-4"
        style={{
          backgroundColor: 'var(--surface-panel)',
          borderColor: 'var(--border-hairline)',
        }}
      >
        <div className="flex flex-wrap items-end gap-3">
          {/* Chart Type */}
          <div className="space-y-1">
            <span className="block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              Tipe Grafik
            </span>
            <div
              className="flex items-center gap-1 p-1 rounded-lg border"
              style={{
                backgroundColor: 'var(--surface-subtle)',
                borderColor: 'var(--border-hairline)',
              }}
            >
              {(
                [
                  { id: 'bar', label: 'Batang', Icon: BarChart3 },
                  { id: 'line', label: 'Garis', Icon: LineChart },
                  { id: 'donut', label: 'Donat', Icon: PieChart },
                ] as { id: ChartType; label: string; Icon: React.FC<{ className?: string }> }[]
              ).map(({ id, label, Icon }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => onChangeChartConfig({ ...chartConfig, type: id })}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer"
                  style={{
                    backgroundColor:
                      chartConfig.type === id ? 'var(--surface-panel)' : 'transparent',
                    color:
                      chartConfig.type === id ? 'var(--accent-primary)' : 'var(--text-secondary)',
                  }}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{label}</span>
                </button>
              ))}
            </div>
          </div>

          {/* X Field */}
          <div className="space-y-1">
            <label
              htmlFor="viz-x-field"
              className="block text-xs font-medium"
              style={{ color: 'var(--text-secondary)' }}
            >
              Kategori (Sumbu X)
            </label>
            <select
              id="viz-x-field"
              value={chartConfig.xField}
              onChange={(e) => onChangeChartConfig({ ...chartConfig, xField: e.target.value })}
              className="px-3 py-2 text-xs rounded-lg border outline-none"
              style={{
                backgroundColor: 'var(--surface-subtle)',
                borderColor: 'var(--border-hairline)',
                color: 'var(--text-primary)',
              }}
            >
              {allFields.map((f) => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
            </select>
          </div>

          {/* Y Field */}
          <div className="space-y-1">
            <label
              htmlFor="viz-y-field"
              className="block text-xs font-medium"
              style={{ color: 'var(--text-secondary)' }}
            >
              Metrik (Sumbu Y)
            </label>
            <select
              id="viz-y-field"
              value={chartConfig.yField}
              onChange={(e) => onChangeChartConfig({ ...chartConfig, yField: e.target.value })}
              className="px-3 py-2 text-xs rounded-lg border outline-none"
              style={{
                backgroundColor: 'var(--surface-subtle)',
                borderColor: 'var(--border-hairline)',
                color: 'var(--text-primary)',
              }}
            >
              {(numericFields.length > 0 ? numericFields : allFields).map((f) => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
            </select>
          </div>

          {/* Aggregation */}
          <div className="space-y-1">
            <label
              htmlFor="viz-agg"
              className="block text-xs font-medium"
              style={{ color: 'var(--text-secondary)' }}
            >
              Agregasi
            </label>
            <select
              id="viz-agg"
              value={chartConfig.aggregation}
              onChange={(e) =>
                onChangeChartConfig({
                  ...chartConfig,
                  aggregation: e.target.value as ChartAggregation,
                })
              }
              className="px-3 py-2 text-xs rounded-lg border outline-none"
              style={{
                backgroundColor: 'var(--surface-subtle)',
                borderColor: 'var(--border-hairline)',
                color: 'var(--text-primary)',
              }}
            >
              <option value="raw">Nilai Langsung</option>
              <option value="sum">Jumlah (Sum)</option>
              <option value="avg">Rata-rata (Avg)</option>
              <option value="count">Hitung Baris (Count)</option>
            </select>
          </div>
        </div>
      </section>

      {/* Summary KPI Strip */}
      <div
        className="grid grid-cols-2 lg:grid-cols-4 rounded-xl border divide-y lg:divide-y-0 lg:divide-x overflow-hidden"
        style={{
          backgroundColor: 'var(--surface-panel)',
          borderColor: 'var(--border-hairline)',
        }}
      >
        {[
          { label: 'Total Baris Data', value: String(stats.count) },
          { label: 'Akumulasi Nilai', value: formatNumberCompact(stats.total) },
          { label: 'Rata-rata Kategori', value: formatNumberCompact(stats.avg) },
          { label: 'Nilai Tertinggi', value: formatNumberCompact(stats.max) },
        ].map((kpi) => (
          <div
            key={kpi.label}
            className="p-4 space-y-1"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
              {kpi.label}
            </div>
            <div
              className="text-xl font-bold font-mono-tabular"
              style={{ color: 'var(--text-primary)' }}
            >
              {kpi.value}
            </div>
          </div>
        ))}
      </div>

      {/* Interactive Chart Viewport */}
      <section
        aria-label="Kanvas Grafik Interaktif"
        className="flex-1 min-h-[360px] rounded-xl border p-5 flex flex-col gap-4"
        style={{
          backgroundColor: 'var(--surface-panel)',
          borderColor: 'var(--border-hairline)',
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="space-y-0.5">
            <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
              {chartConfig.yField} berdasarkan {chartConfig.xField}
            </h2>
            <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
              Arahkan kursor ke elemen grafik untuk memeriksa nilai rinci
            </p>
          </div>
          {hoveredIdx !== null && chartSeries[hoveredIdx] && (
            <div
              className="px-3 py-1.5 rounded-lg border text-xs font-mono-tabular"
              style={{
                backgroundColor: 'var(--surface-subtle)',
                borderColor: 'var(--border-hairline)',
                color: 'var(--text-primary)',
              }}
            >
              {chartSeries[hoveredIdx].label}: {chartSeries[hoveredIdx].value.toLocaleString('id-ID')}
            </div>
          )}
        </div>

        {/* SVG Renderers */}
        {chartConfig.type === 'bar' && (
          <div className="w-full flex-1 flex items-center overflow-x-auto">
            <svg
              viewBox="0 0 760 300"
              className="w-full h-80 min-w-[460px]"
              role="img"
              aria-label="Grafik batang interaktif"
            >
              {/* Grid lines */}
              {[0, 0.25, 0.5, 0.75, 1].map((ratio) => {
                const y = 250 - ratio * 210;
                return (
                  <g key={ratio}>
                    <line
                      x1="60"
                      y1={y}
                      x2="740"
                      y2={y}
                      stroke="currentColor"
                      strokeOpacity="0.1"
                      strokeDasharray="3 3"
                    />
                    <text
                      x="52"
                      y={y + 4}
                      textAnchor="end"
                      fontSize="10"
                      fill="var(--text-muted)"
                      className="font-mono-tabular"
                    >
                      {formatNumberCompact(maxVal * ratio)}
                    </text>
                  </g>
                );
              })}

              {chartSeries.map((pt, idx) => {
                const slotWidth = 660 / chartSeries.length;
                const barWidth = Math.min(48, slotWidth * 0.62);
                const x = 70 + idx * slotWidth + (slotWidth - barWidth) / 2;
                const barHeight = Math.max(2, (pt.value / maxVal) * 210);
                const y = 250 - barHeight;
                const isHovered = hoveredIdx === idx;
                return (
                  <g
                    key={pt.label}
                    onMouseEnter={() => setHoveredIdx(idx)}
                    onMouseLeave={() => setHoveredIdx(null)}
                    className="cursor-pointer"
                  >
                    <rect
                      x={x}
                      y={y}
                      width={barWidth}
                      height={barHeight}
                      rx={4}
                      fill="var(--accent-primary)"
                      fillOpacity={hoveredIdx === null || isHovered ? 0.92 : 0.4}
                    />
                    <text
                      x={x + barWidth / 2}
                      y={270}
                      textAnchor="middle"
                      fontSize="10"
                      fill="var(--text-secondary)"
                    >
                      {pt.label.length > 12 ? `${pt.label.slice(0, 11)}…` : pt.label}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>
        )}

        {chartConfig.type === 'line' && (
          <div className="w-full overflow-x-auto">
            <svg
              viewBox="0 0 760 300"
              className="w-full h-72 min-w-[460px]"
              role="img"
              aria-label="Grafik garis interaktif"
            >
              {[0, 0.25, 0.5, 0.75, 1].map((ratio) => {
                const y = 250 - ratio * 210;
                return (
                  <g key={ratio}>
                    <line
                      x1="60"
                      y1={y}
                      x2="740"
                      y2={y}
                      stroke="currentColor"
                      strokeOpacity="0.1"
                      strokeDasharray="3 3"
                    />
                    <text
                      x="52"
                      y={y + 4}
                      textAnchor="end"
                      fontSize="10"
                      fill="var(--text-muted)"
                      className="font-mono-tabular"
                    >
                      {formatNumberCompact(maxVal * ratio)}
                    </text>
                  </g>
                );
              })}

              {chartSeries.length > 1 && (
                <polyline
                  fill="none"
                  stroke="var(--accent-primary)"
                  strokeWidth="2.5"
                  points={chartSeries
                    .map((pt, idx) => {
                      const x =
                        80 + (idx / Math.max(chartSeries.length - 1, 1)) * 640;
                      const y = 250 - (pt.value / maxVal) * 210;
                      return `${x},${y}`;
                    })
                    .join(' ')}
                />
              )}

              {chartSeries.map((pt, idx) => {
                const x =
                  chartSeries.length === 1
                    ? 400
                    : 80 + (idx / (chartSeries.length - 1)) * 640;
                const y = 250 - (pt.value / maxVal) * 210;
                const isHovered = hoveredIdx === idx;
                return (
                  <g
                    key={pt.label}
                    onMouseEnter={() => setHoveredIdx(idx)}
                    onMouseLeave={() => setHoveredIdx(null)}
                    className="cursor-pointer"
                  >
                    <circle
                      cx={x}
                      cy={y}
                      r={isHovered ? 6.5 : 4.5}
                      fill="var(--surface-panel)"
                      stroke="var(--accent-primary)"
                      strokeWidth="2.5"
                    />
                    <text
                      x={x}
                      y={272}
                      textAnchor="middle"
                      fontSize="10"
                      fill="var(--text-secondary)"
                    >
                      {pt.label.length > 10 ? `${pt.label.slice(0, 9)}…` : pt.label}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>
        )}

        {chartConfig.type === 'donut' && (
          <div className="flex flex-col md:flex-row items-center justify-center gap-8 py-4">
            <svg viewBox="0 0 220 220" className="w-52 h-52 shrink-0" role="img" aria-label="Grafik donat">
              {(() => {
                const sum = chartSeries.reduce((acc, s) => acc + Math.max(0, s.value), 0) || 1;
                const radius = 78;
                const circumference = 2 * Math.PI * radius;
                let cumulative = 0;
                return chartSeries.map((pt, idx) => {
                  const fraction = Math.max(0, pt.value) / sum;
                  const dash = fraction * circumference;
                  const offset = -cumulative * circumference;
                  cumulative += fraction;
                  return (
                    <circle
                      key={pt.label}
                      cx="110"
                      cy="110"
                      r={radius}
                      fill="transparent"
                      stroke={CHART_PALETTE[idx % CHART_PALETTE.length]}
                      strokeWidth={hoveredIdx === idx ? 32 : 26}
                      strokeDasharray={`${dash} ${circumference}`}
                      strokeDashoffset={offset}
                      transform="rotate(-90 110 110)"
                      onMouseEnter={() => setHoveredIdx(idx)}
                      onMouseLeave={() => setHoveredIdx(null)}
                      className="cursor-pointer transition-all"
                    />
                  );
                });
              })()}
              <text
                x="110"
                y="106"
                textAnchor="middle"
                fontSize="11"
                fill="var(--text-muted)"
              >
                Total
              </text>
              <text
                x="110"
                y="124"
                textAnchor="middle"
                fontSize="15"
                fontWeight="700"
                fill="var(--text-primary)"
                className="font-mono-tabular"
              >
                {formatNumberCompact(stats.total)}
              </text>
            </svg>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2 w-full max-w-md">
              {chartSeries.map((pt, idx) => (
                <button
                  key={pt.label}
                  type="button"
                  onMouseEnter={() => setHoveredIdx(idx)}
                  onMouseLeave={() => setHoveredIdx(null)}
                  className="flex items-center justify-between gap-3 py-1.5 px-2 rounded-md text-left hover:bg-slate-500/10 cursor-pointer"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <span
                      className="w-2.5 h-2.5 rounded-xs shrink-0"
                      style={{ backgroundColor: CHART_PALETTE[idx % CHART_PALETTE.length] }}
                    />
                    <span
                      className="text-xs truncate"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      {pt.label}
                    </span>
                  </span>
                  <span
                    className="text-xs font-mono-tabular shrink-0"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    {pt.value.toLocaleString('id-ID')}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}
      </section>
    </div>
  );
};
