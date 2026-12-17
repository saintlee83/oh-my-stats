import assert from 'node:assert/strict';
import { test } from 'node:test';
import { costBoard } from '../src/server/boards.ts';
import { personalBests, rankBoard, rankingPeriod } from '../src/server/rankings.ts';
import { embedMarkup, presetParts, selectionPath } from '../src/shared/embed.ts';
import { compareUsage, deviceChanges } from '../src/shared/insights.ts';
import { availableComponents } from '../src/shared/render/svg.ts';
import { recaps, renderWrapped } from '../src/shared/render/wrapped.ts';
import { sampleReport } from '../src/shared/demo.ts';
import { computeTokens } from '../src/shared/tokens.ts';
import { breakdownFor, selectedPeriod, usageBetween, usageWindow } from '../src/shared/usage.ts';
import type { MachineUsage } from '../src/shared/types.ts';
import { githubMetrics } from './fixtures.ts';
import { api, app, fakeCache, MACHINE_A, MACHINE_B, machine, octo, ORIGIN, published, SECRET_NAME, signIn, upload, webLogin, webPost } from './harness.ts';

const now = new Date('2026-11-09T05:00:00Z');
const price = { input: 0.000001, output: 0.000002, cacheRead: 0.0000002, cacheWrite: null };
const compute = (...machines: MachineUsage[]) => computeTokens(machines, { known: price }, 'UTC', now, null)!;

test('a connection, interrupted batch, rejection, retry, empty sync and populated sync are distinct and stay private', async () => {
  const context = app();
  const cookie = await webLogin(context);
  const dashboard = async () => (await context.call('/me', { headers: { cookie } })).text();
  assert.match(await dashboard(), /Connect your first machine/);
  const token = await signIn(context);
  const sync = (data: unknown) => context.call('/v1/usage', api(token, 'PUT', data));
  const state = async () => {
    const me = await (await context.call('/v1/me', api(token, 'GET'))).json() as { public: boolean; machines: { lastSyncedAt: string | null; syncIssue: string | null }[] };
    assert.equal(me.public, false);
    return me.machines[0];
  };
  assert.equal((await state()).lastSyncedAt, null);
  assert.match(await dashboard(), /Machine connected · Ready to sync/);
  const heartbeat = { machine: machine(MACHINE_A), days: {}, canCollectGitHub: false };
  assert.equal((await sync({ ...heartbeat, moreBatches: true })).status, 200);
  assert.equal((await state()).lastSyncedAt, null);
  assert.equal((await sync(heartbeat)).status, 200);
  assert.equal((await state()).lastSyncedAt, now.toISOString());
  assert.match(await dashboard(), /No usage records found/);
  context.setTime('2026-11-09T09:02:00Z');
  assert.equal((await sync({ ...heartbeat, days: { invalid: {} } })).status, 400);
  assert.equal((await state()).syncIssue, 'invalid');
  assert.equal((await state()).lastSyncedAt, now.toISOString());
  assert.match(await dashboard(), /Usage sync failed[\s\S]*Retry[\s\S]*oms sync/);
  assert.equal((await sync(upload(MACHINE_A))).status, 200);
  const page = await dashboard();
  assert.match(page, /Last successful sync <time dateTime="2026-11-09T09:02:00.000Z"/i);
  assert.match(page, /href="#github-setup">Connect GitHub activity/);
  assert.doesNotMatch(page, /Usage sync failed|No usage records found/);
  assert.equal((await state()).syncIssue, null);
  assert.equal((await context.call('/u/octo')).status, 404);
  await signIn(context);
  assert.match(await dashboard(), /2026-11-09T09:02:00.000Z/);
});

test('the landing preview uses a combined public report or a clearly labeled sample and never a lone podium', async () => {
  const { context, token } = await published({ cache: fakeCache() });
  const landing = async () => (await context.call('/')).text();
  assert.equal((await context.call('/v1/github', api(token, 'PUT', githubMetrics()))).status, 200);
  const live = await landing();
  assert.match(live, /href="#setup">Get started[\s\S]*href="\/u\/octo">View live demo[\s\S]*Public report · @octo[\s\S]*AI usage · Last 7 days[\s\S]*3,729[\s\S]*class="terminal"/);
  assert.doesNotMatch(live, /Top of the rankings|<span class="place" data-place="1"|Sample report/);
  await context.call('/v1/me', api(token, 'PATCH', { public: false }));
  const sample = await landing();
  assert.match(sample, /href="\/demo">View live demo[\s\S]*Sample report/);
  assert.doesNotMatch(sample, /@octo|\/u\/octo/);
  assert.match(await (await context.call('/demo')).text(), /Sample report[\s\S]*AI Usage[\s\S]*GitHub[\s\S]*Cards/);
});

