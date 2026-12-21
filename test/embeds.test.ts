import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Metrics } from '../src/shared/metrics.ts';
import { BADGE_COLORS, BADGE_METRICS, badgeFor, badgeMetricNamed, rankBadgeFor, renderBadge, renderRankBadge } from '../src/shared/render/badge.ts';
import { renderSmallCard } from '../src/shared/render/small-card.ts';
import { renderComponent, reviewYear, THEME_NAMES } from '../src/shared/render/svg.ts';
import { computeTokens } from '../src/shared/tokens.ts';
import type { MachineUsage } from '../src/shared/types.ts';
import { githubMetrics } from './fixtures.ts';
import { api, app, countingDb, fakeCache, fakeGitHub, MACHINE_A, MACHINE_B, octo, ORIGIN, published, SECRET_NAME, signIn, upload, webLogin, webPost } from './harness.ts';

const SHARED = 'public, max-age=300';

/** A published profile with GitHub stats as well as usage. */
async function publishedWithGitHub(overrides: Parameters<typeof published>[0] = {}) {
  const profile = await published(overrides);
  assert.equal((await profile.context.call('/v1/github', api(profile.token, 'PUT', githubMetrics()))).status, 200);
  return profile;
}

/** Metrics for a profile whose one machine logged these days, as the server would build them. */
function metricsOf(days: MachineUsage['days'], now: string, totals: MachineUsage['totals'] = {}): Metrics {
  return {
    generatedDate: now.slice(0, 10),
    timezone: 'UTC',
    profile: { login: 'octo', name: null, title: null, company: null, location: null, bio: null, status: null, avatar: null },
    github: null,
    tokens: computeTokens([{ id: MACHINE_A, days, totals }], {}, 'UTC', new Date(now), null),
  };
}

/** A day of usage for every date from `from` through `to`. */
function everyDay(from: string, to: string): MachineUsage['days'] {
  const days: MachineUsage['days'] = {};
  for (let time = Date.parse(`${from}T00:00:00Z`); time <= Date.parse(`${to}T00:00:00Z`); time += 86_400_000) {
    days[new Date(time).toISOString().slice(0, 10)] = { 'claude/claude-opus-5-5': [100, 0, 0, 0, 1] };
  }
  return days;
}

test('a badge shows the figure its metric names, as a locked-down, cacheable image', async () => {
  const { context } = await publishedWithGitHub();
  const expected: Record<string, string> = {
    '': 'AI tokens: 10',
    '?metric=tokens': 'AI tokens: 10',
    '?metric=cost': 'API-equivalent cost: ≈$10',
    '?metric=rank': 'oh-my-stats rank: #1 of 1',
    '?metric=contributions': 'contributions: 4,671',
    '?metric=streak': 'streak: 3 days',
  };
  for (const [query, name] of Object.entries(expected)) {
    const response = await context.call(`/u/octo/badge.svg${query}`);
    assert.equal(response.status, 200, query);
    assert.match(response.headers.get('content-type') ?? '', /image\/svg\+xml/, query);
    assert.match(response.headers.get('content-security-policy') ?? '', /default-src 'none'/, query);
    assert.equal(response.headers.get('cache-control'), SHARED, query);
    const svg = await response.text();
    assert.match(svg, /^<svg [^>]*height="20" role="img"/, `${query} is as tall as other badges`);
    assert.ok(svg.includes(`aria-label="${name}"`) && svg.includes(`<title>${name}</title>`), `${query} says ${name}`);
    assert.ok(svg.includes(`fill="${BADGE_COLORS.value}"`), query);
  }
  assert.deepEqual(Object.keys(expected).slice(1).map((query) => query.slice(8)), [...BADGE_METRICS], 'every metric is covered');
});

test('a badge without its figure says so, and is not cached until it has one', async () => {
  const cache = fakeCache();
  const context = app({ cache });
  const token = await signIn(context);
  await context.call('/v1/me', api(token, 'PATCH', { public: true }));
  const badge = async (metric: string) => {
    const response = await context.call(`/u/octo/badge.svg?metric=${metric}`);
    const svg = await response.text();
    return [/aria-label="([^"]+)"/.exec(svg)?.[1], response.headers.get('cache-control'), svg.includes(`fill="${BADGE_COLORS.unknown}"`) ? 'gray' : 'green'];
  };
  assert.deepEqual(await badge('tokens'), ['AI tokens: n/a', 'no-store', 'gray']);
  assert.deepEqual(await badge('cost'), ['API-equivalent cost: n/a', 'no-store', 'gray']);
  assert.deepEqual(await badge('rank'), ['oh-my-stats rank: unranked', 'no-store', 'gray']);
  assert.deepEqual(await badge('contributions'), ['contributions: n/a', 'no-store', 'gray']);
  assert.deepEqual(await badge('streak'), ['streak: n/a', 'no-store', 'gray']);
  assert.equal(cache.store.size, 0);

  const days = { '2026-11-08': { 'claude/no-such-price': [1, 2, 3, 4, 5] } };
  await context.call('/v1/usage', api(token, 'PUT', { ...upload(MACHINE_A), days }));
  assert.deepEqual(await badge('tokens'), ['AI tokens: 10', SHARED, 'green']);
  assert.deepEqual(await badge('rank'), ['oh-my-stats rank: #1 of 1', SHARED, 'green']);
  assert.deepEqual(await badge('cost'), ['API-equivalent cost: n/a', 'no-store', 'gray'], 'tokens, but no model with a list price');

  await context.call('/v1/usage', api(token, 'PUT', { ...upload(MACHINE_A), days: { '2026-11-07': { 'claude/claude-opus-5-5': [1, 2, 3, 4, 5] } } }));
  assert.deepEqual(await badge('cost'), ['API-equivalent cost: ≥$10', SHARED, 'green'], 'a minimum, as the tokens card words it');

  await context.call('/v1/github', api(token, 'PUT', githubMetrics({ pulse: { ...githubMetrics().pulse, streak: 1 } })));
  assert.deepEqual(await badge('streak'), ['streak: 1 day', SHARED, 'green']);
  assert.deepEqual(await badge('contributions'), ['contributions: 4,671', SHARED, 'green']);
});

