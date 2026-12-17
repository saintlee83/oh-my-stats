import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { STYLE } from '../src/server/style.ts';
import { modelSeries, providerSeries } from '../src/shared/series.ts';
import { computeTokens } from '../src/shared/tokens.ts';
import type { MachineUsage, UsageTuple } from '../src/shared/types.ts';
import { dayData, tokenMix, usageCalendar, usagePeriods, type DayData } from '../src/shared/usage.ts';
import { modelNote } from '../src/web/activity.tsx';
import { DayTip, indexDays, sentence, tipPlace } from '../src/web/days.tsx';
import { segments } from '../src/web/pages/workspace.tsx';
import { MachineMonths } from '../src/web/trends.tsx';
import { api, app, MACHINE_A, MACHINE_B, mark, octo, ORIGIN, SECRET_NAME, signIn, upload, webLogin, webPost } from './harness.ts';

const TZ = 'Asia/Seoul';

/** One row of input tokens per day, as "tool" -> count, so a day's total is easy to read off. */
const day = (counts: Record<string, number>): Record<string, UsageTuple> =>
  Object.fromEntries(Object.entries(counts).map(([tool, count]) => [`${tool}/m`, [count, 0, 0, 0, 1]]));

const days = (usage: Record<string, Record<string, number>>) => Object.fromEntries(Object.entries(usage).map(([date, counts]) => [date, day(counts)]));

function tokensFor(machine: Omit<MachineUsage, 'id'>, now: string) {
  const tokens = computeTokens([{ id: MACHINE_A, ...machine }], {}, TZ, new Date(now), null);
  assert.ok(tokens);
  return tokens;
}

/** A published profile with these days, and the public and private pages that show it. */
async function pages(usage: Record<string, unknown>) {
  const context = app();
  const token = await signIn(context);
  assert.equal((await context.call('/v1/usage', api(token, 'PUT', { ...upload(MACHINE_A), days: {}, ...usage }))).status, 200);
  await context.call('/v1/me', api(token, 'PATCH', { public: true }));
  const cookie = await webLogin(context);
  const profile = await (await context.call('/u/octo')).text();
  const dashboard = await (await context.call('/me', { headers: { cookie } })).text();
  async function range(key: string, owner = false) {
    const path = owner ? '/me' : '/u/octo';
    return (await context.call(`${path}?range=${key}`, owner ? { headers: { cookie } } : {})).text();
  }
  return { context, cookie, profile, dashboard, range };
}

/** The panel that starts at `opening`, up to the next panel. */
function panel(page: string, opening: string): string {
  const start = page.indexOf(opening);
  assert.notEqual(start, -1, `the page has ${opening}`);
  const end = page.indexOf('<section class="panel', start + opening.length);
  return page.slice(start, end === -1 ? undefined : end);
}

test('the dashboard and profile chart dated tokens and provider shares for the same selected window', async () => {
  const { dashboard, profile, context, cookie, range } = await pages({
    days: days({ '2026-09-12': { pi: 500 }, '2026-10-20': { codex: 200 }, '2026-11-09': { claude: 50 } }),
    totals: { claude: { scope: 'machine', total: 1000, asOf: '2026-09-01' } },
  });
  const windows = await Promise.all(['7', '30', '90'].map(async size => {
    const [owner, visitor] = await Promise.all([range(size, true), range(size)]);
    const body = (html: string) => html.split('<div id="periods">')[1].split('<div class="activity-panels" id="token-mix">')[0];
    assert.equal(body(owner), body(visitor), 'both reports use the same controls and dates');
    return body(owner);
  }));
  for (const [index, expected] of [50, 250, 750].entries()) {
    const body = windows[index];
    assert.ok(body.includes(`title="${expected} tokens"`));
    assert.equal(count(body, /class="plot-slot"/g), [7, 30, 90][index]);
    assert.match(body, /title="2026-11-09 · 50 tokens"/);
  }
  // Each provider beside its color, which is the same one in every window: Codex aqua, Claude Code orange.
  const row = (slot: number, name: string, tokens: string, share: string) =>
    `<td><i style="background:var(--s${slot})"></i>${name}</td><td class="num" title="${tokens} tokens">${tokens}</td><td class="num"><strong>${share}</strong></td>`;
  assert.ok(windows[1].includes(row(3, `${mark('codex')}Codex`, '200', '80.0%')));
  assert.ok(windows[1].includes(row(2, `${mark('claude')}Claude Code`, '50', '20.0%')));
  assert.ok(windows[0].includes(row(2, `${mark('claude')}Claude Code`, '50', '100.0%')));
  assert.match(await range('30', true), /Missing history/, 'the earlier range begins before recorded history');
  assert.match(await range('7'), /New activity/, 'a zero baseline has no percentage');
  assert.doesNotMatch(windows[1], /Pi<\/td>/);
  // Every tool logged the same model, so each window names one model for all its tokens.
  for (const [index, expected] of ['50', '250', '750'].entries()) assert.ok(windows[index].includes(row(1, 'm', expected, '100.0%')), `${expected} tokens of the model`);
  assert.ok(windows[2].includes(row(4, `${mark('pi')}Pi`, '500', '66.7%')), 'a tool with no color of its own takes the first free one');
  // A day's bar is split by provider, and the chart names each color it uses.
  assert.match(windows[1], /title="2026-11-09 · 50 tokens"><i class="plot-bar" style="height:25\.00%"><b style="flex-grow:100\.00;background:var\(--s2\)"><\/b><\/i>/);
  assert.match(windows[1], /<ul aria-label="Providers"><li><i style="background:var\(--s2\)"><\/i>Claude Code<\/li><li><i style="background:var\(--s3\)"><\/i>Codex<\/li><\/ul>/);
  assert.match(windows[1], /title="2026-11-08 · 0 tokens"><\/span>/, 'a day without usage has no bar');
  assert.doesNotMatch(windows[1], / aria-pressed=/, 'the switch to models is offered once the scripts that work it run');
  assert.ok(dashboard.includes('title="1,750"'), 'undated usage still counts in lifetime');
  assert.doesNotMatch(profile, /dashboard\.js|me\/report\.svg|usage-window/);
  // Both pages default to a 30-day view.
  const chart = panel(profile, '<section class="trend-card" aria-label="Daily token usage, 2026-10-11 – 2026-11-09">');
  assert.equal(count(chart, /class="plot-slot"/g), 30);
  assert.match(chart, /title="2026-11-09 · 50 tokens"/);
  assert.equal(count(profile, /class="trend-card"/g), 1);
  await context.call('/me/visibility', webPost(cookie, 'public=0'));
  assert.equal((await context.call('/me/report.svg')).headers.get('location'), '/login');
  const report = await context.call('/me/report.svg', { headers: { cookie } });
  assert.equal(report.status, 200);
  assert.equal(report.headers.get('cache-control'), 'no-store');
  assert.match(report.headers.get('content-type') ?? '', /image\/svg\+xml/);
  assert.match(await report.text(), /@octo/);
});

const calendarOf = (page: string) => panel(page, '<section class="panel panes" role="group" aria-label="AI usage calendar">');
const periodsOf = (page: string) => page.split('<div id="periods">')[1].split('<div id="token-chart">')[0];
const panesOf = (section: string) => section.split('<div class="pane">').slice(1);
const count = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].length;