test('the seven-day model denominator is 25.6B, with no invented day or duplicate account total', () => {
  const B = 1_000_000_000;
  const totals = { codex: { scope: 'account' as const, total: 30 * B, asOf: '2026-11-09', daily: { '2026-11-05': 25.6 * B } } };
  const tokens = compute(
    { id: 'a', totals, days: { '2026-11-05': { 'codex/known': [B, B, 11 * B, 0.5 * B, 2] } } },
    { id: 'b', totals, days: { '2026-11-05': { 'codex/missing': [B, 0.4 * B, 5 * B, 0, 1] } } },
  );
  assert.equal(tokens.total, 30 * B);
  assert.equal(tokens.undated, 4.4 * B);
  assert.equal(tokens.dated.length, 1);
  const week = usageWindow(tokens, 7);
  assert.equal(week.named, 19.9 * B);
  assert.deepEqual(week.models.map(row => [row.key, row.tokens]), [['known', 13.5 * B], ['missing', 6.4 * B], ['Model unknown', 5.7 * B]]);
  assert.equal(week.models[0].share, 13.5 / 25.6);
  assert.equal(week.providers[0].share, 1);
  const values = breakdownFor(tokens, week);
  assert.equal(values.nonCache, 3.4 * B);
  assert.equal(values.cacheHitRate, 16 / 18.5);
  assert.equal(values.cacheReadShare, 16 * B / (19.9 * B));
  assert.equal(values.priced, 13.5 * B);
  assert.deepEqual(values.unpriced, ['missing']);
  assert.equal(values.cost, 5700);
});

test('custom dates are inclusive and invalid ranges cannot create an unbounded chart', () => {
  const tokens = compute({ id: 'a', days: {
    '2024-02-29': { 'pi/known': [30, 60, 0, 0, 1] },
    '2026-11-06': { 'pi/missing': [4, 6, 0, 8, 2] },
    '2026-11-07': { 'pi/known': [15, 6, 0, 0, 1] },
  } });
  const select = (dates: string) => selectedPeriod(tokens, new URLSearchParams(`range=custom&${dates}`));
  const leap = select('from=2024-02-29&to=2024-02-29');
  assert.equal(leap.period.range?.days, 1);
  assert.equal(leap.period.total, 90);
  const two = select('from=2026-11-06&to=2026-11-07');
  assert.equal(two.period.total, 39);
  assert.equal(breakdownFor(tokens, two.period).nonCache, 31);
  for (const dates of ['from=2026-02-30&to=2026-03-01', 'from=2026-11-07&to=2026-11-06', 'from=2026-11-09&to=2026-11-10', 'from=0000-01-01&to=2026-11-08', 'from=bad', '']) {
    assert.match(select(dates).error!, /Choose a valid range/);
  }
});

test('insights use adjacent equal periods, absolute changes, known response counts, partial coverage and zero baselines', () => {
  const tokens = compute({ id: 'a', days: {
    '2026-10-01': { 'pi/known': [10, 0, 0, 0, 1] },
    '2026-10-27': { 'pi/known': [900, 0, 0, 0, 1] },
    '2026-11-02': { 'claude/missing': [100, 0, 0, 0, 1] },
    '2026-11-03': { 'claude/missing': [50, 10, 140, 0, 2] },
    '2026-11-09': { 'codex/known': [50, 0, 0, 0, 1] },
  } });
  const comparison = compareUsage(tokens, usageWindow(tokens, 7))!;
  assert.deepEqual(comparison.prior.range, { start: '2026-10-27', end: '2026-11-02', days: 7 });
  assert.equal(comparison.growth, -0.75);
  assert.equal(comparison.now.perResponse, 250 / 3);
  assert.equal(comparison.before.perResponse, 500);
  assert.equal(comparison.now.cacheReadShare, 140 / 250);
  assert.deepEqual(comparison.providers.map(row => [row.key, row.change]), [['pi', -900], ['claude', 100], ['codex', 50]]);
  assert.equal(comparison.models[0].change, -850);
  assert.deepEqual(deviceChanges(tokens, comparison.current.range!), [{ key: 'a', now: 250, before: 1000, change: -750 }]);
  const zero = compareUsage(tokens, usageBetween(tokens, 'one', 'One day', '2026-11-09', '2026-11-09'))!;
  assert.equal(zero.growth, null);
  assert.equal(zero.missingHistory, false);
  const partial = compute({ id: 'a', days: {}, totals: { codex: { scope: 'account', total: 5000, asOf: '2026-11-09', daily: { '2026-11-02': 900, '2026-11-08': 200 } } } });
  const incomplete = compareUsage(partial, usageWindow(partial, 7))!;
  assert.equal(incomplete.partialLogs, true);
  assert.equal(incomplete.missingHistory, true);
  assert.equal(incomplete.growth, null);
});