test('a metric that does not exist is refused before the profile is read, and a private profile looks like a missing one', async () => {
  const db = countingDb();
  const { context, token } = await published({ db, cache: fakeCache() });
  const reads = db.sql.length;
  for (const metric of ['nope', 'tokens2', 'rank,cost', '%3Csvg%3E', '__proto__', 'constructor', 'toString']) {
    const response = await context.call(`/u/octo/badge.svg?metric=${metric}`);
    assert.equal(response.status, 404, metric);
    assert.equal(response.headers.get('cache-control'), 'no-store', metric);
  }
  assert.equal(db.sql.length, reads, 'nothing is read for a metric that cannot exist');
  for (const metric of [null, '', ' Tokens ', 'TOKENS']) assert.equal(badgeMetricNamed(metric), 'tokens', String(metric));
  for (const metric of ['nope', '__proto__', 'tokens cost']) assert.equal(badgeMetricNamed(metric), null, metric);

  const images = ['badge.svg', 'badge.svg?metric=rank', 'card.svg', 'card.svg?graph=1', 'components/year.svg', 'components/year.svg?year=2026'];
  for (const image of images) assert.equal((await context.call(`/u/octo/${image}`)).status, 200, image);
  for (const path of ['/u/octo/Badge.svg', '/u/octo/badge.png', '/u/octo/card.svg/x', '/u/octo/card']) assert.equal((await context.call(path)).status, 404, path);

  await context.call('/v1/me', api(token, 'PATCH', { public: false }));
  for (const image of images) {
    const [hidden, missing] = await Promise.all([context.call(`/u/octo/${image}`), context.call(`/u/nobody/${image}`)]);
    assert.equal(hidden.status, 404, image);
    assert.deepEqual([hidden.status, [...hidden.headers], await hidden.text()], [missing.status, [...missing.headers], await missing.text()], `${image} gives nothing away`);
  }
});

test('badge text is held to the length it was measured at in Verdana, with room on both sides', () => {
  const badges: [string, string][] = [['AI tokens', '115B'], ['API-equivalent cost', '≥$999.9M'], ['oh-my-stats rank', '#1,204 of 12,345'], ['contributions', '1,234,567'], ['streak', 'n/a']];
  for (const [label, value] of badges) {
    const svg = renderBadge({ label, value, known: true });
    const width = Number(/ width="(\d+)"/.exec(svg)?.[1]);
    const lengths = [...svg.matchAll(/textLength="(\d+)"/g)].map((match) => Number(match[1]));
    assert.equal(lengths.length, 4, 'both texts and their shadows');
    assert.deepEqual([lengths[0], lengths[2]], [lengths[1], lengths[3]], 'a shadow is as long as its text');
    assert.equal(width, lengths[0] + lengths[2] + 24, `${label}: six pixels on each side of each text`);
    // Wider than the narrowest a line of this many characters could be, so never a guess of nothing.
    assert.ok(lengths[0] > label.length * 3 && lengths[2] > value.length * 3, label);
  }
  // A 684, I 421, space 352, t 394, o 607, k 592, e 596, n 633, s 521: 4.8 em at 11px.
  assert.match(renderBadge({ label: 'AI tokens', value: '1', known: true }), /textLength="53"[^>]*>AI tokens</);
  assert.match(renderBadge({ label: 'x', value: '한글', known: true }), /textLength="22"[^>]*>한글</, 'a character without a known width counts as a full em');
  assert.ok(renderBadge({ label: '<b>', value: '"&"', known: false }).includes('aria-label="&lt;b&gt;: &quot;&amp;&quot;"'), 'whatever it is given is escaped');
});

test('badge text is readable on its own boxes, on any page', () => {
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => {
      const v = parseInt(hex.slice(i, i + 2), 16) / 255;
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const text = luminance(BADGE_COLORS.text);
  for (const box of ['label', 'value', 'deep', 'unknown'] as const) {
    const ratio = (text + 0.05) / (luminance(BADGE_COLORS[box]) + 0.05);
    assert.ok(ratio >= 4.5, `${box} is ${ratio.toFixed(2)}:1`);
  }
  assert.ok(!renderBadge(badgeFor('tokens', { tokens: null, github: null, position: null })).includes('prefers-color-scheme'), 'the colors do not follow the page');
  // A figure's box is one of GitHub's greens, like the other images, and not its blue.
  assert.deepEqual([BADGE_COLORS.value, BADGE_COLORS.deep], ['#1a7f37', '#116329']);
});

test('the token rank badge shows who a profile is, then its place, then its lifetime tokens', async () => {
  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const everyone = { 'gh-token': octo, 'web-token': octo, rival: { id: 2, login: 'rival' } };
  const github = fakeGitHub(everyone);
  const avatars: string[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (!url.startsWith('https://avatars.githubusercontent.com/')) return github.impl(input, init);
    avatars.push(url);
    return new Response(png, { headers: { 'content-type': 'image/png' } });
  }) as typeof globalThis.fetch;
  const cache = fakeCache();
  const context = app({ fetch, cache }, everyone);
  const token = await signIn(context);
  await context.call('/v1/me', api(token, 'PATCH', { public: true }));
  const badge = async (login = 'octo') => {
    const response = await context.call(`/u/${login}/rank-badge.svg`);
    return { response, svg: await response.text() };
  };
  const texts = (svg: string) => [...svg.matchAll(/<text [^>]*y="14">([^<]+)<\/text>/g)].map(([, text]) => text);
  const fills = (svg: string) => [...svg.matchAll(/<path [^>]*fill="(#[0-9a-f]{6})"\/>/g)].map(([, fill]) => fill);

  // Published, with nothing uploaded: it has no place yet, says so, and is not kept.
  const empty = await badge();
  assert.deepEqual([empty.response.status, empty.response.headers.get('cache-control')], [200, 'no-store']);
  assert.deepEqual(texts(empty.svg), ['@octo', 'unranked', 'n/a']);
  assert.deepEqual(fills(empty.svg), [BADGE_COLORS.label, BADGE_COLORS.unknown, BADGE_COLORS.unknown]);
  assert.match(empty.svg, /<path d="M\d+ 0h1v20h-1z" fill="#010101" fill-opacity="\.25"\/>/, 'two gray boxes side by side are parted by a line');
  assert.match(empty.svg, /aria-label="@octo is unranked, with no AI tokens yet\."/);

  // With usage, behind a profile that has more.
  await context.call('/v1/usage', api(token, 'PUT', upload(MACHINE_A)));
  const signedIn = await context.call('/v1/auth/token', api(null, 'POST', { githubToken: 'rival', machine: { id: MACHINE_B, name: 'other', platform: 'linux', agentVersion: '0.1.0' } }));
  const rival = ((await signedIn.json()) as { token: string }).token;
  await context.call('/v1/usage', api(rival, 'PUT', { ...upload(MACHINE_B, '2026-11-08', [500, 0, 0, 0, 1]) }));
  await context.call('/v1/me', api(rival, 'PATCH', { public: true }));

  const { response, svg } = await badge();
  assert.deepEqual([response.status, response.headers.get('cache-control'), response.headers.get('content-type')], [200, SHARED, 'image/svg+xml; charset=utf-8']);
  assert.deepEqual(texts(svg), ['@octo', '#2 of 2', '10 tokens'], 'the profile, its rank, its lifetime tokens: in that order, left to right');
  assert.deepEqual(fills(svg), [BADGE_COLORS.label, BADGE_COLORS.value, BADGE_COLORS.deep]);
  assert.ok(!svg.includes('fill-opacity=".25"'), 'two greens need no line');
  assert.match(svg, /aria-label="@octo is #2 of 2 published profiles by lifetime AI tokens, with 10 tokens in all\."/);
  // The avatar sits before the name, small, and is asked for at the size it is drawn at.
  assert.ok(svg.includes(`<image href="data:image/png;base64,${Buffer.from(png).toString('base64')}" x="6" y="3" width="14" height="14"`));
  assert.ok(svg.indexOf('<image ') < svg.indexOf('>@octo<'));
  assert.ok(avatars.every((url) => url === 'https://avatars.githubusercontent.com/u/1?s=56'), String(avatars));
  assert.deepEqual(texts((await badge('rival')).svg), ['@rival', '#1 of 2', '500 tokens']);
  assert.ok(!(await badge('rival')).svg.includes('<image'), 'a profile without an avatar is drawn without one');

  // A private profile answers like a missing one, and its copy is gone.
  await context.call('/v1/me', api(token, 'PATCH', { public: false }));
  assert.deepEqual([(await badge()).response.status, (await badge('nobody')).response.status], [404, 404]);
  assert.ok(![...cache.store.keys()].some((key) => key.includes('/u/octo/')), 'nothing of the private profile is kept');
});