test('the newest calendar view is the last 53 weeks, Monday first, through today', () => {
  // A Wednesday in Seoul.
  const tokens = tokensFor({ days: days({ '2026-11-11': { claude: 1600 }, '2026-11-10': { claude: 100 }, '2026-11-02': { claude: 1 } }) }, '2026-11-11T05:00:00Z');
  const [recent] = usageCalendar(dayData(tokens));
  assert.deepEqual([recent.key, recent.label, recent.start, recent.end], ['recent', 'Last 12 months', '2025-11-10', '2026-11-11']);
  assert.equal(recent.weeks.length, 53);
  assert.ok(recent.weeks.every((week) => week.days.length === 7));
  assert.equal(recent.weeks[0].days[0]?.date, '2025-11-10', 'the first column starts on a Monday');
  assert.deepEqual(recent.weeks.at(-1)!.days.map((slot) => slot?.date ?? null), ['2026-11-09', '2026-11-10', '2026-11-11', null, null, null, null]);
  assert.equal(recent.weeks.flatMap((week) => week.days).filter(Boolean).length, 52 * 7 + 3);
  assert.deepEqual([recent.total, recent.activeDays], [1701, 3]);

  const level = (date: string) => recent.weeks.flatMap((week) => week.days).find((slot) => slot?.date === date)!.level;
  assert.deepEqual(['2026-11-11', '2026-11-10', '2026-11-02', '2026-11-03'].map(level), [4, 1, 1, 0], 'levels follow the square root, and any usage shows');
});

test('a month is named above its first week, unless the name would run into the next or off the edge', () => {
  const months = (now: string) => {
    const [recent] = usageCalendar(dayData(tokensFor({ days: days({ '2026-11-02': { claude: 1 } }) }, now)));
    return recent.weeks.map((week) => week.month);
  };
  const named = (labels: (string | null)[]) => labels.filter(Boolean).join(' ');
  // From Monday 2025-11-10: December's first Monday is three columns on, so November keeps its name.
  const wide = months('2026-11-11T05:00:00Z');
  assert.equal(named(wide), 'Nov Dec Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov');
  assert.deepEqual([wide[0], wide[3], wide[51], wide[52]], ['Nov', 'Dec', 'Nov', null]);
  // From Monday 2025-11-17, December is two columns on, and its name would overlap November's.
  const tight = months('2026-11-18T05:00:00Z');
  assert.equal(named(tight), 'Dec Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov');
  assert.deepEqual([tight[0], tight[2]], [null, 'Dec']);
  // December 2026 has its first Monday in the last column, where its name would stick out.
  const edge = months('2026-12-08T05:00:00Z');
  assert.equal(named(edge), 'Dec Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov');
  assert.equal(edge.at(-1), null);
});

test('each calendar year with usage gets its own view, the newest four at most', () => {
  const tokens = tokensFor({ days: days({
    '2021-06-01': { claude: 1 }, '2022-06-01': { claude: 2 }, '2023-06-01': { claude: 3 }, '2024-02-29': { claude: 4 },
    '2025-12-31': { claude: 5 }, '2026-01-01': { claude: 6 }, '2026-11-09': { claude: 7 }, '2026-11-10': { claude: 800 },
  }) }, '2026-11-09T05:00:00Z');
  const views = usageCalendar(dayData(tokens));
  assert.deepEqual(views.map((view) => view.key), ['recent', '2026', '2025', '2024', '2023']);

  const drawn = (key: string) => views.find((view) => view.key === key)!.weeks.flatMap((week) => week.days).filter((slot) => slot !== null);
  const [, thisYear, lastYear, leapYear] = views;
  assert.deepEqual([lastYear.start, lastYear.end, lastYear.weeks.length, drawn('2025').length], ['2025-01-01', '2025-12-31', 53, 365]);
  assert.deepEqual(lastYear.weeks[0].days.map((slot) => slot?.date ?? null), [null, null, '2025-01-01', '2025-01-02', '2025-01-03', '2025-01-04', '2025-01-05']);
  assert.deepEqual([lastYear.total, lastYear.activeDays, lastYear.weeks[0].month], [5, 1, 'Jan']);
  assert.deepEqual([leapYear.weeks.length, drawn('2024').length, leapYear.total], [53, 366, 4]);

  // The year in progress stops at today, and keeps the room for the rest of it.
  assert.deepEqual([thisYear.start, thisYear.end, thisYear.weeks.length, drawn('2026').length], ['2026-01-01', '2026-11-09', 53, 313]);
  assert.deepEqual([thisYear.total, thisYear.activeDays], [13, 2], 'a date a machine is already on, ahead of the profile, is left for tomorrow');
  assert.equal(drawn('recent').some((slot) => slot.date > '2026-11-09'), false);
  assert.equal(thisYear.weeks.at(-1)!.month, null);
});

test('before scripts run, a day with usage says its total in a title, with its providers in the last 12 months', async () => {
  const { profile, dashboard } = await pages({ days: days({
    '2026-11-09': { codex: 125, pi: 75 }, '2026-03-04': { claude: 50 }, '2025-11-10': { claude: 40 }, '2025-11-09': { claude: 30 },
  }) });
  for (const page of [profile, dashboard]) {
    const calendar = calendarOf(page);
    const [recent, thisYear, lastYear] = panesOf(calendar);

    // Today is a Monday: 52 whole weeks and one day, three of them with usage.
    assert.equal(count(recent, /<div class="weeks"/g), 1);
    assert.match(recent, /<div class="weeks" role="group" aria-label="AI usage per day from 2025-11-10 to 2026-11-09: 290 tokens on 3 days\.">/);
    const grid = recent.slice(recent.indexOf('<div class="weeks"'), recent.indexOf('<p class="scale"'));
    assert.equal(count(grid, /class="day"/g), 365);
    assert.equal(count(grid, /class="day" data-level/g), 3);
    // Every day carries its date, which is how the scripts know what was pointed at.
    assert.equal(count(grid, /class="day" (data-level="\d" )?data-date="\d{4}-\d\d-\d\d"/g), 365);
    assert.match(recent, /<span class="day" data-level="4" data-date="2026-11-09" title="2026-11-09 · 200 tokens · Codex 125, Pi 75" role="img" aria-label="2026-11-09 · 200 tokens"><\/span>/);
    assert.match(recent, /<span class="day" data-level="2" data-date="2025-11-10" title="2025-11-10 · 40 tokens · Claude Code 40" role="img" aria-label="2025-11-10 · 40 tokens"><\/span>/, 'the first day of the 53 weeks');
    // A day with usage has a name a screen reader can read, whether or not the scripts run. The title is for a mouse.
    assert.equal(count(grid, /role="img" aria-label="\d{4}-\d\d-\d\d · [\d,]+ tokens"/g), 3);
    assert.match(recent, /<span class="day" data-date="2026-11-08"><\/span>/, 'a day without usage has nothing to say');
    assert.doesNotMatch(recent, /2025-11-09/, 'the day before the 53 weeks begin');
    assert.match(recent, /<p class="muted">2025-11-10 – 2026-11-09 · Asia\/Seoul · 290 tokens on 3 days<\/p>/);

    // The calendar years show the same days, with their totals.
    assert.match(thisYear, /<span class="day" data-level="4" data-date="2026-11-09" title="2026-11-09 · 200 tokens" role="img" aria-label="2026-11-09 · 200 tokens"><\/span>/);
    assert.match(thisYear, /2026-01-01 – 2026-11-09 · Asia\/Seoul · 250 tokens on 2 days/);
    assert.equal(count(thisYear, /class="day" (data-level="\d" )?data-date=/g), 313, 'the year in progress stops at today');
    assert.match(lastYear, /<span class="day" data-level="4" data-date="2025-11-09" title="2025-11-09 · 30 tokens" role="img" aria-label="2025-11-09 · 30 tokens"><\/span>/, 'a day the 53 weeks no longer reach');
    assert.match(lastYear, /<span class="day" data-level="4" data-date="2025-11-10" title="2025-11-10 · 40 tokens" role="img" aria-label="2025-11-10 · 40 tokens"><\/span>/);
    assert.match(lastYear, /2025-01-01 – 2025-12-31 · Asia\/Seoul · 70 tokens on 2 days/);
    // Nothing in the calendar is a stop for the Tab key until the scripts make the days answer to the arrow keys.
    assert.doesNotMatch(calendar, /<button|popover|tabindex/i);
  }
});

