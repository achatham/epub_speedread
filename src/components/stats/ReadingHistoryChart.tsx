import type { ReadingSession, ProgressUnit } from '../../utils/storage';
import { getHistoryRangeData } from '../../utils/stats';
import type { Theme } from '../../stores/useSettingsStore';

interface ReadingHistoryChartProps {
    timeRange: string;
    historySessions: ReadingSession[];
    theme: Theme;
    /** Minutes spent or pages covered — the bars and axis follow it. */
    unit: ProgressUnit;
    /** Window total in the same unit, for the footer. */
    total: number;
}

export function ReadingHistoryChart({
    timeRange,
    historySessions,
    theme,
    unit,
    total
}: ReadingHistoryChartProps) {
    const sortedData = getHistoryRangeData(timeRange as 'week' | 'month' | 'year', historySessions, unit);
    const isPages = unit === 'pages';
    const tickSuffix = isPages ? 'pg' : 'm';

    if (sortedData.length === 0) return (
        <div className="h-32 flex items-center justify-center opacity-40 italic text-sm">
            No activity data for this period.
        </div>
    );

    const width = 400;
    const height = 180;
    const paddingLeft = 40;
    const paddingRight = 20;
    const paddingTop = 20;
    const paddingBottom = 30;

    // A floor keeps a single short session from filling the chart.
    const maxValue = Math.max(
        15,
        ...sortedData.map(d => d.rsvp + d.spotlight + d.trace + d.paginated + d.listen)
    );
    const totalBars = sortedData.length;
    const chartWidth = width - paddingLeft - paddingRight;

    // Let's refine the barWidth and gap calculation slightly from original if needed,
    // original: barWidth = (chartWidth / totalBars) * 0.7; gap = (chartWidth / totalBars) * 0.3;
    // It's the same mathematically. We'll use the original one for consistency.
    const oBarWidth = (chartWidth / totalBars) * 0.7;
    const oGap = (chartWidth / totalBars) * 0.3;

    return (
        <div className="relative w-full group/chart">
            <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-auto overflow-visible">
                {/* Axis */}
                <line x1={paddingLeft} y1={height - paddingBottom} x2={width - paddingRight} y2={height - paddingBottom} stroke="currentColor" strokeWidth="1" opacity="0.2" />

                {/* Y-Axis Labels */}
                {[0, 0.5, 1].map(tick => {
                    const y = height - paddingBottom - tick * (height - paddingTop - paddingBottom);
                    return (
                        <g key={tick}>
                            <line x1={paddingLeft - 5} y1={y} x2={paddingLeft} y2={y} stroke="currentColor" strokeWidth="1" opacity="0.1" />
                            <text x={paddingLeft - 10} y={y} textAnchor="end" alignmentBaseline="middle" className="text-[10px] fill-current opacity-40 font-mono">
                                {Math.round(tick * maxValue)}{tickSuffix}
                            </text>
                        </g>
                    );
                })}

                {/* Bars */}
                {sortedData.map((d, i) => {
                    const x = paddingLeft + i * (oBarWidth + oGap) + oGap / 2;
                    const scale = (height - paddingTop - paddingBottom) / maxValue;
                    const rsvpH = d.rsvp * scale;
                    const spotlightH = d.spotlight * scale;
                    const traceH = d.trace * scale;
                    const paginatedH = d.paginated * scale;
                    const listenH = d.listen * scale;
                    const totalH = rsvpH + spotlightH + traceH + paginatedH + listenH;
                    const totalVal = d.rsvp + d.spotlight + d.trace + d.paginated + d.listen;
                    const baseY = height - paddingBottom;

                    return (
                        <g key={d.key} className="group/bar">
                            {/* Listening (Purple) */}
                            <rect
                                x={x} y={baseY - totalH}
                                width={oBarWidth} height={listenH}
                                fill="#a855f7" rx="1"
                                className="opacity-80 group-hover/bar:opacity-100 transition-opacity"
                            />
                            {/* Paginated (Blue) */}
                            <rect
                                x={x} y={baseY - rsvpH - spotlightH - traceH - paginatedH}
                                width={oBarWidth} height={paginatedH}
                                fill="#3b82f6" rx="1"
                                className="opacity-80 group-hover/bar:opacity-100 transition-opacity"
                            />
                            {/* Trace (Emerald) */}
                            <rect
                                x={x} y={baseY - rsvpH - spotlightH - traceH}
                                width={oBarWidth} height={traceH}
                                fill="#10b981" rx="1"
                                className="opacity-80 group-hover/bar:opacity-100 transition-opacity"
                            />
                            {/* Spotlight (Amber) */}
                            <rect
                                x={x} y={baseY - rsvpH - spotlightH}
                                width={oBarWidth} height={spotlightH}
                                fill="#f59e0b" rx="1"
                                className="opacity-80 group-hover/bar:opacity-100 transition-opacity"
                            />
                            {/* RSVP (Red) */}
                            <rect
                                x={x} y={baseY - rsvpH}
                                width={oBarWidth} height={rsvpH}
                                fill={theme === 'bedtime' ? '#d97706' : '#ef4444'} rx="1"
                                className="opacity-80 group-hover/bar:opacity-100 transition-opacity"
                            />

                            {/* Tooltip */}
                            <g className="opacity-0 group-hover/bar:opacity-100 pointer-events-none transition-opacity">
                                <rect x={x + oBarWidth / 2 - 35} y={baseY - totalH - 30} width="70" height="22" rx="4" className="fill-zinc-800 dark:fill-zinc-100" />
                                <text x={x + oBarWidth / 2} y={baseY - totalH - 16} textAnchor="middle" className="text-[9px] font-bold fill-white dark:fill-zinc-900">
                                    {d.key}: {Math.round(totalVal)}{tickSuffix}
                                </text>
                            </g>
                        </g>
                    );
                })}
            </svg>
            <div className="flex justify-between text-[10px] opacity-50 mt-2" style={{ paddingLeft: `${paddingLeft}px`, paddingRight: `${paddingRight}px` }}>
                <span>{sortedData[0]?.key}</span>
                <span>{isPages ? `Total Pages: ${total}` : `Total Time: ${total} mins`}</span>
                <span>{sortedData[sortedData.length - 1]?.key}</span>
            </div>
        </div>
    );
}
