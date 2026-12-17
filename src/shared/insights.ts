import type { Metrics, TokenMetrics } from './metrics.ts';
import { lastMonths } from './time.ts';
import { addDays, breakdownFor, UNKNOWN_MODEL, usageBetween, type Share, type UsagePeriod } from './usage.ts';

export function weeklyUsage(tokens: TokenMetrics) {
  let total = 0;
  let previous = 0;
  let topIncrease: { tool: string; tokens: number } | null = null;
  for (const { tool, activity } of tokens.tools) {
    total += activity.last7;
    previous += activity.previous7;
    const gain = activity.last7 - activity.previous7;
    if (gain > (topIncrease?.tokens ?? 0)) topIncrease = { tool, tokens: gain };
  }
  const missingHistory = !tokens.firstDay || tokens.firstDay > tokens.daily.at(-14)!.date;
  return {
    total, previous, changePercent: previous && !missingHistory ? 100 * (total - previous) / previous : null,
    topIncrease: missingHistory ? null : topIncrease, missingHistory,
    days: tokens.daily.slice(-7).map(({ date, total }) => ({ date, total })),
  };
}

export interface Delta {
  key: string;
  before: number;
  now: number;
  change: number;
}

/** Include disappearing sources as well as new ones. Use raw counts for sorting. */
function changes(current: Share[], prior: Share[]): Delta[] {
  const values = (rows: Share[]) => new Map(rows.map(row => [row.key, row.tokens]));
  const now = values(current), before = values(prior);
  return [...new Set([...now.keys(), ...before.keys()])].filter(key => key !== UNKNOWN_MODEL).map(key => {
    const a = before.get(key) ?? 0, b = now.get(key) ?? 0;
    return { key, before: a, now: b, change: b - a };
  }).filter(row => row.change !== 0).sort((a, b) => Math.abs(b.change) - Math.abs(a.change) || a.key.localeCompare(b.key));
}

export function compareUsage(tokens: TokenMetrics, current: UsagePeriod) {
  const range = current.range;
  if (!range) return null;
  const start = addDays(range.start, -range.days);
  const prior = usageBetween(tokens, 'prior', 'Previous period', start, addDays(range.start, -1));
  const now = breakdownFor(tokens, current);
  const before = breakdownFor(tokens, prior);
  const missingHistory = !tokens.firstDay || tokens.firstDay > start;
  const partialLogs = current.total !== now.known || prior.total !== before.known;
  const change = current.total - prior.total;
  return {
    prior, current, before, now, change, missingHistory, partialLogs,
    growth: prior.total && !missingHistory && !partialLogs ? change / prior.total : null,
    providers: changes(current.providers, prior.providers), models: changes(current.models, prior.models),
  };
}

/** Keep device comparisons out of any shared result. */
export function deviceChanges(tokens: TokenMetrics, range: NonNullable<UsagePeriod['range']>): Delta[] {
  const start = addDays(range.start, -range.days);
  return tokens.machines.map(({ id, daily }) => {
    let before = 0, now = 0;
    for (const [day, total] of Object.entries(daily)) {
      if (day < start || day > range.end) continue;
      if (day < range.start) before += total;
      else now += total;
    }
    return { key: id, before, now, change: now - before };
  }).filter(row => row.before || row.now).sort((a, b) => Math.abs(b.change) - Math.abs(a.change));
}

export function providerMix(tokens: TokenMetrics) {
  const today = tokens.daily.at(-1)!.date;
  const [previousMonth, currentMonth] = lastMonths(today.slice(0, 7), 2);
  const prior = tokens.monthly.find(row => row.month === previousMonth);
  // Machine reporting dates may run ahead of the profile timezone. Stop at today.
  const current = new Map<string, number>();
  let currentTotal = 0;
  for (const day of tokens.daily) {
    if (!day.date.startsWith(currentMonth)) continue;
    currentTotal += day.total;
    for (const [tool, count] of Object.entries(day.byTool)) current.set(tool, (current.get(tool) ?? 0) + count);
  }
  const rows = tokens.tools.map(({ tool }) => {
    const previous = prior?.byTool[tool] ?? 0;
    const now = current.get(tool) ?? 0;
    return { tool, now, previous, share: currentTotal ? now / currentTotal : null, priorShare: prior?.total ? previous / prior.total : null };
  }).filter(row => row.now || row.previous).sort((a, b) => b.now - a.now || b.previous - a.previous);
  return { previousMonth, today, rows };
}

/** The last complete calendar month in the profile timezone. Missing sources have no value. */
export function monthlyRecap({ generatedDate, tokens, github }: Metrics) {
  const [month] = lastMonths(generatedDate.slice(0, 7), 2);
  const index = github?.months.indexOf(month) ?? -1;
  const dated = tokens?.firstDay && tokens.firstDay.slice(0, 7) <= month;
  return {
    month,
    tokens: dated ? (tokens?.monthly.find(row => row.month === month)?.total ?? 0) : null,
    commits: github?.monthly.commits[index] ?? null,
    pulls: github?.monthly.pulls[index] ?? null,
    reviews: github?.monthly.reviews[index] ?? null,
  };
}