const KEYS = { providers: [{ key: 'codex', label: 'Codex', slot: 3 }, { key: 'pi', label: 'Pi', slot: 4 }], models: [{ key: 'gpt-6-astra', label: 'gpt-6-astra', slot: 1 }, { key: 'kimi', label: 'kimi', slot: 2 }] };

test('a day that is pointed at shows its total, then its providers and its models with their shares', () => {
  const data: DayData = { today: '2026-11-09', years: [2026], ...KEYS, days: [['2026-11-09', 2000, [0, 1500, 1, 500], [0, 1200, 1, 300, -1, 100]]] };
  const day = indexDays(data).get('2026-11-09');
  assert.deepEqual(day?.providers, [{ label: 'Codex', slot: 3, place: 0, tokens: 1500 }, { label: 'Pi', slot: 4, place: 1, tokens: 500 }]);
  assert.deepEqual(day?.models.at(-1), { label: 'Other models', slot: 0, place: -1, tokens: 100 });

  const tip = renderToStaticMarkup(createElement(DayTip, { date: '2026-11-09', day, anchor: { left: 0, right: 0, top: 0, bottom: 0 } }));
  assert.match(tip, /<p class="tip-date">Mon, Nov 9, 2026<\/p><p class="tip-total"><strong>2,000<\/strong> tokens<\/p>/);
  const rows = [...tip.matchAll(/<p class="tip-(head|row)">(?:<i style="background:var\(--s(\d)\)"><\/i><span>([^<]+)<\/span><b>([^<]+)<\/b><em>([^<]+)<\/em>|([^<]+))<\/p>/g)]
    .map(([, kind, slot, name, tokens, share, heading]) => (kind === 'head' ? heading : [slot, name, tokens, share].join(' ')));
  assert.deepEqual(rows, [
    'Providers', '3 Codex 1.5k 75%', '4 Pi 500 25%',
    // A model's share is of the tokens a model is named for, which the note below gives.
    'Models', '1 gpt-6-astra 1.2k 60%', '2 kimi 300 15%', '0 Other models 100 5.0%', '0 Model unknown 400 20%',
  ]);
  assert.match(tip, /Model unknown/);
  assert.match(tip, /^<div class="tip" aria-hidden="true"/, 'a screen reader hears the day as a sentence instead');

  const empty = renderToStaticMarkup(createElement(DayTip, { date: '2026-11-08', day: undefined, anchor: { left: 0, right: 0, top: 0, bottom: 0 } }));
  assert.match(empty, /<p class="tip-date">Sun, Nov 8, 2026<\/p><p class="tip-total">No usage<\/p><\/div>$/);
});

test('the days sent to the browser name each provider and model once, and add up only a day’s models that have no color', () => {
  const models = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'];
  const tokens = tokensFor({ days: {
    '2026-11-07': { 'codex/j': [3, 0, 0, 0, 1] },
    '2026-11-08': Object.fromEntries(models.map((model, index): [string, UsageTuple] => [`codex/${model}`, [100 - index * 10, 0, 0, 0, 1]])),
    '2026-11-09': { 'claude/a': [30, 0, 0, 0, 1], 'codex/a': [20, 0, 0, 0, 1], 'local-ai/h': [5, 0, 0, 0, 1] },
  } }, '2026-11-09T05:00:00Z');
  const data = dayData(tokens);
  assert.deepEqual([data.today, data.years], ['2026-11-09', [2026]]);
  assert.deepEqual(data.providers, [{ key: 'codex', label: 'Codex', slot: 3 }, { key: 'claude', label: 'Claude Code', slot: 2 }, { key: 'local-ai', label: 'local-ai', slot: 4 }]);
  assert.deepEqual(data.models.map((item) => [item.key, item.slot]), [['a', 1], ['b', 2], ['c', 3], ['d', 4], ['e', 5], ['f', 6], ['g', 7], ['h', 8], ['i', 0], ['j', 0]]);
  assert.deepEqual(data.days, [
    // A model among a day's largest five is named, with a color of its own or without.
    ['2026-11-07', 3, [0, 3], [9, 3]],
    // Past the fifth, a model with a color stays itself, so its color can be followed from day to day. Only the others are added up.
    ['2026-11-08', 550, [0, 550], [0, 100, 1, 90, 2, 80, 3, 70, 4, 60, 5, 50, 6, 40, 7, 30, -1, 30]],
    // A model reached through two tools is one model.
    ['2026-11-09', 55, [1, 30, 0, 20, 2, 5], [0, 50, 7, 5]],
  ]);

  // The details of a day have room for five models, and add up the rest themselves.
  const tip = renderToStaticMarkup(createElement(DayTip, { date: '2026-11-08', day: indexDays(data).get('2026-11-08'), anchor: { left: 0, right: 0, top: 0, bottom: 0 } }));
  const rows = [...tip.matchAll(/<p class="tip-row"><i style="background:var\(--s(\d)\)"><\/i><span>([^<]+)<\/span><b>([^<]+)<\/b>/g)].map(([, slot, name, count]) => [slot, name, count].join(' '));
  assert.deepEqual(rows, ['3 Codex 550', '1 a 100', '2 b 90', '3 c 80', '4 d 70', '5 e 60', '0 Other models 150']);
});

test('a day’s details stay on the screen: above the day, below it, or over it when neither side has room', () => {
  const screen = { width: 800, height: 600 };
  const at = (top: number, left = 400) => ({ left, right: left + 12, top, bottom: top + 12 });
  assert.deepEqual(tipPlace(at(400), { width: 240, height: 350 }, screen), { left: 286, top: 40 }, 'above, where there is room');
  assert.deepEqual(tipPlace(at(100), { width: 240, height: 350 }, screen), { left: 286, top: 122 }, 'below, when there is none above');
  // 350 tall fits on neither side of a day at 300 in a screen of 600. Below would run 84 past the bottom.
  assert.deepEqual(tipPlace(at(300), { width: 240, height: 350 }, screen), { left: 286, top: 8 }, 'on the roomier side, held inside the screen');
  assert.equal(tipPlace(at(280), { width: 240, height: 350 }, screen).top, 242, 'which is below when below is roomier');
  for (const top of [0, 150, 300, 450, 588]) {
    const placed = tipPlace(at(top), { width: 240, height: 350 }, screen);
    assert.ok(placed.top >= 8 && placed.top + 350 <= 592, `a day at ${top} keeps its details between the edges`);
  }
  assert.deepEqual([tipPlace(at(400, 0), { width: 240, height: 100 }, screen).left, tipPlace(at(400, 790), { width: 240, height: 100 }, screen).left], [8, 552], 'and never past the left or the right edge');
  // Taller than the screen itself, it starts at the top. `DayTip` names fewer rows before it comes to that.
  assert.equal(tipPlace(at(300), { width: 240, height: 700 }, screen).top, 8);
});

test('a day’s details name five providers and five models, and add up the rest in a row that says so', () => {
  const names = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => ({ key: `${prefix}${index}`, label: `${prefix}${index}`, slot: index < 8 ? index + 1 : 0 }));
  const pairs = (count: number) => Array.from({ length: count }, (_, index) => [index, (count - index) * 10]).flat();
  const data: DayData = { today: '2026-11-09', years: [2026], providers: names('tool', 7), models: names('model', 6), days: [['2026-11-09', 280, pairs(7), pairs(6)]] };
  const tip = renderToStaticMarkup(createElement(DayTip, { date: '2026-11-09', day: indexDays(data).get('2026-11-09'), anchor: { left: 0, right: 0, top: 0, bottom: 0 } }));
  const rows = [...tip.matchAll(/<p class="tip-row"><i style="background:var\(--s(\d)\)"><\/i><span>([^<]+)<\/span><b>([^<]+)<\/b>/g)].map(([, slot, name, count]) => [slot, name, count].join(' '));
  assert.deepEqual(rows, [
    '1 tool0 70', '2 tool1 60', '3 tool2 50', '4 tool3 40', '5 tool4 30', '0 Other providers 30',
    // One model past the fifth keeps its name: a row that adds up one name would only hide it.
    '1 model0 60', '2 model1 50', '3 model2 40', '4 model3 30', '5 model4 20', '6 model5 10', '0 Model unknown 70',
  ]);
});