test('the token rank badge holds each part to its measured width, and escapes what it is given', () => {
  const tokens = metricsOf({ '2026-11-09': { 'claude/claude-opus-5-5': [1_500_000, 0, 0, 0, 1] } }, '2026-11-09T05:00:00Z').tokens;
  const plain = renderRankBadge(rankBadgeFor({ login: 'octo', avatar: null }, tokens, { rank: 1204, participants: 31000 }));
  assert.match(plain, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 (\d+) 20" width="\1" height="20" role="img"/);
  assert.deepEqual([...plain.matchAll(/y="14">([^<]+)</g)].map(([, text]) => text), ['@octo', '#1,204 of 31,000', '1.5M tokens']);
  // Each part is as wide as its text measured in Verdana plus six on each side, and the parts meet edge to edge.
  const [who, rank, count] = [...plain.matchAll(/textLength="(\d+)" y="14"/g)].map(([, length]) => Number(length));
  const edges = [...plain.matchAll(/<path d="M(\d+) 0/g)].map(([, x]) => Number(x));
  assert.deepEqual(edges, [who + 12, who + 12, who + 12 + rank + 12]);
  assert.ok(plain.includes(`viewBox="0 0 ${who + rank + count + 36} 20"`));

  // An avatar takes fourteen pixels and a gap of four before the name.
  const faced = renderRankBadge(rankBadgeFor({ login: 'octo', avatar: 'data:image/png;base64,AAAA' }, tokens, { rank: 1, participants: 1 }));
  assert.ok(faced.includes('<clipPath id="oms-face"><circle cx="13" cy="10" r="7"/></clipPath><image href="data:image/png;base64,AAAA" x="6" y="3" width="14" height="14" clip-path="url(#oms-face)"'));
  assert.equal(Number(/<path d="M(\d+) 0/.exec(faced)?.[1]), who + 12 + 18);

  const odd = renderRankBadge(rankBadgeFor({ login: '<b>"&', avatar: 'data:image/png;base64,"><script>' }, null, null));
  assert.ok(!odd.includes('<script>') && !odd.includes('<b>'), 'nothing it is given becomes markup');
  assert.ok(odd.includes('aria-label="@&lt;b&gt;&quot;&amp; is unranked, with no AI tokens yet."'));
  assert.ok(!odd.includes('prefers-color-scheme'), 'its colors do not follow the page, like any badge');
});

test('the rank badge reads only the ranking, and the other badges never rank anyone', async () => {
  const db = countingDb();
  const { context } = await publishedWithGitHub({ db });
  let from = db.sql.length;
  assert.equal((await context.call('/u/octo/badge.svg?metric=rank')).status, 200);
  assert.ok(db.sql.slice(from).some((sql) => sql.includes('RANK() OVER')));
  assert.ok(!db.sql.slice(from).some((sql) => sql.includes('github_stats')), 'no stats are loaded for a rank');
  from = db.sql.length;
  assert.equal((await context.call('/u/octo/badge.svg?metric=streak')).status, 200);
  assert.ok(!db.sql.slice(from).some((sql) => sql.includes('RANK() OVER')), 'ranking every profile is left to the badge that shows it');
});

test('the private report is limited for each account, since it is drawn for every request', async () => {
  const seen: string[] = [];
  let open = true;
  const context = app({ allow: async (kind, key) => (seen.push(`${kind} ${key}`), open) });
  await signIn(context);
  const cookie = await webLogin(context);
  const report = () => context.call('/me/report.svg', { headers: { cookie, 'cf-connecting-ip': '203.0.113.9' } });

  assert.equal((await report()).status, 200);
  // Counted by account and not by address: only its owner can ask for it, from anywhere.
  assert.deepEqual(seen.filter((call) => call.includes('report:')), ['public report:1']);
  open = false;
  const refused = await report();
  assert.deepEqual([refused.status, refused.headers.get('retry-after'), refused.headers.get('cache-control')], [429, '60', 'no-store']);

  // A visitor who isn't signed in is sent to sign in, and counts against no account.
  seen.length = 0;
  assert.equal((await context.call('/me/report.svg')).headers.get('location'), '/login');
  assert.deepEqual(seen.filter((call) => call.includes('report:')), []);
});

test('the dashboard shows the lifetime rank, as its profile and token parts do, and no other part ranks anyone', async () => {
  const db = countingDb();
  const everyone = { 'gh-token': { id: 1, login: 'octo', name: 'Octo Cat' }, 'web-token': { id: 1, login: 'octo', name: 'Octo Cat' }, rival: { id: 2, login: 'rival' } };
  const context = app({ db }, everyone);
  const token = await signIn(context);
  await context.call('/v1/usage', api(token, 'PUT', upload(MACHINE_A)));
  await context.call('/v1/github', api(token, 'PUT', githubMetrics()));
  // A second public profile with more tokens, so the first is second of two.
  const signedIn = await context.call('/v1/auth/token', api(null, 'POST', { githubToken: 'rival', machine: { id: MACHINE_B, name: 'other', platform: 'linux', agentVersion: '0.1.0' } }));
  const rival = ((await signedIn.json()) as { token: string }).token;
  await context.call('/v1/usage', api(rival, 'PUT', { ...upload(MACHINE_B, '2026-11-08', [500, 0, 0, 0, 1]) }));
  await context.call('/v1/me', api(rival, 'PATCH', { public: true }));

  const cookie = await webLogin(context);
  const report = async () => (await context.call('/me/report.svg', { headers: { cookie } })).text();
  const before = db.sql.length;
  assert.doesNotMatch(await report(), /Token rank|Rank #/, 'a private profile is on no board, so its own report shows no rank');
  assert.ok(!db.sql.slice(before).some((sql) => sql.includes('RANK() OVER')), 'and ranks no one to find that out');

  await context.call('/v1/me', api(token, 'PATCH', { public: true }));
  const ranked = (svg: string) => svg.includes('>Token rank</text>') || /Rank #\d/.test(svg);
  const dashboard = await (await context.call('/u/octo/dashboard.svg')).text();
  for (const piece of ['>Token rank</text>', '>#2</text>', '>of 2 ranked public profiles</text>', '>Rank #2 of 2</text>']) assert.ok(dashboard.includes(piece), piece);
  assert.match(dashboard, /<desc id="omg-desc">[^<]* Rank #2 of 2 ranked public profiles, by lifetime AI tokens\.<\/desc>/, 'and says so in words');
  assert.ok(ranked(await report()), 'the owner’s report shows it once the profile is public');

  const profile = await (await context.call('/u/octo/components/profile.svg')).text();
  assert.ok(profile.includes('>#2</text>') && !profile.includes('>Rank #2 of 2</text>'), 'the profile part has it among its figures');
  assert.match(profile, /<desc id="omg-desc">Octo Cat \(@octo\)\. Rank #2 of 2 ranked public profiles, by lifetime AI tokens\.<\/desc>/);
  const trace = await (await context.call('/u/octo/components/tokens.svg?theme=tokyo-night')).text();
  assert.ok(trace.includes('>Rank #2 of 2</text>') && trace.includes('Rank #2 of 2 ranked public profiles, by lifetime AI tokens.</desc>'), 'the token trace has it beside its heading');
  assert.ok((await (await context.call('/u/octo')).text()).includes('src="/u/octo/dashboard.svg"'), 'the profile links to the same dashboard image');
  assert.ok((await (await context.call('/u/rival/dashboard.svg')).text()).includes('>#1</text>'));

  // Ranking every profile is the costly part, so the parts that don't show a rank never ask for one.
  for (const key of ['weekly', 'recap', 'contributions', 'rhythm', 'languages', 'coauthors', 'churn', 'history', 'year']) {
    const from = db.sql.length;
    const part = await (await context.call(`/u/octo/components/${key}.svg`)).text();
    assert.ok(!ranked(part), `${key} shows no rank`);
    assert.ok(!db.sql.slice(from).some((sql) => sql.includes('RANK() OVER')), `${key} ranks no one`);
  }
});

test('the dashboard’s providers wear the colors the website gives them, and the rest are drawn together in gray', () => {
  const day = (tools: string[]) => Object.fromEntries(tools.map((tool, index): [string, [number, number, number, number, number]] => [`${tool}/m`, [100 - index * 10, 0, 0, 0, 1]]));
  const legend = (tools: string[]) => {
    const svg = renderComponent(metricsOf({ '2026-11-09': day(tools) }, '2026-11-09T05:00:00Z'), 'tokens');
    return [...svg.matchAll(/<rect [^>]*width="10" height="10" rx="2" fill="var\(--([a-z0-9-]+)\)"\/><text [^>]*class="note">([^<]+)<\/text>/g)].map(([, fill, label]) => `${label} ${fill}`);
  };
  assert.deepEqual(legend(['codex', 'claude', 'gemini']), ['Codex c3', 'Claude Code c2', 'Gemini CLI c1'], 'whatever their order');
  assert.deepEqual(legend(['pi', 'claude']), ['Pi c4', 'Claude Code c2'], 'a tool with no color of its own takes the one no tool is promised');
  assert.deepEqual(legend(['claude', 'codex', 'pi', 'gemini', 'amp', 'goose']), ['Claude Code c2', 'Codex c3', 'Pi c4', 'Gemini CLI c1', 'Others ramp-low'], 'four are named, and the rest share a gray');
  const bars = renderComponent(metricsOf({ '2026-11-09': day(['claude', 'codex', 'pi', 'gemini', 'amp', 'goose']) }, '2026-11-09T05:00:00Z'), 'tokens');
  assert.match(bars, /fill="var\(--ramp-low\)"><title>2026-11-09, Others: 110<\/title>/);
});

test('the ranking SVG shows lifetime public rank and logged 7- and 30-day totals ending today in UTC', async () => {
  const context = app({ cache: fakeCache() });
  context.setTime('2026-11-09T23:30:00Z'); // Already November 10 in the profile timezone.
  const token = await signIn(context);
  const path = '/u/octo/ranking.svg';
  assert.equal((await context.call(path)).status, 404);
  assert.equal((await context.call('/u/missing/ranking.svg')).status, 404);
  await context.call('/v1/me', api(token, 'PATCH', { public: true }));
  const empty = await context.call(path);
  assert.equal(empty.headers.get('cache-control'), 'no-store');
  assert.match(await empty.text(), />Unranked<\/text>/);

  // Both machines carry the same account report. It counts in no ranking: only logs do.
  const totals = { codex: { scope: 'account', total: 2000, asOf: '2026-11-03',
    daily: { '2026-10-10': 1000, '2026-10-11': 10, '2026-11-02': 20, '2026-11-03': 30 } } };
  const days = { '2026-11-03': { 'codex/m': [12, 0, 0, 0, 1] }, '2026-11-09': { 'codex/m': [40, 0, 0, 0, 1] },
    '2026-11-10': { 'codex/m': [50, 0, 0, 0, 1] } };
  const second = await signIn(context, MACHINE_B);
  for (const [machine, session, usage] of [[MACHINE_A, token, days], [MACHINE_B, second, {}]] as const) {
    assert.equal((await context.call('/v1/usage', api(session, 'PUT', { ...upload(machine), days: usage, totals }))).status, 200);
  }
  const response = await context.call(path);
  assert.match(response.headers.get('content-type') ?? '', /image\/svg\+xml/);
  assert.match(response.headers.get('content-security-policy') ?? '', /default-src 'none'/);
  assert.equal(response.headers.get('cache-control'), SHARED);
  const image = await response.text();
  assert.match(image, /Lifetime public rank #1 among 1 ranked public profile\. 102 lifetime tokens, 52 in the last 30 days and 52 in the last 7 days/);
  assert.match(image, /<title>2026-11-03 · 12 tokens<\/title>/);
  assert.doesNotMatch(image, /2026-11-10|2026-10-10/);
  assert.equal(await (await context.call('/u/OCTO/ranking.svg?extra=1')).text(), image);
  assert.match(await (await context.call(path + '?theme=tokyo-night')).text(), /--surface:#1a1b26/);
  const publishedPage = await (await context.call('/u/octo')).text();
  assert.ok(publishedPage.includes(`href="${ORIGIN}${path}">Token ranking</a>`));
  const cookie = await webLogin(context);
  assert.match(await (await context.call('/me/rankings', { headers: { cookie } })).text(), /href="\/u\/octo\/ranking.svg"/);
  await context.call('/v1/me', api(token, 'PATCH', { public: false }));
  assert.equal((await context.call(path)).status, 404);
  assert.equal((await context.call(path + '?theme=tokyo-night')).status, 404);
});

test('the small card shows who it is, lifetime tokens, rank, this year on GitHub and the most used provider', async () => {
  const { context } = await publishedWithGitHub();
  const response = await context.call('/u/octo/card.svg');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /image\/svg\+xml/);
  assert.match(response.headers.get('content-security-policy') ?? '', /default-src 'none'/);
  assert.equal(response.headers.get('cache-control'), SHARED);
  const svg = await response.text();
  assert.match(svg, /^<svg [^>]*viewBox="0 0 495 [\d.]+" width="495"/);
  const shown = ['>Octo Cat<tspan', '>@octo</tspan>', '>10</text>', '>lifetime AI tokens</text>', '>Rank</text>', '>#1 of 1</text>',
    '>Contributions in 2026</text>', '>3,729</text>', '>Current streak</text>', '>3 days</text>', '>Most used</text>', '>Claude Code</text>'];
  for (const piece of shown) assert.ok(svg.includes(piece), piece);
  assert.ok(svg.includes('--surface:#0d1117;') && !svg.includes('#1a1b26'), 'GitHub colors by default, light and dark');
  assert.ok(!svg.includes('last 26 weeks') && !svg.includes('<pattern'), 'no calendar unless it is asked for');

  const graph = await (await context.call('/u/octo/card.svg?graph=1&theme=tokyo-night')).text();
  assert.ok(graph.includes('>AI tokens per day, last 26 weeks</text>') && graph.includes('<title>2026-11-08 · 10 tokens</title>'));
  assert.ok(graph.includes('fill="var(--h5)"') && graph.includes('--surface:#1a1b26;'), 'in the heat ramp of the theme asked for');
  for (const piece of shown) assert.ok(graph.includes(piece), `${piece}, with the calendar`);
});

test('the small card still reads right with only tokens, only GitHub stats, or neither', async () => {
  const tokensOnly = await published();
  let svg = await (await tokensOnly.context.call('/u/octo/card.svg?graph=1')).text();
  for (const piece of ['>10</text>', '>lifetime AI tokens</text>', '>#1 of 1</text>', '>Active days</text>', '>Claude Code</text>', 'last 26 weeks']) assert.ok(svg.includes(piece), piece);
  assert.ok(!svg.includes('Contributions') && !svg.includes('streak'), 'no line stands empty for GitHub');

  const context = app({ cache: fakeCache() });
  const token = await signIn(context);
  await context.call('/v1/me', api(token, 'PATCH', { public: true }));
  const empty = await context.call('/u/octo/card.svg');
  assert.equal(empty.status, 200);
  assert.equal(empty.headers.get('cache-control'), 'no-store', 'so the first upload shows at once');
  svg = await empty.text();
  assert.ok(svg.includes('>No stats yet.</text>') && svg.includes('>Octo Cat<tspan'));

  await context.call('/v1/github', api(token, 'PUT', githubMetrics()));
  const githubOnly = await context.call('/u/octo/card.svg?graph=1');
  assert.equal(githubOnly.headers.get('cache-control'), SHARED);
  svg = await githubOnly.text();
  for (const piece of ['>3,729</text>', '>contributions in 2026</text>', '>Lifetime contributions</text>', '>4,671</text>', '>3 days</text>', '>Best streak</text>', '>9 days</text>']) {
    assert.ok(svg.includes(piece), piece);
  }
  assert.ok(!svg.includes('Rank') && !svg.includes('tokens') && !svg.includes('<pattern'), 'nothing about tokens, and no empty calendar');
});

test('the small card escapes the profile name, and holds a long name and login to its width', async () => {
  const { context } = await published();
  const session = await webLogin(context);
  await context.call('/me/profile', webPost(session, new URLSearchParams({ name: '<script>x</script> & "Cat"' }).toString()));
  for (const query of ['', '?graph=1']) {
    const svg = await (await context.call(`/u/octo/card.svg${query}`)).text();
    assert.ok(!svg.includes('<script>'), query);
    assert.ok(svg.includes('>&lt;script&gt;x&lt;/script&gt; &amp; &quot;Cat&quot;<tspan'), query);
    assert.ok(svg.includes('<title id="omg-title">oh-my-stats: &lt;script&gt;x&lt;/script&gt; &amp; &quot;Cat&quot; (@octo)</title>'), query);
  }

  const login = 'W'.repeat(39);
  const long = app({}, { 'gh-token': { id: 7, login, name: 'M'.repeat(60) } });
  const token = await signIn(long);
  await long.call('/v1/usage', api(token, 'PUT', upload(MACHINE_A)));
  await long.call('/v1/me', api(token, 'PATCH', { public: true }));
  const svg = await (await long.call(`/u/${login}/card.svg`)).text();
  const [, length, name, handle] = /<text x="0" y="14" class="h1" textLength="([\d.]+)" lengthAdjust="spacingAndGlyphs">([^<]*)<tspan[^>]*>([^<]*)</.exec(svg) ?? [];
  assert.ok(Number(length) <= 495 - 2 * 24, 'the line is held inside the margins, whatever font draws it');
  assert.ok(name.endsWith('…') && handle.endsWith('…') && handle.startsWith('@WWW'), 'both are cut rather than run off the card');
  assert.ok(svg.includes(`(@${login})</title>`), 'and the whole of both is still in its description');

  const short = renderSmallCard(metricsOf({}, '2026-11-09'), null);
  assert.ok(!short.includes('textLength'), 'a short line is drawn as the font draws it');
});

test('the card’s calendar covers 26 weeks ending today, inside the card', () => {
  const metrics = metricsOf(everyDay('2026-01-01', '2026-11-09'), '2026-11-09T05:00:00Z');
  const svg = renderSmallCard(metrics, { rank: 1204, participants: 12345 }, 'github', true);
  const cells = [...svg.matchAll(/<rect x="(\d+)" y="(\d+)" width="(\d+)" height="\d+" rx="3" fill="var\(--h\d\)"><title>([\d-]+) /g)];
  // 2026-11-09 is a Monday, so the last of the 26 weeks has one day.
  assert.equal(cells.length, 25 * 7 + 1);
  assert.deepEqual([cells[0][4], cells.at(-1)?.[4]], ['2026-05-18', '2026-11-09']);
  assert.equal(new Set(cells.map(([, x]) => x)).size, 26);
  assert.ok(Math.max(...cells.map(([, x, , width]) => 30 + Number(x) + Number(width))) <= 495 - 2 * 24);
  assert.ok(svg.includes('>#1,204 of 12,345</text>'));
  assert.ok(!svg.includes('omg-ahead'), 'no day of it is still to come');
});

test('the year in review shows this year once it has usage, and the latest year with usage until then', async () => {
  const { context, token } = await published();
  await context.call('/v1/usage', api(token, 'PUT', upload(MACHINE_A, '2025-03-01', [5, 5, 5, 5, 2])));
  const review = async (query = '') => {
    const response = await context.call(`/u/octo/components/year.svg${query}`);
    return [/>(\d+) in review<\/text>/.exec(await response.text())?.[1], response.headers.get('cache-control')];
  };
  assert.deepEqual(await review(), ['2026', SHARED]);
  assert.deepEqual(await review('?year=2025'), ['2025', 'no-store'], 'a named year is drawn on request and not kept');
  assert.deepEqual(await review('?year=2026'), ['2026', 'no-store']);
  for (const query of ['?year=2024', '?year=2027', '?year=1999', '?year=2999']) {
    assert.deepEqual(await review(query), ['2026', 'no-store'], `${query} has no usage, so it gets the default`);
  }
  for (const query of ['?year=', '?year=abcd', '?year=20255', '?year=25', '?year=2025.0', '?year=-2025', '?year=0x7E9', '?year=%202025', '?Year=2025']) {
    assert.deepEqual(await review(query), ['2026', SHARED], `${query} is not a year, so it is the default`);
  }

  // The profile is in Seoul, which reaches the new year nine hours before UTC.
  context.setTime('2026-12-31T16:00:00Z');
  assert.deepEqual(await review(), ['2026', SHARED], 'nothing in 2027 yet');
  await context.call('/v1/usage', api(token, 'PUT', upload(MACHINE_A, '2027-01-01')));
  assert.deepEqual(await review(), ['2027', SHARED]);
  assert.deepEqual(await review('?year=2026'), ['2026', 'no-store'], 'a year stays on show by its name');
});

test('the review picks the year asked for only when it has usage', () => {
  const days: MachineUsage['days'] = { '2024-02-29': { 'claude/a': [1, 0, 0, 0, 1] }, '2025-06-01': { 'claude/a': [1, 0, 0, 0, 1] } };
  const metrics = metricsOf(days, '2026-11-09T05:00:00Z');
  assert.equal(reviewYear(metrics), 2025, 'nothing this year: the latest year');
  assert.equal(reviewYear(metrics, 2024), 2024);
  assert.equal(reviewYear(metrics, 2023), 2025);
  assert.equal(reviewYear(metricsOf(days, '2025-01-01T00:00:00Z')), 2024, 'a future report is excluded until its date');
  assert.equal(reviewYear(metricsOf(days, '2024-12-31T23:59:59Z')), 2024, 'this year, once it has usage');
  assert.equal(reviewYear({ ...metrics, tokens: null }, 2025), null);
});

test('a year in review counts that year alone: its tokens, models, providers, GitHub numbers and every day', async () => {
  const { context, token } = await publishedWithGitHub();
  const days = {
    '2025-06-01': { 'gemini/gemini-x': [1000, 0, 0, 0, 9] },
    '2026-11-06': { 'claude/claude-opus-5-5': [10, 0, 0, 0, 4], 'codex/gpt-9': [30, 0, 0, 0, 1] },
    '2026-11-07': { 'claude/claude-opus-5-5': [20, 0, 0, 0, 2] },
  };
  await context.call('/v1/usage', api(token, 'PUT', { ...upload(MACHINE_A), days }));
  const response = await context.call('/u/octo/components/year.svg');
  assert.equal(response.headers.get('cache-control'), SHARED);
  const svg = await response.text();
  assert.match(svg, /^<svg [^>]*viewBox="0 0 1000 [\d.]+"/, 'as wide as the dashboard, like every part');
  const shown = [
    '>2026 in review</text>', '>70</text>', '>AI tokens in 2026</text>', '>from 2026-11-06 to 2026-11-08</text>',
    '>Active days</text>', '>Longest streak</text>', '>days in a row</text>', '>Busiest day</text>', '>40</text>', '>on 2026-11-06</text>',
    '>Responses</text>', '>12</text>', '>API-equivalent cost</text>', '>≥$40</text>', '>a minimum</text>',
    '>Top models</text>', '>claude-opus-5-5</text>', '>40 · 57%</text>', '>gpt-9</text>', '>30 · 43%</text>',
    '>Providers</text>', '>Claude Code</text>', '>57%</text>', '>Codex</text>', '>43%</text>',
    '>On GitHub in 2026</text>', '>3,729</text>', '>2,382</text>', '>373</text>',
    '>Every day of the year</text>', '>AI tokens per day, through 2026-11-09</text>',
    '<title>2026-11-06 · 40 tokens</title>', '<title>2026-11-07 · 20 tokens</title>', '<title>2026-11-08 · 10 tokens</title>',
  ];
  for (const piece of shown) assert.ok(svg.includes(piece), piece);
  assert.equal(svg.match(/>3<\/text>/g)?.length, 2, 'three active days, all in a row');
  assert.ok(!svg.includes('2025') && !svg.includes('gemini') && !svg.includes('Gemini'), 'nothing of another year');
  assert.ok(svg.includes('id="omg-ahead"'), 'the days still to come are drawn apart from days without usage');
  assert.ok(svg.includes('<desc id="omg-desc">70 AI tokens on 3 days, longest streak 3 days. Busiest day 2026-11-06, 40 tokens.'), 'and it says so in words');

  const last = await (await context.call('/u/octo/components/year.svg?year=2025')).text();
  for (const piece of ['>2025 in review</text>', '>1k</text>', '>on 2025-06-01</text>', '>gemini-x</text>', '>Gemini CLI</text>', '>n/a</text>', '>no known price</text>', '>AI tokens per day</text>']) {
    assert.ok(last.includes(piece), piece);
  }
  assert.ok(!last.includes('On GitHub') && !last.includes('claude') && !last.includes('omg-ahead'), 'no GitHub numbers for a year GitHub has none for, and no day to come');

  const dashboard = await (await context.call('/u/octo/dashboard.svg')).text();
  assert.ok(!dashboard.includes('in review') && !dashboard.includes('Every day of the year'), 'it is a part of its own, not in the dashboard');
});

test('a year’s list price is a minimum when a logged model has no price, and an account figure changes nothing', () => {
  const prices = { 'gpt-9': { input: 1, output: 1, cacheRead: null, cacheWrite: null } };
  const review = (unpriced: number) => {
    const machine: MachineUsage = {
      id: MACHINE_A,
      days: { '2026-03-02': { 'codex/gpt-9': [100, 0, 0, 0, 1], ...(unpriced ? { 'codex/mystery': [unpriced, 0, 0, 0, 1] } : {}) } },
      totals: { codex: { scope: 'account', total: 9000, asOf: '2026-03-02', daily: { '2026-03-02': 9000 } } },
    };
    const metrics = { ...metricsOf({}, '2026-11-09T05:00:00Z'), tokens: computeTokens([machine], prices, 'UTC', new Date('2026-11-09T05:00:00Z'), null) };
    return renderComponent(metrics, 'year');
  };
  assert.ok(review(60).includes('>≥$100</text>'), 'sixty tokens have no price');
  assert.ok(review(0).includes('>≈$100</text>'));
});

test('a year of 54 weeks still fits the width of a part, and days to come are told apart', () => {
  // 2040 is a leap year that starts on a Sunday.
  const whole = renderComponent(metricsOf(everyDay('2040-01-01', '2040-12-31'), '2041-02-01T00:00:00Z'), 'year', 'github', 2040);
  const cells = (svg: string) => [...svg.matchAll(/<rect x="(\d+)" y="(\d+)" width="(\d+)" height="\d+" rx="3" fill="var\(--h\d\)"><title>/g)];
  assert.equal(cells(whole).length, 366);
  assert.equal(new Set(cells(whole).map(([, x]) => x)).size, 54);
  assert.ok(Math.max(...cells(whole).map(([, x, , width]) => 30 + Number(x) + Number(width))) <= 1000 - 2 * 32);
  assert.ok(whole.includes('>366</text>') && !whole.includes('omg-ahead'));

  const started = renderComponent(metricsOf(everyDay('2027-01-01', '2027-01-02'), '2027-01-02T12:00:00Z'), 'year');
  assert.equal(cells(started).length, 2);
  assert.ok(started.includes('id="omg-ahead"') && started.includes('>Dec</text>'), 'the whole year is laid out from its second day');
  assert.ok(started.length < whole.length / 4, 'days without usage are one shape, so a quiet year is a small image');

  const ahead = renderComponent(metricsOf(everyDay('2026-06-01', '2026-06-12'), '2026-06-10T12:00:00Z'), 'year');
  assert.ok(ahead.includes('>AI tokens per day, through 2026-06-10</text>'), 'reviews stop at the cutoff date of the profile');
});

test('a year in review without dated usage says so, and is neither cached nor offered', async () => {
  const cache = fakeCache();
  const context = app({ cache });
  const token = await signIn(context);
  const totals = { codex: { scope: 'account', total: 500, asOf: '2026-11-01' } };
  await context.call('/v1/usage', api(token, 'PUT', { ...upload(MACHINE_A), days: {}, totals }));
  await context.call('/v1/me', api(token, 'PATCH', { public: true }));
  const empty = await context.call('/u/octo/components/year.svg?year=2026');
  assert.equal(empty.status, 200);
  assert.equal(empty.headers.get('cache-control'), 'no-store');
  assert.ok((await empty.text()).includes('>No dated AI token usage yet.</text>'));
  assert.equal((await context.call('/u/octo/components/tokens.svg')).headers.get('cache-control'), SHARED, 'the lifetime total is there');
  let page = await (await context.call('/u/octo')).text();
  assert.ok(page.includes('/u/octo/components/tokens.svg') && !page.includes('/components/year.svg'));
  assert.ok(page.includes(`${ORIGIN}/u/octo/card.svg`) && page.includes(`${ORIGIN}/u/octo/badge.svg`), 'the card and the badge are offered beside the parts');
  assert.ok(page.includes(`href="${ORIGIN}/u/octo/rank-badge.svg">Rank badge</a>`), 'and the rank badge');

  await context.call('/v1/usage', api(token, 'PUT', upload(MACHINE_A)));
  cache.store.clear();
  page = await (await context.call('/u/octo')).text();
  assert.ok(page.includes(`href="${ORIGIN}/u/octo/components/year.svg">Year in review</a>`));
  assert.equal((await context.call('/u/octo/components/year.svg')).headers.get('cache-control'), SHARED);
});

test('each image has one cached copy per choice it offers, however its address is written', async () => {
  const cache = fakeCache();
  const db = countingDb();
  const { context, token } = await published({ db, cache });
  await context.call('/v1/usage', api(token, 'PUT', upload(MACHINE_A, '2025-03-01')));
  const groups = [
    ['/u/octo/badge.svg', '/u/OCTO/badge.svg?metric=tokens', '/u/octo/badge.svg?metric=TOKENS&v=2', '/u/octo/badge.svg?metric=', '/u/octo/badge.svg?theme=tokyo-night&label=hi&color=red'],
    ['/u/octo/badge.svg?metric=rank', '/u/octo/badge.svg?x=1&metric=Rank', '/u/octo/badge.svg?metric=rank&metric=cost'],
    ['/u/octo/rank-badge.svg', '/u/OCTO/rank-badge.svg?theme=tokyo-night', '/u/octo/rank-badge.svg?metric=cost&graph=1&year=2025'],
    ['/u/octo/card.svg', '/u/octo/card.svg?graph=0', '/u/octo/card.svg?graph=true', '/u/Octo/card.svg?theme=github&junk=1', '/u/octo/card.svg?year=2025&metric=rank'],
    ['/u/octo/card.svg?graph=1'],
    ['/u/octo/card.svg?graph=1&theme=tokyo-night', '/u/octo/card.svg?theme=TokyoNight&x=y&graph=1'],
    ['/u/octo/components/year.svg', '/u/octo/components/year.svg?year=abcd', '/u/octo/components/year.svg?year=20261', '/u/octo/components/year.svg?v=3&graph=1'],
    ['/u/octo/components/year.svg?theme=tokyo-night', '/u/OCTO/components/year.svg?x=1&theme=TokyoNight'],
  ];
  for (const [index, [first, ...others]] of groups.entries()) {
    const body = await (await context.call(first)).text();
    const reads = db.sql.length;
    for (const path of others) assert.equal(await (await context.call(path)).text(), body, path);
    assert.equal(db.sql.length, reads, `${first}: other spellings come from its copy`);
    assert.equal(cache.store.size, index + 1, first);
  }
  // A named year is drawn each time, with or without usage in it, and leaves no copy.
  for (const query of ['?year=2025', '?year=2026', '?year=2024', '?year=2025&theme=tokyo-night']) {
    assert.equal((await context.call(`/u/octo/components/year.svg${query}`)).status, 200, query);
  }
  assert.deepEqual([...cache.store.keys()].sort(), [
    'badge.svg', 'badge.svg?metric=rank', 'card.svg', 'card.svg?graph=1', 'card.svg?graph=1&theme=tokyo-night',
    'components/year.svg', 'components/year.svg?theme=tokyo-night', 'rank-badge.svg',
  ].map((image) => `${ORIGIN}/u/octo/${image}`));
});

test('making a profile private removes every copy of the badge, the card and the year in review', async () => {
  const cache = fakeCache();
  const { context, token } = await publishedWithGitHub({ cache });
  const paths = [
    ...BADGE_METRICS.map((metric) => `/u/octo/badge.svg?metric=${metric}`),
    '/u/octo/rank-badge.svg',
    ...THEME_NAMES.flatMap((theme) => [`/u/octo/card.svg?theme=${theme}`, `/u/octo/card.svg?theme=${theme}&graph=1`]),
    ...THEME_NAMES.map((theme) => `/u/octo/components/year.svg?theme=${theme}`),
  ];
  for (const path of paths) {
    const response = await context.call(path);
    assert.equal(response.status, 200, path);
    const extra = /theme=(dracula|catppuccin|nord)/.test(path);
    assert.equal(response.headers.get('cache-control'), extra ? 'no-store' : SHARED, path);
  }
  assert.equal(cache.store.size, paths.filter(path => !/theme=(dracula|catppuccin|nord)/.test(path)).length, 'only original themes are cached');
  await context.call('/v1/me', api(token, 'PATCH', { public: false }));
  assert.deepEqual([...cache.store.keys()], [], 'none is left');
  for (const path of [...paths, '/u/octo/components/year.svg?year=2026']) assert.equal((await context.call(path)).status, 404, path);
});

test('going private takes few enough cache calls for the smallest plan, and still succeeds if one fails', async (t) => {
  const cache = fakeCache();
  let calls = 0;
  let failing = false;
  const counted = {
    ...cache,
    delete: async (request: Request) => {
      calls += 1;
      if (failing && request.url.endsWith('/badge.svg')) throw new Error('Too many subrequests.');
      return cache.delete(request);
    },
  };
  const { context, token } = await publishedWithGitHub({ cache: counted });
  const everything = async () => {
    const paths = ['/u/octo', '/u/octo/dashboard.svg', '/u/octo/og.png', '/u/octo/badge.svg', '/u/octo/badge.svg?metric=rank', '/u/octo/rank-badge.svg', '/u/octo/card.svg?graph=1&theme=tokyo-night',
      '/u/octo/ranking.svg', '/u/octo/ranking.svg?theme=tokyo-night', '/u/octo/components/tokens.svg', '/u/octo/components/year.svg', '/sitemap.xml', '/'];
    for (const path of paths) assert.equal((await context.call(path)).status, 200, path);
    assert.equal((await context.call('/u/octo/cards/tokens.txt')).headers.get('cache-control'), 'no-store', 'a text card is not kept, so it needs no removing');
  };

  await everything();
  assert.ok(cache.store.size >= 10);
  assert.equal((await context.call('/v1/me', api(token, 'PATCH', { public: false }))).status, 200);
  assert.deepEqual([...cache.store.keys()], [], 'every copy that was kept is gone');
  // A request on the free plan may make 50 calls to the cache and the database together.
  assert.ok(calls <= 40, `${calls} cache calls leave too little room for the database`);

  await context.call('/v1/me', api(token, 'PATCH', { public: true }));
  await everything();
  failing = true;
  const logged = t.mock.method(console, 'error', () => {});
  const response = await context.call('/v1/me', api(token, 'PATCH', { public: false }));
  assert.equal(response.status, 200, 'the profile is private already, so a copy that would not go is not an error');
  assert.deepEqual([...cache.store.keys()], [`${ORIGIN}/u/octo/badge.svg`], 'only that copy is left, to expire');
  assert.match(String(logged.mock.calls[0]?.arguments[0]), /profile cache purge incomplete/);
  assert.equal((await context.call('/u/octo/badge.svg?metric=cost')).status, 404, 'and nothing new is drawn for it');
});

test('the badges and cards never show machine names or ids', async () => {
  const { context } = await publishedWithGitHub();
  const paths = [
    ...BADGE_METRICS.map((metric) => `/u/octo/badge.svg?metric=${metric}`),
    '/u/octo/card.svg', '/u/octo/card.svg?graph=1', '/u/octo/ranking.svg', '/u/octo/components/year.svg', '/u/octo/components/year.svg?year=2026&theme=tokyo-night',
  ];
  for (const path of paths) {
    const response = await context.call(path);
    assert.equal(response.status, 200, path);
    const text = await response.text();
    assert.ok(!text.includes(SECRET_NAME), `${path} leaks the machine name`);
    assert.ok(!text.includes(MACHINE_A), `${path} leaks the machine id`);
  }
});
