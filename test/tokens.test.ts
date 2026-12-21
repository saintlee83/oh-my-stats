import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildCards, CARD_LINES, CARD_WIDTH, cardContent } from '../src/shared/render/cards.ts';
import { renderDashboard } from '../src/shared/render/svg.ts';
import { computeTokens } from '../src/shared/tokens.ts';
import { monthlyRecap, providerMix, weeklyUsage } from '../src/shared/insights.ts';
import { usageBetween, usageWindow } from '../src/shared/usage.ts';
import type { MachineUsage, PriceTable, UsageTuple } from '../src/shared/types.ts';
import { displayWidth } from '../src/shared/format.ts';
import { githubMetrics } from './fixtures.ts';

const NOW = new Date('2026-11-09T05:00:00Z');
const TZ = 'Asia/Seoul';
const PRICES: PriceTable = {
  'claude-opus-5-5': { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
  'gpt-6-astra': { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
};

const compute = (machines: MachineUsage[], commits: number | null = null) => {
  const tokens = computeTokens(machines, PRICES, TZ, NOW, commits);
  assert.ok(tokens);
  return tokens;
};
const tool = (tokens: NonNullable<ReturnType<typeof computeTokens>>, name: string) => tokens.tools.find((row) => row.tool === name)!;

const laptop = (): MachineUsage => ({
  id: 'a'.repeat(16),
  days: {
    '2026-10-20': { 'claude/claude-opus-5-5': [1, 1, 8, 0, 3], 'codex/gpt-6-astra': [2, 2, 6, 0, 4] },
    '2026-11-09': { 'claude/claude-opus-5-5': [5, 0, 0, 0, 1], 'codex/gpt-6-astra': [7, 0, 0, 0, 1] },
  },
  totals: {
    claude: { scope: 'machine', total: 1000, asOf: '2026-11-08', models: { 'claude-opus-5-5': [100, 100, 800, 0] }, daily: { '2026-10-20': 600 } },
    codex: { scope: 'account', total: 500, asOf: '2026-11-08', daily: { '2026-10-20': 400, '2026-08-01': 100 } },
  },
});

const desktop = (): MachineUsage => ({
  id: 'b'.repeat(16),
  days: {
    '2026-10-20': { 'codex/gpt-6-astra': [1, 1, 8, 0, 2] },
    '2026-11-09': { 'claude/claude-opus-5-5': [3, 0, 0, 0, 1], 'codex/gpt-6-astra': [4, 0, 0, 0, 1] },
  },
  totals: {
    claude: { scope: 'machine', total: 200, asOf: '2026-11-08', models: { 'claude-opus-5-5': [10, 10, 180, 0] }, daily: { '2026-10-20': 150 } },
    // Same Codex account, reporting the same number from another machine.
    codex: { scope: 'account', total: 500, asOf: '2026-11-08', daily: { '2026-10-20': 400, '2026-08-01': 100 } },
  },
});

test('totals come from logs only: a Claude figure adds nothing, a Codex account figure is shown apart', () => {
  const tokens = compute([laptop(), desktop()]);
  const strip = (machine: MachineUsage): MachineUsage => ({ ...machine, totals: undefined });
  const bare = compute([strip(laptop()), strip(desktop())]);
  assert.deepEqual([tokens.total, tokens.dated, tokens.monthly], [bare.total, bare.dated, bare.monthly], 'no tool figure changes a total or a day');
  assert.equal(tokens.total, 49);
  assert.equal(tool(tokens, 'claude').total, 18, '10 + 5 + 3 logged, never the 600 a day its figure says');
  assert.equal(tool(tokens, 'claude').account, null);
  assert.equal(tool(tokens, 'claude').machines, 2);
  assert.equal(tool(tokens, 'codex').total, 31, '10 + 7 + 10 + 4');
  assert.deepEqual(tool(tokens, 'codex').account, { total: 500, asOf: '2026-11-08' });
  assert.equal(tokens.monthly.find((row) => row.month === '2026-08'), undefined, 'account days are no dated usage');
  assert.deepEqual(tokens.dated.find((row) => row.date === '2026-10-20')?.byTool, { claude: 10, codex: 20 });
});

test('a machine that lags behind cannot lower an account figure', () => {
  const behind = desktop();
  behind.totals!.codex = { scope: 'account', total: 300, asOf: '2026-10-01', daily: { '2026-08-01': 90 } };
  assert.deepEqual(tool(compute([laptop(), behind]), 'codex').account, { total: 500, asOf: '2026-11-08' });
});

test('model split comes from logs on every machine', () => {
  const tokens = compute([laptop(), desktop()]);
  assert.equal(tokens.models.find((row) => row.model === 'gpt-6-astra')?.total, 31, '10 + 7 + 10 + 4');
  assert.equal(tokens.models.reduce((sum, row) => sum + row.total, 0), tokens.total);
});

test('tokens per machine add up for the owner view', () => {
  const tokens = compute([laptop(), desktop()]);
  const ids = tokens.machines.map((row) => row.id);
  assert.deepEqual(ids.sort(), ['a'.repeat(16), 'b'.repeat(16)]);
  assert.equal(tokens.machines.find((row) => row.id === 'a'.repeat(16))?.total, 32, 'its own logs');
});

test('months add up to the total', () => {
  const tokens = compute([laptop(), desktop()]);
  const months = tokens.monthly.reduce((sum, row) => sum + row.total, 0);
  assert.equal(months, tokens.total);
  assert.deepEqual(tokens.monthly.find((row) => row.month === '2026-10')?.byTool, { claude: 10, codex: 20 });
});

test('cost covers what is known, and an account total adds no invented cost', () => {
  const tokens = compute([laptop(), desktop()]);
  assert.equal(tokens.cost, 10 + 17, 'logged input and output at the list price');
  assert.deepEqual(tokens.unpricedModels, []);
});

test('with logs alone, machines simply add up', () => {
  const machine = (id: string): MachineUsage => ({ id, days: { '2026-11-01': { 'claude/claude-opus-5-5': [1, 2, 3, 4, 1] } } });
  const tokens = compute([machine('a'.repeat(16)), machine('b'.repeat(16))]);
  assert.equal(tokens.total, 20);
});

test('no data at all means no token metrics', () => {
  assert.equal(computeTokens([], PRICES, TZ, NOW, null), null);
  assert.equal(computeTokens([{ id: 'a'.repeat(16), days: {} }], PRICES, TZ, NOW, null), null);
});

test('weekly change and calendar-month comparisons follow the profile date across New Year', () => {
  // Already Jan 2 in Seoul. The uploaded Jan 3 row must not influence month-to-date shares.
  const data: MachineUsage = { id: 'mac', days: {
    '2026-12-20': { 'pi/m': [100, 0, 0, 0, 1] },
    '2026-12-31': { 'pi/m': [50, 0, 0, 0, 1] },
    '2027-01-01': { 'pi/m': [20, 0, 0, 0, 1] },
    '2027-01-02': { 'codex/m': [80, 0, 0, 0, 1] },
    '2027-01-03': { 'codex/m': [1000, 0, 0, 0, 1] },
  } };
  const tokens = computeTokens([data], {}, TZ, new Date('2027-01-01T16:00:00Z'), null)!;
  const week = weeklyUsage(tokens);
  assert.deepEqual([week.total, week.previous, week.changePercent, week.topIncrease], [150, 100, 50, { tool: 'codex', tokens: 80 }]);
  assert.deepEqual(week.days.map(d => d.total), [0, 0, 0, 0, 50, 20, 80]);
  assert.deepEqual(providerMix(tokens), { previousMonth: '2026-12', today: '2027-01-02', rows: [
    { tool: 'codex', now: 80, previous: 0, share: 0.8, priorShare: 0 },
    { tool: 'pi', now: 20, previous: 150, share: 0.2, priorShare: 1 },
  ] });
  const metrics = { ...metricsFor([]), generatedDate: '2027-01-02', tokens };
  assert.deepEqual(monthlyRecap(metrics), { month: '2026-12', tokens: 150, commits: 5, pulls: 1, reviews: 0 });
  assert.equal(monthlyRecap({ ...metrics, github: null }).commits, null);
});

test('every day with usage is kept, and each year is summed up on its own', () => {
  const days = (dates: string[], tuple: number[]) => Object.fromEntries(dates.map((date) => [date, { 'claude/claude-opus-5-5': tuple }]));
  const tokens = compute([{
    id: 'a'.repeat(16),
    days: {
      ...days(['2025-12-30', '2025-12-31', '2026-01-01', '2026-01-02', '2026-01-03', '2026-03-10'], [1, 1, 8, 0, 2]),
      '2026-03-11': { 'claude/claude-opus-5-5': [2, 2, 16, 0, 3], 'codex/gpt-6-astra': [5, 0, 0, 0, 1], 'local-ai/unpriced': [70, 0, 0, 0, 1] },
    },
  }]);
  assert.deepEqual(tokens.dated.map((day) => [day.date, day.total]), [
    ['2025-12-30', 10], ['2025-12-31', 10],
    ['2026-01-01', 10], ['2026-01-02', 10], ['2026-01-03', 10], ['2026-03-10', 10], ['2026-03-11', 95],
  ], 'days without usage are left out');
  assert.deepEqual(tokens.dated.at(-1)?.byTool, { claude: 20, codex: 5, 'local-ai': 70 });
  assert.equal(tokens.dated.reduce((sum, day) => sum + day.total, 0), tokens.monthly.reduce((sum, month) => sum + month.total, 0));

  assert.deepEqual(tokens.years.map((row) => row.year), [2026, 2025], 'newest first');
  const [y2026, y2025] = tokens.years;
  assert.deepEqual([y2026.total, y2026.activeDays, y2026.bestStreak, y2026.messages], [135, 5, 3, 13]);
  assert.deepEqual(y2026.peak, { date: '2026-03-11', total: 95 });
  assert.deepEqual(y2026.byTool, { claude: 60, codex: 5, 'local-ai': 70 });
  assert.deepEqual(y2026.models, [
    { tool: 'local-ai', model: 'unpriced', total: 70 }, { tool: 'claude', model: 'claude-opus-5-5', total: 60 }, { tool: 'codex', model: 'gpt-6-astra', total: 5 },
  ]);
  assert.equal(y2026.cost, 12 + 5, 'input and output of the priced models; the unpriced one adds nothing');
  assert.deepEqual([y2025.total, y2025.activeDays, y2025.bestStreak], [20, 2, 2], 'a run across New Year is cut at the year');
});

test('each day names the models its logs name, and a model reached through two tools counts once', () => {
  const tokens = compute([laptop(), desktop()]);
  const day = (date: string) => tokens.dated.find((row) => row.date === date)!;
  assert.deepEqual([day('2026-10-20').total, day('2026-10-20').byTool], [30, { claude: 10, codex: 20 }]);
  assert.deepEqual(day('2026-10-20').byModel, { 'claude-opus-5-5': 10, 'gpt-6-astra': 20 });
  assert.deepEqual(day('2026-11-09').byModel, { 'claude-opus-5-5': 8, 'gpt-6-astra': 11 }, 'both machines’ logs together');
  assert.deepEqual(tokens.daily.at(-1), { date: '2026-11-09', total: 19, byTool: { claude: 8, codex: 11 }, byModel: { 'claude-opus-5-5': 8, 'gpt-6-astra': 11 } });

  // A name from an upload may be one that every object has. It is counted like any other.
  const odd = compute([{ id: 'c'.repeat(16), days: { '2026-11-09': { 'claude/constructor': [1, 0, 0, 0, 1], 'amp/constructor': [2, 0, 0, 0, 1], 'amp/toString': [4, 0, 0, 0, 1] } } }]);
  assert.deepEqual(Object.entries(odd.dated[0].byModel), [['constructor', 3], ['toString', 4]]);
});

test('an account figure alone invents no usage, weekly growth or monthly activity', () => {
  const tokens = compute([{ id: 'one', days: {}, totals: { codex: { scope: 'account', total: 12345, asOf: null } } }]);
  assert.equal(weeklyUsage(tokens).changePercent, null);
  assert.equal(weeklyUsage(tokens).topIncrease, null);
  assert.deepEqual(providerMix(tokens).rows, []);
  assert.equal(monthlyRecap({ ...metricsFor([]), tokens }).tokens, null);
  assert.equal(tokens.total, 0);
  assert.deepEqual(tool(tokens, 'codex').account, { total: 12345, asOf: null });
});

test('new weekly activity without baseline history does not claim a measured provider increase', () => {
  const tokens = compute([{ id: 'one', days: { '2026-11-09': { 'pi/m': [2, 2, 3, 4, 1] } } }]);
  const week = weeklyUsage(tokens);
  assert.equal(week.total, 11);
  assert.equal(week.missingHistory, true);
  assert.equal(week.topIncrease, null);
  assert.equal(week.changePercent, null);
  assert.equal(tokens.fresh, 4);
});

test('uncached tokens per commit use the last 30 days of logs', () => {
  assert.equal(compute([laptop()], 5).last30.perCommit, (2 + 4 + 5 + 7) / 5);
  assert.equal(compute([laptop()], 0).last30.perCommit, null);
});

const metricsFor = (machines: MachineUsage[], github = githubMetrics()) => ({
  generatedDate: '2026-11-09',
  timezone: TZ,
  profile: { login: 'octo', name: null, title: null, company: null, location: null, bio: null, status: null, avatar: null },
  github,
  tokens: computeTokens(machines, PRICES, TZ, NOW, github.commitsLast30),
});

test('every card fits the pinned preview, at any scale', () => {
  const huge = { '2026-11-09': { 'claude/claude-opus-5-5-with-a-long-suffix': [1e12, 1e12, 3e13, 1e12, 1] as UsageTuple } };
  const cards = buildCards(metricsFor([{ id: 'a'.repeat(16), days: huge, totals: { codex: { scope: 'account', total: 26_310_000_000_000, asOf: null } } }]));
  assert.equal(cards.length, 7);
  for (const card of cards) {
    assert.ok(card.hero.length <= CARD_LINES, card.key);
    for (const line of card.hero) assert.ok(displayWidth(line) <= CARD_WIDTH, `${card.key}: ${line}`);
    assert.ok(card.title.length <= 60, card.title);
  }
});

test('cards and the dashboard state how far each number reaches', () => {
  const metrics = metricsFor([laptop(), desktop()]);
  const tokensCard = buildCards(metrics).find((card) => card.key === 'tokens')!;
  const text = cardContent(tokensCard, '2026-11-09');
  assert.match(text, /local logs, 2 machines/);
  assert.match(text, /500 to 2026-11-08/, 'the account figure, apart from the total');
  assert.doesNotMatch(text, /Model unknown/);
  const svg = renderDashboard(metrics);
  assert.ok(svg.includes('Codex from logs on 2 machines, Claude Code from logs on 2 machines'));
  assert.ok(!/NaN|undefined|Infinity/.test(svg));
});

test('the headline is this year, with lifetime beneath it', () => {
  const svg = renderDashboard(metricsFor([]));
  assert.ok(svg.includes('>3,729</text>'));
  assert.ok(svg.includes('contributions in 2026'));
  assert.ok(svg.includes('4,671 lifetime contributions'));
  const [card] = buildCards(metricsFor([]));
  assert.equal(card.title, '⚡ Contributions: 3.7k in 2026 · 4.7k lifetime');
});

test('text from an upload is escaped in the dashboard', () => {
  const github = githubMetrics({ languages: [{ name: 'A<script>&"', lines: 5, bytes: 1, share: 1, personal: 5, org: 0, external: 0, gist: 0 }] });
  const svg = renderDashboard(metricsFor([], github));
  assert.ok(!svg.includes('<script>'));
  assert.ok(svg.includes('A&lt;script&gt;&amp;&quot;'));
});

test('provider activity compares disjoint weeks and averages only logged responses', () => {
  const sample: MachineUsage = {
    id: 'one',
    days: {
      '2026-11-09': { 'gemini/gemini-flash': [20, 1, 4, 0, 1] },
      '2026-11-03': { 'gemini/gemini-flash': [10, 0, 0, 0, 1] },
      '2026-11-02': { 'gemini/gemini-flash': [1, 1, 0, 0, 1] },
      '2026-10-27': { 'gemini/gemini-flash': [3, 0, 0, 0, 1] },
      '2026-10-10': { 'gemini/gemini-flash': [100, 0, 0, 0, 1] },
    },
    totals: { codex: { scope: 'account', total: 50, asOf: '2026-11-09', daily: { '2026-11-09': 50 } } },
  };
  const metrics = computeTokens([sample], { 'gemini/gemini-flash': PRICES['gpt-6-astra'] }, TZ, NOW, null)!;
  assert.deepEqual(tool(metrics, 'gemini').activity, { last7: 35, previous7: 5, activeDays30: 4, responses30: 4, tokensPerResponse30: 10 });
  assert.equal(tool(metrics, 'gemini').cost, 136);
  assert.equal(tool(metrics, 'codex').activity.tokensPerResponse30, null);
  assert.equal(tool(metrics, 'codex').activity.last7, 0, 'its account days are no activity');
  const other: MachineUsage = { id: 'two', days: { '2026-11-09': {
    'local/one': [1, 0, 0, 0, 1], 'second/two': [2, 0, 0, 0, 1], 'third/three': [3, 0, 0, 0, 1],
  } } };
  const rendered = metricsFor([sample, other]);
  assert.match(renderDashboard(rendered), /Others/);
  assert.match(buildCards(rendered).find(c => c.key === 'tokens')!.details.join('\n'), /PROVIDER ACTIVITY[\s\S]*Gemini CLI/);
});

test('device periods use each machine’s own logs', () => {
  const a = laptop();
  a.days['2026-10-01'] = { 'pi/local': [50, 0, 0, 0, 1] };
  a.days['2026-11-10'] = { 'pi/local': [9, 0, 0, 0, 1] };
  const b = desktop();
  const metrics = compute([a, b]);
  // Each month holds the dated tokens a machine logged, as its last 7 and 30 days do.
  assert.deepEqual(metrics.machines, [
    { id: a.id, total: 91, last7: 12, last30: 32, daily: { '2026-10-01': 50, '2026-10-20': 20, '2026-11-09': 12, '2026-11-10': 9 }, monthly: [{ month: '2026-10', total: 70 }, { month: '2026-11', total: 21 }] },
    { id: b.id, total: 17, last7: 7, last30: 17, daily: { '2026-10-20': 10, '2026-11-09': 7 }, monthly: [{ month: '2026-10', total: 10 }, { month: '2026-11', total: 7 }] },
  ]);
  assert.equal(metrics.total, metrics.machines.reduce((s, row) => s + row.total, 0));
});