test('a screen reader hears everything a day’s details show, as one sentence', () => {
  const data: DayData = { today: '2026-11-09', years: [2026], ...KEYS, days: [
    ['2026-11-07', 500, [0, 500], []],
    ['2026-11-08', 400, [1, 400], [1, 400]],
    ['2026-11-09', 2000, [0, 1500, 1, 500], [0, 1200, 1, 300, -1, 100]],
  ] };
  const days = indexDays(data);
  // The details are hidden from it, so the sentence has their tokens and shares, models too.
  assert.equal(
    sentence('2026-11-09', days.get('2026-11-09')),
    'Mon, Nov 9, 2026: 2,000 tokens. Providers: Codex 1.5k, 75%; Pi 500, 25%. Models: gpt-6-astra 1.2k, 60%; kimi 300, 15%; Other models 100, 5.0%; Model unknown 400, 20%.',
  );
  assert.equal(sentence('2026-11-08', days.get('2026-11-08')), 'Sun, Nov 8, 2026: 400 tokens. Providers: Pi 400, 100%. Models: kimi 400, 100%.');
  assert.equal(sentence('2026-11-07', days.get('2026-11-07')), 'Sat, Nov 7, 2026: 500 tokens. Providers: Codex 500, 100%. Models: Model unknown 500, 100%.');
  assert.equal(sentence('2026-11-06', days.get('2026-11-06')), 'Fri, Nov 6, 2026: no usage.');
});

test('the gaps inside a day’s bar shrink with the bar, so a small day keeps its colors', () => {
  const bar = STYLE.match(/\.plot-bar\{([^}]*)\}/)?.[1] ?? '';
  // A fixed gap between two parts is all of a bar two pixels tall, and would leave it empty.
  assert.doesNotMatch(bar, /\bgap:/, 'no fixed gap');
  assert.match(bar, /container-type:size/, 'the bar is what its parts measure against');
  assert.ok(STYLE.includes('.plot-bar b + b{margin-bottom:0;margin-bottom:min(2px,4cqh);}'), 'a gap is at most a twenty-fifth of the bar, and none where that can’t be measured');
});

test('a day’s bar by model keeps each color’s own tokens, and leaves pale what no model is named for', () => {
  // Logs name models for 400 of the day’s 1,000 tokens. The models must not be stretched over the rest.
  const data: DayData = { today: '2026-11-09', years: [2026], ...KEYS, days: [
    ['2026-11-08', 1000, [0, 1000], [1, 300, 0, 100]],
    ['2026-11-09', 500, [0, 500], []],
  ] };
  const days = indexDays(data);
  const bar = (date: string, by: 'providers' | 'models') => segments(days.get(date), by).map((part) => [part.label, part.slot, part.tokens]);
  assert.deepEqual(bar('2026-11-08', 'models'), [['gpt-6-astra', 1, 100], ['kimi', 2, 300], ['Model unknown', -1, 600]], 'in the profile’s order, not the day’s');
  assert.deepEqual(bar('2026-11-09', 'models'), [['Model unknown', -1, 500]], 'a day only a tool’s own figure covers');
  assert.deepEqual(bar('2026-11-08', 'providers'), [['Codex', 3, 1000]], 'providers always add up to the day');
  assert.deepEqual(segments(undefined, 'models'), []);
});