test('pilot boards rank public output, distinct dates and streaks with ties, clipping, model filters and visibility changes', async () => {
  const context = app({}, { 'gh-token': octo, b: { id: 2, login: 'bee' }, c: { id: 3, login: 'cee' }, 'web-token': octo });
  const { db } = context.deps;
  const week = rankingPeriod('7', now);
  const rank = (score: 'active-days' | 'streak' | 'output', provider: string | null = null, model: string | null = null) =>
    rankBoard(db, week, { kind: 'public' }, { score, provider, model });
  assert.equal((await rank('output')).users.length, 0);
  const put = async (user: string, days: string[]) => {
    const response = await context.call('/v1/auth/token', api(null, 'POST', { githubToken: user, machine: machine(MACHINE_A) }));
    const { token } = await response.json() as { token: string };
    const entries = Object.fromEntries(days.map(day => [day, { 'pi/known': [1, 2, 12, 0, 1], 'codex/missing': [5, 1, 2, 0, 1] }]));
    await context.call('/v1/usage', api(token, 'PUT', { machine: machine(MACHINE_A), days: entries }));
    await context.call('/v1/me', api(token, 'PATCH', { public: true }));
    return token;
  };
  const a = await put('gh-token', ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-07']);
  const single = await (await context.call('/rankings?days=7&sort=active-days')).text();
  assert.match(single, /Reported activity[\s\S]*@octo[\s\S]*Personal bests/);
  assert.doesNotMatch(single, /<span class="place"|<th class="rank">/);
  const b = await put('b', ['2026-11-04', '2026-11-07', '2026-11-08']);
  await put('c', ['2026-11-03']);
  const rows = async (board: ReturnType<typeof rank>) => (await board).users.map(row => [row.label, row.tokens, row.rank]);
  assert.deepEqual(await rows(rank('output')), [['bee', 9, 1], ['octo', 9, 1], ['cee', 3, 3]]);
  assert.deepEqual(await rows(rank('streak')), [['bee', 2, 1], ['octo', 2, 1], ['cee', 1, 3]]);
  assert.deepEqual(await rows(rank('active-days')), [['bee', 3, 1], ['octo', 3, 1], ['cee', 1, 3]]);
  assert.equal((await rank('output', 'pi')).users[0].tokens, 6);
  assert.equal((await rank('output', null, 'missing')).users[0].tokens, 3);
  assert.equal((await rank('streak', 'pi', 'missing')).users.length, 0);
  assert.equal((await context.call('/rankings?model=invalid%3C')).status, 400);
  const filtered = await (await context.call('/rankings?days=7&provider=pi&model=known&sort=output')).text();
  assert.match(filtered, /days=30&amp;provider=pi&amp;model=known&amp;sort=output/);
  assert.match(filtered, /<strong>6<\/strong>/);
  const best = await personalBests(db, '1', '2026-11-09');
  assert.deepEqual({ ...best }, { day: '2026-11-02', n: 23, week: 92, streak: 3 });
  await context.call('/v1/me', api(b, 'PATCH', { public: false }));
  assert.equal((await rank('active-days')).position.participants, 2);
  await context.call('/v1/me', api(a, 'PATCH', { public: false }));
  const page = await (await context.call('/rankings?sort=streak', { headers: { cookie: await webLogin(context) } })).text();
  assert.match(page, /Only you see these records · Best day 23 tokens/);
  assert.doesNotMatch(page, /href="\/u\/octo"/);
  assert.doesNotMatch(await (await context.call('/rankings?sort=streak')).text(), /Only you see these records/);
});

test('cost comparisons show both coverage denominators and activity boards count duplicate account days once', async () => {
  const context = app();
  for (const id of [MACHINE_A, MACHINE_B]) {
    const token = await signIn(context, id);
    const days = id === MACHINE_A ? { '2026-11-09': { 'codex/known': [5000, 0, 0, 0, 1], 'codex/unpriced': [5000, 0, 0, 0, 1] } } : {};
    const totals = { codex: { scope: 'account', total: 50000, asOf: '2026-11-09', daily: { '2026-11-07': 10000, '2026-11-08': 5000, '2026-11-09': 5000 } } };
    await context.call('/v1/usage', api(token, 'PUT', { machine: machine(id), days, totals }));
    await context.call('/v1/me', api(token, 'PATCH', { public: true }));
  }
  const period = rankingPeriod('7', now);
  const { db } = context.deps;
  const board = await costBoard(db, { known: price }, period);
  assert.deepEqual(board.coverage, [{ logged: 10000, priced: 5000, reported: 20000 }]);
  assert.equal(board.partial, true);
  const filtered = await costBoard(db, { known: price }, period, { model: 'known' });
  assert.deepEqual(filtered.coverage, [{ logged: 5000, priced: 5000, reported: null }]);
  for (const score of ['streak', 'active-days'] as const) {
    const active = await rankBoard(db, period, { kind: 'public' }, { score });
    assert.equal(active.users[0].tokens, 3);
  }
});

test('linked card markup, SVG and its alternative describe exactly the same components in order', async () => {
  const cache = fakeCache();
  const { context, token } = await published({ cache });
  await context.call('/v1/github', api(token, 'PUT', githubMetrics()));
  const parts = availableComponents(sampleReport(now));
  assert.ok(presetParts('Compact', parts).length < presetParts('Standard', parts).length);
  assert.ok(presetParts('Standard', parts).length < presetParts('Full', parts).length);
  const path = selectionPath('public', 'octo', 'catppuccin', ['tokens', 'contributions']);
  const markup = embedMarkup(ORIGIN + '/u/octo', ORIGIN + path, 'Usage & contributions');
  assert.equal(markup.markdown, `[![Usage & contributions](${ORIGIN}${path})](${ORIGIN}/u/octo)`);
  assert.match(markup.html, /href="https:\/\/stats.example\/u\/octo"><img src=".*parts=tokens,contributions&amp;theme=catppuccin" alt="Usage &amp; contributions"/);
  const response = await context.call(path);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const svg = await response.text();
  assert.match(svg, /--surface:#1e1e2e/);
  assert.match(svg, /AI token trace[\s\S]*lifetime contributions/);
  assert.doesNotMatch(svg, /Top languages|Weekly AI usage/);
  assert.doesNotMatch(svg, new RegExp(`${MACHINE_A}|${SECRET_NAME}`));
  for (const invalid of ['tokens,tokens', '', 'not-real', 'tokens,profile,constructor']) {
    assert.equal((await context.call('/u/octo/readme.svg?parts=' + invalid)).status, 404);
  }
  assert.equal(cache.store.has(ORIGIN + path), false);
});

test('Developer Wrapped omits unchecked fields from the drawing and description, respects year cutoffs and has no lifetime fallback', async () => {
  const metrics = sampleReport(now);
  const [report, previous] = recaps(metrics);
  assert.equal(report.year, 2026);
  assert.equal(previous.year, 2025);
  assert.match(report.period, /Year to date · 2026-01-01 – 2026-11-09/);
  const selected = renderWrapped('sample', report, ['pulls', 'commits'], 'nord');
  assert.match(selected, /Pull requests/);
  assert.match(selected, /Commits/);
  assert.doesNotMatch(selected, /AI tokens|Favorite|streak|TypeScript|claude|coding hour|Active AI days/i);
  const hours = renderWrapped('sample', report, ['hours'], 'nord');
  assert.match(hours, /Peak coding hour by commits/);
  assert.equal(hours.match(/width="13"/g)?.length, 24);
  assert.doesNotMatch(hours, /Top languages|pull requests|AI tokens|Longest streak/i);
  assert.doesNotMatch(selected, /width="13"/);
  const historical = recaps({ ...metrics, tokens: null, github: githubMetrics() })[0];
  assert.ok(!historical.fields.some(f => ['languages', 'hours', 'tokens', 'streak'].includes(f.key)));
  const { context, token } = await published();
  const path = selectionPath('public', 'octo', 'dracula', ['tokens'], 2026);
  const svg = await (await context.call(path)).text();
  assert.match(svg, /Dated AI tokens/);
  assert.doesNotMatch(svg, /Claude Code|claude-opus|streak|responses/);
  assert.equal((await context.call(path.replace('2026', '2025'))).status, 404);
  assert.equal((await context.call(path.replace('include=tokens', 'include='))).status, 404);
  await context.call('/v1/me', api(token, 'PATCH', { public: false }));
  assert.equal((await context.call(path)).status, 404);
});

test('another location cannot refresh a cached image or report beyond five minutes after unpublishing', async () => {
  const { context, token } = await published({ cache: fakeCache() });
  const otherEdge = app({ db: context.deps.db, cache: fakeCache() });
  const image = '/u/octo/dashboard.svg';
  const page = '/u/octo';
  for (const path of [image, page, '/', '/sitemap.xml']) assert.equal((await otherEdge.call(path)).status, 200);
  await context.call('/v1/me', api(token, 'PATCH', { public: false }));
  assert.equal((await context.call(image)).status, 404);
  otherEdge.setTime('2026-11-09T05:04:59.000Z');
  const cached = await otherEdge.call(image);
  assert.equal(cached.status, 200);
  assert.equal(cached.headers.get('cache-control'), 'public, max-age=1');
  assert.equal(cached.headers.has('x-oms-cached-at'), false);
  assert.equal((await otherEdge.call(page)).status, 200);
  assert.doesNotMatch(await (await otherEdge.call('/rankings')).text(), /href="\/u\/octo"/);
  otherEdge.setTime('2026-11-09T05:05:00.000Z');
  for (const path of [image, page]) assert.equal((await otherEdge.call(path)).status, 404);
  for (const path of ['/', '/sitemap.xml']) assert.doesNotMatch(await (await otherEdge.call(path)).text(), /\/u\/octo/);
});

test('a response without a model ID keeps its breakdown but cannot win favorite model', () => {
  const tokens = compute({ id: 'a', days: { '2026-11-08': { 'pi/unknown': [5, 1, 30, 4, 1], 'pi/known': [1, 1, 0, 0, 1] } } });
  for (const range of ['all', '7']) {
    const { period } = selectedPeriod(tokens, new URLSearchParams({ range }));
    assert.equal(period.named, 2);
    assert.equal(period.models.at(-1)?.key, 'Model unknown');
    assert.equal(period.models.at(-1)?.tokens, 40);
    const breakdown = breakdownFor(tokens, period);
    assert.equal(breakdown.known, 42);
    assert.equal(breakdown.nonCache, 8);
    assert.equal(breakdown.messages, 2);
  }
  assert.equal(recaps({ ...sampleReport(now), tokens, github: null })[0].fields.find(row => row.key === 'model')?.value, 'known');
});

test('a private owner can preview a tied rank without changing public membership or the image audience', async () => {
  const context = app({}, { 'gh-token': octo, 'web-token': octo, other: { id: 2, login: 'other' } });
  const owner = await signIn(context);
  await context.call('/v1/usage', api(owner, 'PUT', upload(MACHINE_A)));
  const response = await context.call('/v1/auth/token', api(null, 'POST', { githubToken: 'other', machine: machine(MACHINE_B) }));
  const { token } = await response.json() as { token: string };
  await context.call('/v1/usage', api(token, 'PUT', upload(MACHINE_B)));
  await context.call('/v1/me', api(token, 'PATCH', { public: true }));
  const cookie = await webLogin(context);
  const preview = await context.call('/me/preview', { headers: { cookie } });
  assert.match(await preview.text(), /Projected #1 of 2 if published now/);
  const board = await (await context.call('/rankings')).text();
  assert.doesNotMatch(board, /href="\/u\/octo"/);
  assert.match(board, /href="\/u\/other"/);
  assert.equal((await context.call('/u/octo/readme.svg?parts=weekly')).status, 404);
});

test('impossible dates cannot shift logged or provider tokens into another month', async () => {
  const context = app();
  const token = await signIn(context);
  for (const day of ['2026-02-29', '2026-04-31', '2026-08-00']) {
    const sync = (body: unknown) => context.call('/v1/usage', api(token, 'PUT', body));
    assert.equal((await sync(upload(MACHINE_A, day))).status, 400);
    const totals = { codex: { scope: 'account', total: 500, asOf: '2026-11-01', daily: { [day]: 500 } } };
    assert.equal((await sync({ machine: machine(MACHINE_A), totals })).status, 400);
  }
});
