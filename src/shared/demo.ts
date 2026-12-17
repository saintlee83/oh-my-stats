import type { GitHubMetrics, Metrics } from './metrics.ts';
import { lastDays, lastMonths } from './time.ts';
import { computeTokens } from './tokens.ts';
import type { MachineUsage, UsageTuple } from './types.ts';

/** A fictitious report for servers with no public example. The dates move with the demo. */
export function sampleReport(now: Date): Metrics {
  const login = 'sample';
  const today = now.toISOString().slice(0, 10);
  const days: MachineUsage['days'] = {};
  const dates = lastDays(today, 396);
  const months = lastMonths(today.slice(0, 7), 12);
  const monthly: GitHubMetrics['monthly'] = { commits: [], pulls: [], issues: [], reviews: [] };
  const years = new Map<number, GitHubMetrics['years'][number]>();
  const yearGrid = new Map<number, number[]>();
  const languages = ['TypeScript', 'Rust', 'Python'];
  const lines = [34200, 19800, 6000];
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  const logs = (n: number): UsageTuple => [n * 80, n * 35, n * 275, n * 10, n];
  dates.forEach((date, i) => {
    if (i % 9 === 2) return;
    const n = [94, 181, 125, 81, 246, 213, 154][i % 7];
    days[date] = {
      'claude/claude-sonnet': logs(n + (i % 23) + (i >= 389 ? 55 : 0)),
      'codex/gpt-5': logs(30 + i % 83),
      'gemini/gemini-pro': logs(8 + (i * 5) % 43),
    };
  });
  months.forEach((month, i) => {
    const year = Number(month.slice(0, 4));
    const row = years.get(year) ?? { year, commits: 0, pulls: 0, issues: 0, reviews: 0, calendar: 0, hidden: 0 };
    const values = { commits: 48 + (23 * i) % 63, pulls: 6 + i % 7, reviews: 8 + i % 9, issues: 2 + i % 3 };
    const total = sum(Object.values(values));
    for (const key of Object.keys(values) as (keyof typeof values)[]) {
      monthly[key].push(values[key]);
      row[key] += values[key];
    }
    row.calendar += total;
    years.set(year, row);
    const grid = yearGrid.get(year) ?? Array(12).fill(0);
    grid[Number(month.slice(5)) - 1] = total;
    yearGrid.set(year, grid);
  });
  const punch = Array.from({ length: 7 }, (_, i) => Array.from({ length: 24 }, (_, h) => h < 7 || h >= 21 ? 0 : (i * 3 + h) % 24));
  const counts = { commits: sum(monthly.commits), pulls: sum(monthly.pulls), issues: sum(monthly.issues), reviews: sum(monthly.reviews) };
  const calendar = sum(Object.values(counts));
  const zero = { commits: 0, pulls: 0, issues: 0, reviews: 0 };
  const rows = [...years.values()].reverse();
  const github: GitHubMetrics = {
    login, memberSince: dates[0], months, monthly, years: rows, thisYear: rows[0], commitsLast30: 72,
    counts: { ...counts, calendar, attributed: calendar, merged: counts.pulls - 3, comments: 83 },
    yearGrid: [...yearGrid].reverse().map(([year, months]) => ({ year, months })),
    scopes: { personal: counts, org: zero, external: zero },
    activity: {
      through: today, timezone: 'UTC', weekly: 32, previous7: 26,
      years: rows.map(({ year, commits }) => ({
        year, bestStreak: 8, hours: Array.from({ length: 24 }, (_, hour) => hour === 14 ? Math.ceil(commits / 2) : hour === 10 ? Math.floor(commits / 2) : 0),
        languages: languages.map((name, i) => ({ name, count: Math.round(lines[i] * commits / counts.commits) })),
      })),
    },
    rhythm: {
      punch, weekdays: punch.map(sum), peak: { weekday: 2, hour: 17, count: 23 }, persona: 'Day shift', total: sum(punch.map(sum)),
      buckets: (['morning', 'daytime', 'evening', 'night'] as const).map((key, i) => {
        const count = sum(punch.map(row => sum(row.slice((i + 1) % 4 * 6, (i + 1) % 4 * 6 + 6))));
        return { key, label: key, emoji: '', range: ['06–12', '12–18', '18–24', '00–06'][i], count, share: count / sum(punch.map(sum)) };
      }),
    },
    coauthors: { rows: [], coauthored: 0, solo: counts.commits, soloShare: 1, privatePeople: 0, byKind: { ai: 0, bot: 0, person: 0 } },
    languages: languages.map((name, i) => ({ name, lines: lines[i], bytes: lines[i] * 24, personal: lines[i], org: 0, external: 0, gist: 0, share: lines[i] / sum(lines) })),
    languageTotals: { personal: sum(lines), org: 0, external: 0, gist: 0 },
    churn: {
      add: sum(lines), del: sum(lines) / 2, docs: { add: 0, del: 0 }, skipped: 0, bulk: { commits: 0, lines: 0 },
      rows: languages.map((name, i) => ({ name, add: lines[i], del: lines[i] / 2, net: lines[i] / 2 })),
      monthly: months.map(month => ({ month, add: 5000, del: 2500 })),
    },
    pulse: {
      streak: 3, bestStreak: 8, activeDaysYear: 209, busiest: { date: dates[353], count: 24 },
      aiCommits: 0, aiShare: 0, aiAgents: [], aiShareRecent: 0, mergeRate: (counts.pulls - 3) / counts.pulls,
      mergeHours: 4, reviewHours: 1, kinds: [], avgCommitSize: 82, stars: 56, followers: 89, organizations: 0,
    },
    coverage: { reposListed: 18, reposWalked: 18, reposFailed: 0, reposWithCommits: 10, churnDone: 10, churnPending: 0, churnFailed: 0, gists: 0 },
  };
  const price = { input: 0.000003, output: 0.000015, cacheRead: 0.0000003, cacheWrite: null };
  const tokens = computeTokens([{ id: 'sample', days }], { 'claude-sonnet': price, 'gpt-5': price, 'gemini-pro': price }, 'UTC', now, github.commitsLast30);
  return {
    generatedDate: today, timezone: 'UTC', github, tokens,
    profile: { login, name: 'Sample developer', title: null, company: null, location: null, bio: null, status: null, avatar: null },
  };
}