test('the calendar switches between the last 12 months and the years with radio inputs the stylesheet pairs with panes', async () => {
  const everyYear = days({ '2021-06-01': { claude: 1 }, '2022-06-01': { claude: 1 }, '2023-06-01': { claude: 1 }, '2024-06-01': { claude: 1 }, '2025-06-01': { claude: 1 }, '2026-06-01': { claude: 1 } });
  const { profile } = await pages({ days: everyYear });
  const calendar = calendarOf(profile);
  // React writes a radio's name after its id, and closes the tag; the server's own pages did neither.
  const radio = (name: string, key: string, checked = false) =>
    `<input type="radio" (?:name="${name}" id="${name}-${key}"|id="${name}-${key}" name="${name}")${checked ? ' checked(?:="")?' : ''}\\/?>`;
  assert.match(calendar, new RegExp(`<section class="panel panes" role="group" aria-label="AI usage calendar">${radio('range', 'recent', true)}${['2026', '2025', '2024', '2023'].map((year) => radio('range', year)).join('')}\\n?<header`));
  assert.deepEqual([...calendar.matchAll(/<label for="range-([^"]+)" data-label="([^"]+)">([^<]+)<\/label>/g)].map((match) => match.slice(1)),
    [['recent', 'Last 12 months', 'Last 12 months'], ['2026', '2026', '2026'], ['2025', '2025', '2025'], ['2024', '2024', '2024'], ['2023', '2023', '2023']]);
  assert.equal(panesOf(calendar).length, 5);
  assert.equal(count(calendar, /<p class="scale" aria-hidden="true"><small>Less<\/small>/g), 5);
  assert.equal(count(periodsOf(profile), /href="\?range=[^"]+#periods"/g), 7);
  // The calendar may not hold more panes than the stylesheet has rules for.
  for (const index of [1, 2, 3, 4, 5]) {
    assert.ok(STYLE.includes(`.panes > input:nth-of-type(${index}):checked ~ .pane:nth-of-type(${index})`));
    assert.ok(STYLE.includes(`.panes > input:nth-of-type(${index}):checked ~ .panel-head label:nth-of-type(${index})`));
    assert.ok(STYLE.includes(`.panes > input:nth-of-type(${index}):focus-visible ~ .panel-head label:nth-of-type(${index})`));
  }
  assert.doesNotMatch(profile, /<script/i);
});

const KNOWN: Omit<MachineUsage, 'id'> = {
  days: days({
    '2026-09-30': { codex: 500 },
    '2026-10-01': { codex: 3 }, '2026-10-10': { claude: 1000 }, '2026-10-11': { claude: 20 }, '2026-10-31': { pi: 100 },
    '2026-11-01': { pi: 7 }, '2026-11-02': { codex: 5 }, '2026-11-03': { codex: 40 }, '2026-11-09': { claude: 10 },
    '2026-11-10': { claude: 9999 },
  }),
  // Claude Code's own total: 5,000 tokens from before its logs begin, which have no date.
  totals: { claude: { scope: 'machine', total: 5000, asOf: '2026-09-01' } },
};

test('each period adds up the dated days inside it, and lifetime takes the tools’ own totals', () => {
  // The shares have a test of their own, below.
  const [lifetime, last30, last7, month, lastMonth] = usagePeriods(tokensFor(KNOWN, '2026-11-09T05:00:00Z')).map(({ providers: _, models: __, named: ___, ...period }) => period);
  assert.deepEqual(lifetime, {
    key: 'all', label: 'Lifetime', range: null, total: 16_684, activeDays: 10,
    top: { tool: 'claude', share: 16_029 / 16_684 }, busiest: { date: '2026-11-10', total: 9999 }, firstDay: '2026-09-30',
  });
  assert.deepEqual(last30, {
    key: '30', label: 'Last 30 days', range: { start: '2026-10-11', end: '2026-11-09', days: 30 }, total: 182, activeDays: 6,
    top: { tool: 'pi', share: 107 / 182 }, busiest: { date: '2026-10-31', total: 100 },
  });
  assert.deepEqual(last7, {
    key: '7', label: 'Last 7 days', range: { start: '2026-11-03', end: '2026-11-09', days: 7 }, total: 50, activeDays: 2,
    top: { tool: 'codex', share: 0.8 }, busiest: { date: '2026-11-03', total: 40 },
  });
  assert.deepEqual(month, {
    key: 'month', label: 'This month', range: { start: '2026-11-01', end: '2026-11-09', days: 9 }, total: 62, activeDays: 4,
    top: { tool: 'codex', share: 45 / 62 }, busiest: { date: '2026-11-03', total: 40 },
  });
  assert.deepEqual(lastMonth, {
    key: 'last-month', label: 'Last month', range: { start: '2026-10-01', end: '2026-10-31', days: 31 }, total: 1123, activeDays: 4,
    top: { tool: 'claude', share: 1020 / 1123 }, busiest: { date: '2026-10-10', total: 1000 },
  });
});

test('each period splits its tokens by provider and by model, and says how many of them name a model', () => {
  const mixed: Omit<MachineUsage, 'id'> = {
    days: {
      '2026-10-01': { 'claude/opus': [600, 0, 0, 0, 1], 'codex/gpt': [300, 0, 0, 0, 1] },
      // The same model through two tools counts once, as one model.
      '2026-11-05': { 'claude/opus': [50, 0, 0, 0, 1], 'amp/opus': [30, 0, 0, 0, 1], 'codex/gpt': [20, 0, 0, 0, 1] },
      '2026-11-09': { 'claude/sonnet': [100, 0, 0, 0, 1] },
    },
    // Codex counts its own days, and counted more on November 5 than the logs hold.
    totals: { codex: { scope: 'machine', total: 5000, asOf: '2026-11-06', daily: { '2026-10-01': 300, '2026-11-05': 120 } } },
  };
  const [lifetime, last30, last7] = usagePeriods(tokensFor(mixed, '2026-11-09T05:00:00Z'));
  const rows = (list: { key: string; tokens: number; share: number }[]) => list.map((row) => [row.key, row.tokens, Number(row.share.toFixed(3))]);

  assert.deepEqual([last7.total, last7.named], [300, 200]);
  assert.deepEqual(rows(last7.providers), [['claude', 150, 0.5], ['codex', 120, 0.4], ['amp', 30, 0.1]]);
  assert.deepEqual(rows(last7.models), [['sonnet', 100, 0.333], ['opus', 80, 0.267], ['gpt', 20, 0.067], ['Model unknown', 100, 0.333]], 'shares of all tokens');
  assert.deepEqual(last7.top, { tool: 'claude', share: 0.5 });
  assert.deepEqual(rows(last30.providers), rows(last7.providers), 'October 1 is before the last 30 days');

  // Lifetime takes each tool's own total, and each model's, which reach back before the dated days.
  assert.equal(lifetime.total, 5780);
  assert.deepEqual(rows(lifetime.providers), [['codex', 5000, 0.865], ['claude', 750, 0.13], ['amp', 30, 0.005]]);
  assert.deepEqual(rows(lifetime.models), [['opus', 680, 0.118], ['gpt', 320, 0.055], ['sonnet', 100, 0.017], ['Model unknown', 4680, 0.81]]);
  assert.equal(lifetime.named, 1100);
});

test('the periods show their providers and models in colors that hold from one period to the next', async () => {
  const { range } = await pages({
    days: {
      '2026-10-01': { 'codex/gpt': [900, 0, 0, 0, 1] },
      '2026-11-09': { 'claude/opus': [60, 0, 0, 0, 1], 'pi/kimi': [40, 0, 0, 0, 1] },
    },
    totals: { codex: { scope: 'machine', total: 3000, asOf: '2026-11-01', daily: { '2026-10-01': 900 } } },
  });
  const breakdown = (pane: string, title: string) => {
    const start = pane.indexOf(`<div class="breakdown"><h3>${title}</h3>`);
    assert.notEqual(start, -1, title);
    const part = pane.slice(start, pane.indexOf('</table>', start));
    return {
      bar: /<div class="mix-bar" role="img" aria-label="([^"]+)">/.exec(part)?.[1],
      segments: [...part.matchAll(/<span style="flex-grow:([\d.]+);background:var\(--s(\d)\)" title="([^"]+)"><\/span>/g)].map((match) => match.slice(1)),
      rows: [...part.matchAll(/<tr><td><i style="background:var\(--s(\d)\)"><\/i>(?:<svg[^>]*><use[^>]*\/><\/svg>)?([^<]+)<\/td><td class="num" title="([^"]+)">([^<]+)<\/td><td class="num"><strong>([^<]+)<\/strong><\/td><\/tr>/g)].map((match) => match.slice(1)),
    };
  };
  for (const owner of [false, true]) {
    const lifetime = periodsOf(await range('all', owner));
    const last7 = periodsOf(await range('7', owner));
    const providers = breakdown(lifetime, 'By provider');
    assert.equal(providers.bar, 'Codex 96.8%, Claude Code 1.9%, Pi 1.3%');
    assert.deepEqual(providers.segments, [['96.77', '3', 'Codex · 96.8% · 3,000 tokens'], ['1.94', '2', 'Claude Code · 1.9% · 60 tokens'], ['1.29', '4', 'Pi · 1.3% · 40 tokens']]);
    // Each part is named beside its color, so the colors are never the only way to tell them apart.
    assert.deepEqual(providers.rows, [['3', 'Codex', '3,000 tokens', '3k', '96.8%'], ['2', 'Claude Code', '60 tokens', '60', '1.9%'], ['4', 'Pi', '40 tokens', '40', '1.3%']]);
    assert.deepEqual(breakdown(lifetime, 'By model').rows, [['1', 'gpt', '900 tokens', '900', '29.0%'], ['2', 'opus', '60 tokens', '60', '1.9%'], ['3', 'kimi', '40 tokens', '40', '1.3%'], ['0', 'Model unknown', '2,100 tokens', '2.1k', '67.7%']]);
    assert.match(lifetime, /Models are named for 1k of these 3\.1k tokens. The rest are missing model details\./);

    // The week has no Codex, and Claude Code, Pi and their models keep the colors they have for the lifetime.
    assert.deepEqual(breakdown(last7, 'By provider').rows, [['2', 'Claude Code', '60 tokens', '60', '60.0%'], ['4', 'Pi', '40 tokens', '40', '40.0%']]);
    assert.deepEqual(breakdown(last7, 'By model').rows, [['2', 'opus', '60 tokens', '60', '60.0%'], ['3', 'kimi', '40 tokens', '40', '40.0%']]);
    assert.doesNotMatch(last7, /Models are named for/, 'nothing to explain when every token names its model');
  }
  for (const slot of [0, 1, 2, 3, 4, 5, 6, 7, 8]) assert.equal(count(STYLE, new RegExp(`--s${slot}:#[0-9a-f]{6}`, 'g')), 2, `series color ${slot} has a value for light and for dark`);
});

test('three tools keep one color on every profile, the rest take the free ones in order of use, and names past the eighth share gray', () => {
  const slots = (tools: string[]) => providerSeries(tools).map((item) => item.slot);
  assert.deepEqual(providerSeries(['codex', 'claude', 'gemini']).map((item) => [item.key, item.label, item.slot]), [['codex', 'Codex', 3], ['claude', 'Claude Code', 2], ['gemini', 'Gemini CLI', 1]]);
  assert.deepEqual(slots(['pi', 'claude', 'amp']), [4, 2, 5], 'whatever its rank, Claude Code is orange');
  assert.deepEqual(slots(['a1', 'a2', 'a3', 'a4', 'a5', 'claude', 'a6', 'a7', 'a8']), [4, 5, 6, 7, 8, 2, 1, 3, 0], 'a color promised to a tool the profile doesn’t use is given out last');
  // A provider's ID comes from an upload, and may be the name of something every object has.
  assert.deepEqual(slots(['constructor', 'claude']), [4, 2]);
  assert.deepEqual(modelSeries(['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8', 'm9', 'm10']).map((item) => item.slot), [1, 2, 3, 4, 5, 6, 7, 8, 0, 0]);
});

test('names without a color of their own are shown together, as one gray part', async () => {
  const many = Object.fromEntries(Array.from({ length: 10 }, (_, index): [string, UsageTuple] => [`claude/model-${index}`, [100 - index, 0, 0, 0, 1]]));
  const { profile } = await pages({ days: { '2026-11-09': many } });
  const lifetime = periodsOf(profile);
  assert.match(lifetime, /<td><i style="background:var\(--s8\)"><\/i>model-7<\/td>/);
  assert.match(lifetime, /<td><i style="background:var\(--s0\)"><\/i>2 other models<\/td><td class="num" title="183 tokens">183<\/td>/);
  // The two the gray row adds up are each listed below it, so every model used can be read.
  const more = lifetime.slice(lifetime.indexOf('<details class="more-shares">'));
  assert.match(more, /^<details class="more-shares"><summary>Show the 2 other models<\/summary><table class="shares">/);
  assert.match(more, /<td><i style="background:var\(--s0\)"><\/i>model-8<\/td><td class="num" title="92 tokens">92<\/td>.*<td><i style="background:var\(--s0\)"><\/i>model-9<\/td><td class="num" title="91 tokens">91<\/td>/);
  assert.equal(count(lifetime.slice(lifetime.indexOf('<h3>By model</h3>')), /<span style="flex-grow:/g), 9, 'eight colors and one gray part');
});

test('a period names its largest models even when they have no color, as a model that is new has none', async () => {
  // Eight older models hold the eight colors. This week was two newer ones and a little of an old one.
  const old = Object.fromEntries(Array.from({ length: 8 }, (_, index): [string, UsageTuple] => [`claude/old-${index}`, [1000 - index, 0, 0, 0, 1]]));
  const { range } = await pages({ days: {
    '2026-09-01': old,
    '2026-11-08': { 'claude/brand-new': [600, 0, 0, 0, 1], 'claude/second-new': [300, 0, 0, 0, 1], 'claude/old-7': [100, 0, 0, 0, 1] },
  } });
  const lifetime = periodsOf(await range('all'));
  const last7 = periodsOf(await range('7'));
  const models = (pane: string) => [...pane.slice(pane.indexOf('<h3>By model</h3>')).matchAll(/<td><i style="background:var\(--s(\d)\)"><\/i>([^<]+)<\/td><td class="num" title="[^"]+">([^<]+)<\/td>/g)].map(([, slot, name, tokens]) => [slot, name, tokens].join(' '));
  assert.deepEqual(models(last7), ['0 brand-new 600', '0 second-new 300', '1 old-7 100'], 'named, in gray, ahead of a model that has a color');
  // Lifetime has ten names: the eight with colors, and the two without, which are added up.
  assert.deepEqual(models(lifetime).slice(-5), ['7 old-5 995', '8 old-6 994', '0 2 other models 900', '0 brand-new 600', '0 second-new 300']);
});

test('a period whose logs name more tokens than it counted says why', () => {
  const note = (total: number, named: number) => modelNote({ total, named, models: [{ key: 'gpt', tokens: named, share: 1 }] });
  assert.equal(note(1000, 1000), null);
  assert.equal(note(1000, 400), 'Models are named for 400 of these 1k tokens. The rest are missing model details.');
  // A tool’s own figure put a logged response outside the period, or counted less than its logs hold.
  assert.equal(note(300, 900), 'Logged responses name models for 900 tokens, more than the 300 counted in this period. A tool’s own daily figures can put a response on a neighbouring day.');
  assert.match(note(0, 500) ?? '', /^Logged responses name models for 500 tokens, more than the 0 counted/);
  assert.equal(modelNote({ total: 1000, named: 0, models: [] }), null, 'no models, nothing to explain');

  // A day says the same aloud, without calling more than its total a part of it.
  const data: DayData = { today: '2026-11-09', years: [2026], ...KEYS, days: [['2026-11-08', 300, [0, 300], [0, 900]]] };
  assert.equal(sentence('2026-11-08', indexDays(data).get('2026-11-08')), 'Sun, Nov 8, 2026: 300 tokens. Providers: Codex 300, 100%. Models · share of logged tokens: gpt-6-astra 900, 100%.');
});

test('a long name wraps in the chart’s key, and a day scrolled to stays clear of the weekday labels', () => {
  // A model’s name can be 120 characters with nowhere to break, wider than a phone.
  assert.ok(STYLE.includes('.plot-keys li{min-width:0;overflow-wrap:anywhere;}'));
  assert.match(STYLE, /\.plot-keys ul\{[^}]*min-width:0;/);
  // The weekday labels stay put over the days, 26 pixels wide. A day brought into view stops short of them.
  assert.ok(STYLE.includes('.weeks-scroll{overflow-x:auto;padding:6px;margin:-6px;scroll-padding-left:38px;}'));
  assert.match(STYLE, /\.weeks\{[^}]*grid-template-columns:26px;/);
});

test('periods follow the profile’s date across New Year and a leap day', () => {
  const ranges = (now: string) => usagePeriods(tokensFor({ days: days({ '2026-11-02': { claude: 1 } }) }, now)).map((period) => period.range);
  // Already January 2 in Seoul.
  assert.deepEqual(ranges('2027-01-01T16:00:00Z'), [
    null,
    { start: '2026-12-04', end: '2027-01-02', days: 30 }, { start: '2026-12-27', end: '2027-01-02', days: 7 },
    { start: '2027-01-01', end: '2027-01-02', days: 2 }, { start: '2026-12-01', end: '2026-12-31', days: 31 },
    { start: '2026-10-05', end: '2027-01-02', days: 90 }, { start: '2026-01-03', end: '2027-01-02', days: 365 },
  ]);
  assert.deepEqual(ranges('2028-03-01T05:00:00Z').slice(3), [
    { start: '2028-03-01', end: '2028-03-01', days: 1 }, { start: '2028-02-01', end: '2028-02-29', days: 29 },
    { start: '2027-12-03', end: '2028-03-01', days: 90 }, { start: '2027-03-02', end: '2028-03-01', days: 366 },
  ]);
});

test('the period tiles show each number on the public and the private page', async () => {
  const { range } = await pages(KNOWN);
  const tiles = (pane: string) => [...pane.matchAll(/<div class="figure"><span>([^<]+)<\/span><strong>([^<]*)<\/strong><span>([^<]*)<\/span><\/div>/g)].map((match) => match.slice(1));
  for (const owner of [true, false]) {
    const [lifetime, last30, last7, month, lastMonth] = await Promise.all(
      ['all', '30', '7', 'month', 'last-month'].map(async key => periodsOf(await range(key, owner))),
    );
    assert.deepEqual([...lifetime.matchAll(/<a href="\?range=([^"]+)#periods"[^>]*>([^<]+)<\/a>/g)].map(match => match.slice(1)),
      [['7', 'Last 7 days'], ['30', 'Last 30 days'], ['90', 'Last 90 days'], ['year', 'One year'], ['month', 'This month'], ['last-month', 'Last month'], ['all', 'Lifetime']]);
    assert.match(lifetime, /<a href="\?range=all#periods" aria-current="page">Lifetime/);
    assert.match(last30, /<input type="date"[^>]*name="from"/);
    assert.deepEqual(tiles(lifetime), [
      ['Tokens', '16.7k', '16,684 · 5,000 undated'], ['Active days', '10', 'since 2026-09-30'], ['Most used provider', 'Claude Code', '96.1% of tokens'],
      ['Busiest day', '2026-11-10', '10k tokens'],
    ]);
    assert.match(lifetime, /Undated usage counts only toward lifetime totals\./);
    assert.deepEqual(tiles(last30), [
      ['Tokens', '182', ''], ['Active days', '6', 'of 30 days'], ['Most used provider', 'Pi', '58.8% of tokens'], ['Busiest day', '2026-10-31', '100 tokens'],
    ]);
    assert.match(last30, /<p class="muted">2026-10-11 – 2026-11-09 · Asia\/Seoul. Ranking windows use UTC.<\/p>/);
    assert.deepEqual(tiles(last7), [
      ['Tokens', '50', ''], ['Active days', '2', 'of 7 days'], ['Most used provider', 'Codex', '80.0% of tokens'], ['Busiest day', '2026-11-03', '40 tokens'],
    ]);
    assert.deepEqual(tiles(month), [
      ['Tokens', '62', ''], ['Active days', '4', 'of 9 days so far'], ['Most used provider', 'Codex', '72.6% of tokens'], ['Busiest day', '2026-11-03', '40 tokens'],
    ]);
    assert.deepEqual(tiles(lastMonth), [
      ['Tokens', '1.1k', '1,123'], ['Active days', '4', 'of 31 days'], ['Most used provider', 'Claude Code', '90.8% of tokens'], ['Busiest day', '2026-10-10', '1k tokens'],
    ]);
    assert.match(lastMonth, /<p class="muted">2026-10-01 – 2026-10-31 · Asia\/Seoul. Ranking windows use UTC.<\/p>/);
  }
});

test('usage that is all undated counts for lifetime only', async () => {
  const undated: Omit<MachineUsage, 'id'> = { days: {}, totals: { claude: { scope: 'machine', total: 5000, asOf: '2026-01-01' } } };
  const tokens = tokensFor(undated, '2026-11-09T05:00:00Z');
  const [lifetime, ...others] = usagePeriods(tokens);
  assert.deepEqual([lifetime.total, lifetime.activeDays, lifetime.top, lifetime.busiest, lifetime.firstDay], [5000, 0, { tool: 'claude', share: 1 }, null, null]);
  for (const period of others) assert.deepEqual([period.total, period.activeDays, period.top, period.busiest], [0, 0, null, null], period.label);
  const views = usageCalendar(dayData(tokens));
  assert.deepEqual(views.map((view) => [view.key, view.total, view.activeDays, view.weeks.length]), [['recent', 0, 0, 53]]);
  assert.deepEqual(tokenMix(tokens), { known: 0, parts: [
    { key: 'input', label: 'Input', tokens: 0, share: 0 }, { key: 'output', label: 'Output', tokens: 0, share: 0 },
    { key: 'cache-read', label: 'Cache reads', tokens: 0, share: 0 }, { key: 'cache-write', label: 'Cache writes', tokens: 0, share: 0 },
  ] });

  const { profile, range } = await pages(undated);
  assert.doesNotMatch(profile, /<h2>AI usage calendar|<div class="plot-slots"/, 'no empty charts');
  const first = periodsOf(profile);
  const last30 = periodsOf(await range('30'));
  assert.match(first, /<strong>5k<\/strong><span>5,000 · 5,000 undated<\/span>/);
  assert.match(first, /Most used provider<\/span><strong>Claude Code<\/strong><span>100\.0% of tokens/);
  assert.match(first, /Active days<\/span><strong>0<\/strong><span>No dated usage<\/span>.*Busiest day<\/span><strong>—<\/strong><span>No dated usage<\/span>/);
  assert.match(first, /Undated usage counts only toward lifetime totals. Charts and dated periods exclude it./);
  assert.match(last30, /Tokens<\/span><strong>0<\/strong>.*Active days<\/span><strong>0<\/strong><span>of 30 days<\/span>.*Most used provider<\/span><strong>—<\/strong><span>No usage/);
  assert.match(profile, /Token mix · Lifetime<\/h2><p>No tokens with a known breakdown in this range/);
});

test('the token mix splits the tokens with a known breakdown, and says how many those are', async () => {
  const mixed: Omit<MachineUsage, 'id'> = {
    days: { '2026-11-09': { 'claude/m': [100, 50, 800, 50, 3] }, '2026-11-08': { 'codex/m': [600, 400, 0, 0, 2] } },
    // 3,000 more that Codex reports as one number.
    totals: { codex: { scope: 'machine', total: 3000, asOf: '2026-11-01' } },
  };
  const { known, parts } = tokenMix(tokensFor(mixed, '2026-11-09T05:00:00Z'));
  assert.equal(known, 2000);
  assert.deepEqual(parts.map((part) => [part.key, part.tokens, part.share]), [['input', 700, 0.35], ['output', 450, 0.225], ['cache-read', 800, 0.4], ['cache-write', 50, 0.025]]);

  const { range } = await pages(mixed);
  for (const page of [await range('all'), await range('all', true)]) {
    const mix = panel(page, '<section class="panel mix">');
    assert.match(mix, /Shares of the 2,000 tokens with a breakdown out of 5,000 total\./);
    assert.match(mix, /<div class="mix-bar" role="img" aria-label="Input 35\.0%, Output 22\.5%, Cache reads 40\.0%, Cache writes 2\.5%">/);
    assert.deepEqual([...mix.matchAll(/<span style="flex-grow:([\d.]+);background:var\(--([a-z-]+)\)" title="([^"]+)"><\/span>/g)].map((match) => match.slice(1)),
      [['35.00', 'input', 'Input · 35.0%'], ['22.50', 'output', 'Output · 22.5%'], ['40.00', 'cache-read', 'Cache reads · 40.0%'], ['2.50', 'cache-write', 'Cache writes · 2.5%']]);
    // Each part is named beside its swatch, so the colors are never the only way to tell them apart.
    assert.deepEqual([...mix.matchAll(/<tr><td><i style="background:var\(--([a-z-]+)\)"><\/i>([^<]+)<\/td><td class="num">([^<]+)<\/td><td class="num">([^<]+)<\/td><\/tr>/g)].map((match) => match.slice(1)),
      [['input', 'Input', '35.0%', '700'], ['output', 'Output', '22.5%', '450'], ['cache-read', 'Cache reads', '40.0%', '800'], ['cache-write', 'Cache writes', '2.5%', '50']]);
  }
  for (const name of ['input', 'output', 'cache-read', 'cache-write']) assert.equal(count(STYLE, new RegExp(`--${name}:#[0-9a-f]{6}`, 'g')), 2, `${name} has a color for light and for dark`);
});

test('a part with no tokens keeps its row and draws no segment', async () => {
  const { profile } = await pages({ days: { '2026-11-09': { 'claude/m': [300, 100, 0, 0, 1] } } });
  const mix = panel(profile, '<section class="panel mix">');
  assert.equal(count(mix, /<span style="flex-grow:/g), 2);
  assert.doesNotMatch(mix, /var\(--cache-read\)" title/);
  assert.match(mix, /<\/i>Cache reads<\/td><td class="num">0\.0%<\/td><td class="num">0<\/td>/);
});

test('a profile’s heading says when it joined, and links to its embed code and to sharing it', async () => {
  const named = { ...octo, name: 'Octo <Cat>' };
  const context = app({}, { 'gh-token': named, 'web-token': named });
  const token = await signIn(context);
  await context.call('/v1/usage', api(token, 'PUT', upload(MACHINE_A)));
  await context.call('/v1/me', api(token, 'PATCH', { public: true }));
  // Looked at in a later month than the account was made in.
  context.setTime('2027-02-03T05:00:00Z');
  const visitor = await (await context.call('/u/octo')).text();
  assert.match(visitor, /<h1>@octo<\/h1><p>Octo &lt;Cat&gt; · Joined Nov 2026<\/p>/);
  assert.match(visitor, /href="https:\/\/github\.com\/octo" rel="noopener">.*GitHub<\/a>/);
  assert.match(visitor, /Create your profile[\s\S]*Share on X[\s\S]*Copy link/);
  assert.match(visitor, /href="#embed">Cards<\/a>/);
  assert.match(visitor, /id="embed"[^>]*>[\s\S]*<h2>Add this to your GitHub profile<\/h2>/);
  assert.equal(count(visitor, /id="embed"/g), 1);
  const shared = (page: string) => new URL(page.match(/href="(https:\/\/x\.com\/intent\/post\?[^"]+)"/)![1].replaceAll('&amp;', '&')).searchParams;
  assert.deepEqual([...shared(visitor)], [['text', 'octo’s developer stats on oh-my-stats'], ['url', `${ORIGIN}/u/octo`]]);
  assert.doesNotMatch(visitor, /Edit profile/);

  const cookie = await webLogin(context);
  const owner = await (await context.call('/u/octo', { headers: { cookie } })).text();
  assert.match(owner, /<a class="button" href="\/me#profile-header">Edit profile<\/a><a class="button" href="https:\/\/github\.com\/octo"/);
  assert.equal(shared(owner).get('text'), 'My developer stats on oh-my-stats');
});

test('a profile without a name still says when it joined', async () => {
  const context = app({}, { 'gh-token': { id: 1, login: 'octo' }, 'web-token': { id: 1, login: 'octo' } });
  const token = await signIn(context);
  await context.call('/v1/usage', api(token, 'PUT', upload(MACHINE_A)));
  await context.call('/v1/me', api(token, 'PATCH', { public: true }));
  assert.match(await (await context.call('/u/octo')).text(), /<h1>@octo<\/h1><p>Joined Nov 2026<\/p>/);
});

test('a page draws each mark it shows once, and a made-up provider gets the mark for other tools', async () => {
  const { context, profile, dashboard } = await pages({ days: days({ '2026-11-08': { claude: 30, 'local-ai': 20 }, '2026-11-09': { claude: 50 } }) });
  const drawn = (page: string, id: string) => page.split(`<symbol id="provider-${id}" viewBox="0 0 24 24">`).length - 1;
  for (const [name, page] of Object.entries({ profile, dashboard })) {
    assert.ok(page.split(`${mark('claude')}Claude Code`).length > 2, `${name}: more than one table names the tool`);
    assert.ok(page.includes(`${mark('other')}local-ai`), `${name}: a made-up provider has a mark too`);
    assert.deepEqual([drawn(page, 'claude'), drawn(page, 'other'), drawn(page, 'codex')], [1, 1, 0], `${name}: only the marks it shows, once each`);
    assert.ok(!page.includes('provider-local-ai'), `${name}: an ID from an upload is never part of a reference`);
  }
  assert.ok(dashboard.includes(`<i style="background:var(--s2)"></i>${mark('claude')}Claude Code</td>`), 'the breakdown on the private overview');
  assert.ok(dashboard.includes(`<i style="background:var(--s4)"></i>${mark('other')}local-ai</td>`), 'which marks a made-up provider too');
  assert.doesNotMatch(await (await context.call('/privacy')).text(), /<symbol|class="marks"/, 'a page that names no tool draws none');
});

test('the public page shows nothing private, and a private profile shows none of the panels', async () => {
  const { context, cookie, profile, dashboard } = await pages(KNOWN);
  assert.ok(dashboard.includes(SECRET_NAME), 'the owner sees the machine’s name');
  assert.ok(dashboard.includes(MACHINE_A));
  for (const secret of [SECRET_NAME, MACHINE_A, 'Machine name', 'No matching device']) assert.ok(!profile.includes(secret), secret);
  for (const title of ['AI usage calendar', 'Usage by period', 'Token mix', 'Provider share · Last month and this month', 'Provider activity']) {
    assert.ok(profile.includes(`<h2>${title}`), title);
    assert.ok(dashboard.includes(`<h2>${title}`), title);
  }
  await context.call('/me/visibility', webPost(cookie, 'public=0'));
  const hidden = await context.call('/u/octo');
  assert.equal(hidden.status, 404);
  assert.doesNotMatch(await hidden.text(), /Usage by period|AI usage calendar|Token mix|class="weeks"|By model/);
});

test('trend panels chart logged responses by month, cost at list price, cache reads, tokens per response and weekdays', async () => {
  const { profile, dashboard } = await pages({ days: {
    // A Monday in October, then a Wednesday in November. Only claude-opus-5-5 has a price.
    '2026-10-05': { 'claude/claude-opus-5-5': [100, 50, 800, 50, 2] },
    '2026-11-04': { 'claude/claude-opus-5-5': [100, 0, 300, 0, 1], 'codex/gpt': [600, 0, 0, 0, 3] },
  } });
  // What a screen reader reads in place of a chart: each bar as a sentence.
  const said = (page: string, heading: string) => {
    const start = page.indexOf(`<h2>${heading}</h2>`);
    assert.notEqual(start, -1, heading);
    const list = page.slice(page.indexOf('<ul class="sr">', start));
    return [...list.slice(0, list.indexOf('</ul>')).matchAll(/<li>([^<]*)<\/li>/g)].map((match) => match[1]);
  };
  for (const page of [profile, dashboard]) {
    assert.deepEqual(said(page, 'Models by month · Last 12 months'), [
      'Oct 2026: 1k tokens with a model named. claude-opus-5-5 100.0%.',
      'Nov 2026: 1k tokens with a model named. claude-opus-5-5 40.0%, gpt 60.0%.',
    ]);
    assert.deepEqual(said(page, 'API-equivalent cost · Last 12 months'), ['Oct 2026: $1k at list price. claude-opus-5-5 $1k.', 'Nov 2026: $400 at list price. claude-opus-5-5 $400.']);
    assert.deepEqual(said(page, 'Cache hit rate · Last 12 months'), [
      'Oct 2026: 84.2% of 950 input tokens read from cache.',
      'Nov 2026: 30.0% of 1k input tokens read from cache.',
    ]);
    assert.deepEqual(said(page, 'Tokens by day of the week · Lifetime').filter((line) => !line.includes(' 0 tokens')), [
      'Mon: 1k tokens, 50.0% of dated tokens, on 1 active day.',
      'Wed: 1k tokens, 50.0% of dated tokens, on 1 active day.',
    ]);
    // Over three responses each: 1,400 tokens for claude-opus-5-5, 600 for gpt.
    assert.match(page, /<td><i style="background:var\(--s1\)"><\/i>claude-opus-5-5<\/td><td class="meter" aria-hidden="true"><span style="--share:100.0%;background:var\(--s1\)"><\/span><\/td><td class="num" title="467 tokens per response, over 3 responses">467<\/td>/);
    assert.match(page, /<\/i>gpt<\/td><td class="meter" aria-hidden="true"><span style="--share:42.9%;background:var\(--s2\)"><\/span><\/td><td class="num" title="200 tokens per response, over 3 responses">200<\/td>/);
  }
  // Machines are named for their owner only.
  assert.deepEqual(said(dashboard, 'Machines by month · Last 12 months'), [`Oct 2026: 1k tokens. ${SECRET_NAME} 1k.`, `Nov 2026: 1k tokens. ${SECRET_NAME} 1k.`]);
  assert.doesNotMatch(profile, /Machines by month/);
});

test('machines that share a name keep a color and a key of their own', () => {
  const machine = (id: string): MachineUsage => ({ id, days: { '2026-11-04': { 'claude/m': [100, 0, 0, 0, 1] } } });
  const tokens = computeTokens([machine(MACHINE_A), machine(MACHINE_B)], {}, TZ, new Date('2026-11-08T00:00:00Z'), null);
  assert.ok(tokens);
  const html = renderToStaticMarkup(createElement(MachineMonths, { tokens, names: new Map([[MACHINE_A, 'MacBook'], [MACHINE_B, 'MacBook']]) }));
  const keys = html.slice(html.indexOf('<div class="plot-keys"'));
  assert.equal(count(keys, /<li><i style="background:var\(--s[12]\)"><\/i>MacBook<\/li>/g), 2, 'one entry for each color');
});
