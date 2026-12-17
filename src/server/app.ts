import type { GitHubMetrics, Metrics } from '../shared/metrics.ts';
import { weeklyUsage } from '../shared/insights.ts';
import { sampleReport } from '../shared/demo.ts';
import { manualProfileFromForm, manualProfileFromJson, manualProfileJson, profileOf } from '../shared/profile.ts';
import { BADGE_METRICS, badgeFor, badgeMetricNamed, DEFAULT_BADGE_METRIC, rankBadgeFor, renderBadge, renderRankBadge, type BadgeMetric } from '../shared/render/badge.ts';
import { buildCards, cardContent, type Card } from '../shared/render/cards.ts';
import { previewData, renderPreview } from '../shared/render/preview.ts';
import { renderSmallCard } from '../shared/render/small-card.ts';
import { renderRankingCard } from '../shared/render/ranking-card.ts';
import { recaps, renderWrapped } from '../shared/render/wrapped.ts';
import {
  availableComponents,
  COMPONENT_KEYS,
  DEFAULT_THEME,
  isComponentKey,
  previewScheme,
  renderComponent,
  renderDashboard,
  renderReadme,
  themeNamed,
  type Theme,
} from '../shared/render/svg.ts';
import { zoned } from '../shared/time.ts';
import { computeTokens } from '../shared/tokens.ts';
import {
  AuthError,
  cookie,
  hashToken,
  identityFromAgentToken,
  identityFromCode,
  isSameOrigin,
  randomToken,
  readCookie,
  safeEqual,
  type GitHubAuthConfig,
} from './auth.ts';
import {
  claimGitHubCollection,
  createSession,
  deleteMachine,
  deleteSession,
  deleteUser,
  findSession,
  listMachines,
  loadGitHubStats,
  loadUsage,
  OverQuota,
  recordSyncIssue,
  renameMachine,
  renewSession,
  saveGitHubStats,
  saveProfile,
  saveUsage,
  setPublic,
  upsertMachine,
  upsertUser,
  userById,
  userByLogin,
  type Db,
  type SessionRow,
  type UserRow,
} from './db.ts';
import { groupPost } from './grouproutes.ts';
import { groupsOf } from './groups.ts';
import { errorPage, REPO_URL, type LandingBoard } from './pages.ts';
import { personalRankings, publicRankings, rankBoard, rankingPeriod, recentRankingDays } from './rankings.ts';
import { crawlerFile, publicLogins, robotsTxt, sitemapXml } from './reading.ts';
import { loadPrices } from './prices.ts';
import { LOGO_SVG } from './logo.ts';
import { BadRequest, cleanMachineName, parseGitHubMetrics, parseMachine, parseUsageUpload } from './wire.ts';

export interface Deps {
  db: Db;
  githubClientId: string;
  githubClientSecret: string;
  allowAnyGitHubToken: boolean;
  fetch: typeof fetch;
  waitUntil(work: Promise<unknown>): void;
  now(): Date;
  /** Cloudflare's edge cache. Public pages are served from it for up to five minutes. */
  cache?: EdgeCache;
  /** Rate limiting. Without it, every request is allowed. */
  allow?: (kind: 'public' | 'strict', key: string) => Promise<boolean>;
}

export interface EdgeCache {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
  delete(request: Request): Promise<boolean>;
}

export const SESSION_COOKIE = 'oms_session';
const STATE_COOKIE = 'oms_state';
const WEB_SESSION_SECONDS = 30 * 86_400;
const AGENT_SESSION_DAYS = 180;
/** A machine's sign-in is extended about once a month, rather than written on every upload. */
const AGENT_SESSION_RENEW_DAYS = 150;
const MAX_MACHINES_PER_ACCOUNT = 50;
const MAX_USAGE_BYTES = 2_000_000;
const MAX_GITHUB_BYTES = 256_000;
const CACHE_SECONDS = 300;
export const PUBLIC_CACHE = `public, max-age=${CACHE_SECONDS}`;
const CACHED_AT = 'x-oms-cached-at';
// Keep the bounded set of legacy cache keys. Custom combinations are rendered on demand.
const CACHED_THEMES: Theme[] = ['github', 'tokyo-night'];
const CARD_KEYS = ['contributions', 'rhythm', 'languages', 'churn', 'tokens', 'coauthors', 'pulse'];
/** Each release ships its own install scripts, so a script always matches the files it downloads. */
export const LATEST_RELEASE = `${REPO_URL}/releases/latest/download`;
const INSTALL_SCRIPTS = new Set(['/install.sh', '/install.ps1']);

export const HTML_CSP =
  "default-src 'none'; img-src 'self' data: https://avatars.githubusercontent.com; form-action 'self' https://github.com; base-uri 'none'; frame-ancestors 'none'";

function html(body: string, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(body, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': `${HTML_CSP}; style-src 'unsafe-inline'`,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'same-origin',
      'cache-control': 'no-store',
      ...headers,
    },
  });
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
  });
}

const redirect = (location: string, headers: Record<string, string> = {}) =>
  new Response(null, { status: 303, headers: { location, 'cache-control': 'no-store', ...headers } });

/** Reads a body up to a limit, so an oversized upload can't exhaust the Worker's memory. */
async function readLimited(request: Request, limit: number): Promise<string> {
  const declared = Number(request.headers.get('content-length') ?? 0);
  if (declared > limit) throw new BadRequest('body is too large');
  if (!request.body) return '';
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new BadRequest('body is too large');
    }
    text += decoder.decode(value, { stream: true });
  }
}

async function readJson(request: Request, limit: number): Promise<unknown> {
  try {
    return JSON.parse(await readLimited(request, limit));
  } catch (error) {
    if (error instanceof BadRequest) throw error;
    throw new BadRequest('body must be JSON');
  }
}

const authConfig = (deps: Deps): GitHubAuthConfig => ({
  clientId: deps.githubClientId,
  clientSecret: deps.githubClientSecret,
  allowAnyToken: deps.allowAnyGitHubToken,
  fetch: deps.fetch,
});

/** The signed-in person a web session cookie's value belongs to. */
export async function viewerFromToken(token: string | null | undefined, deps: Pick<Deps, 'db' | 'now'>): Promise<UserRow | null> {
  if (!token) return null;
  const session = await findSession(deps.db, await hashToken(token), deps.now().toISOString());
  return session?.kind === 'web' ? userById(deps.db, session.user_id) : null;
}

const viewerFromCookie = (request: Request, deps: Deps) => viewerFromToken(readCookie(request, SESSION_COOKIE), deps);

async function agentSession(request: Request, deps: Deps): Promise<SessionRow | null> {
  const header = request.headers.get('authorization') ?? '';
  if (!header.startsWith('Bearer ')) return null;
  const session = await findSession(deps.db, await hashToken(header.slice(7)), deps.now().toISOString());
  return session?.kind === 'agent' ? session : null;
}

export async function buildMetrics(user: UserRow, deps: Deps): Promise<{ metrics: Metrics; github: GitHubMetrics | null }> {
  const now = deps.now();
  const [machines, stats, prices] = await Promise.all([
    loadUsage(deps.db, user.id),
    loadGitHubStats(deps.db, user.id),
    loadPrices(deps.db, deps.fetch, deps.waitUntil, now),
  ]);
  const github = stats?.metrics ?? null;
  const tokens = computeTokens(machines, prices, user.timezone, now, github?.commitsLast30 ?? null);
  const profile = profileOf(user, manualProfileFromJson(user.profile), github?.profile);
  return { metrics: { generatedDate: zoned(now, user.timezone).date, timezone: user.timezone, profile, github, tokens }, github };
}

const AVATAR_HOST = 'avatars.githubusercontent.com';
/** Twice the size it's drawn at, for sharp screens. */
const AVATAR_PIXELS = 144;
/** The rank badge draws it 14 pixels wide, and a README can be zoomed. */
const BADGE_AVATAR_PIXELS = 56;
const AVATAR_MAX_BYTES = 200_000;

function base64(bytes: Uint8Array): string {
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
}

/**
 * The avatar as a data: URL, because an SVG inside an <img> can't load other images. Only
 * GitHub's avatar server is asked, and its answer is kept at this location for a day.
 * Without it, the header shows an initial instead.
 */
async function avatarData(avatarUrl: string | null, origin: string, deps: Deps, pixels = AVATAR_PIXELS): Promise<string | null> {
  if (!avatarUrl) return null;
  try {
    const url = new URL(avatarUrl);
    if (url.protocol !== 'https:' || url.hostname !== AVATAR_HOST) return null;
    url.searchParams.set('s', String(pixels));
    const key = new Request(`${origin}/avatars${url.pathname}${url.search}`);
    let image = await deps.cache?.match(key);
    if (!image) {
      const fetched = await deps.fetch(url.toString());
      const type = fetched.headers.get('content-type') ?? '';
      const bytes = fetched.ok && /^image\/(png|jpeg|gif|webp)$/.test(type) ? await fetched.arrayBuffer() : null;
      if (!bytes || bytes.byteLength > AVATAR_MAX_BYTES) return null;
      image = new Response(bytes, { headers: { 'content-type': type, 'cache-control': 'public, max-age=86400' } });
      if (deps.cache) deps.waitUntil(deps.cache.put(key, image.clone()));
    }
    return `data:${image.headers.get('content-type')};base64,${base64(new Uint8Array(await image.arrayBuffer()))}`;
  } catch {
    return null;
  }
}

export async function withAvatar(metrics: Metrics, user: UserRow, origin: string, deps: Deps): Promise<Metrics> {
  return { ...metrics, profile: { ...metrics.profile, avatar: await avatarData(user.avatar_url, origin, deps) } };
}

export const hasData = (metrics: Metrics) => Boolean(metrics.github || metrics.tokens);

const daysFrom = (now: Date, days: number) => new Date(now.getTime() + days * 86_400_000).toISOString();

export const clientIp = (request: Request) => request.headers.get('cf-connecting-ip') ?? 'unknown';

export const tooMany = () => new Response('Too many requests', { status: 429, headers: { 'retry-after': '60', 'cache-control': 'no-store' } });

/** An address with the choices made for it, in the order given. A default is not written, so older links share its copy. */
const choosing = (url: string, ...choices: (string | false)[]) => {
  const query = choices.filter(Boolean).join('&');
  return query ? `${url}?${query}` : url;
};

const themeChoice = (theme: Theme) => theme !== DEFAULT_THEME && `theme=${theme}`;

/** An image's address with its theme. The default theme has none, so older links share its copy. */
const themed = (url: string, theme: Theme) => choosing(url, themeChoice(theme));

const badgeAddress = (url: string, metric: BadgeMetric) => choosing(url, metric !== DEFAULT_BADGE_METRIC && `metric=${metric}`);

const cardAddress = (url: string, theme: Theme, graph: boolean) => choosing(url, graph && 'graph=1', themeChoice(theme));

/** Without a year, it is the review a profile shows by default. */
const reviewAddress = (url: string, theme: Theme, year: number | null) => choosing(url, themeChoice(theme), year !== null && `year=${year}`);

const graphAsked = (query: URLSearchParams) => query.get('graph') === '1';

/** A year from an address, when it is written as one. Whether it has a review is known only once the profile is read. */
const yearAsked = (query: URLSearchParams) => {
  const value = query.get('year') ?? '';
  return /^[12]\d{3}$/.test(value) ? Number(value) : null;
};

/**
 * Query strings and letter case can't be used to get around the cache. An image keeps only
 * the choices it offers, each written one way and in one order, so there is one copy per
 * choice: a theme, a badge's metric, a card's graph, a review's year.
 */
const publicKey = (request: Request) => {
  const url = new URL(request.url);
  const path = url.pathname.toLowerCase();
  const key = `${url.origin}${path}`;
  if (!path.endsWith('.svg')) return new Request(key);
  const query = url.searchParams;
  const theme = themeNamed(query.get('theme'));
  const [, image] = /^\/u\/[^/]+\/(badge|rank-badge|card|components\/year)\.svg$/.exec(path) ?? [];
  // A metric that doesn't exist is refused before the cache is asked, so it never gets here.
  if (image === 'badge') return new Request(badgeAddress(key, badgeMetricNamed(query.get('metric')) ?? DEFAULT_BADGE_METRIC));
  // The rank badge offers no choice, not even a theme: its colors are fixed.
  if (image === 'rank-badge') return new Request(key);
  if (image === 'card') return new Request(cardAddress(key, theme, graphAsked(query)));
  if (image === 'components/year') return new Request(reviewAddress(key, theme, yearAsked(query)));
  return new Request(themed(key, theme));
};

/** Expiration is measured from the original render, even if an edge retains a
 * copy longer or a browser requests it near the end of the five-minute window. */
function keepPublic(key: Request, response: Response, deps: Deps) {
  if (!deps.cache) return;
  const copy = new Response(response.body, response);
  copy.headers.set(CACHED_AT, String(deps.now().getTime()));
  deps.waitUntil(deps.cache.put(key, copy));
}

export function keepPublicData(key: Request, data: unknown, deps: Deps) {
  keepPublic(key, Response.json(data, { headers: { 'cache-control': PUBLIC_CACHE } }), deps);
}

export async function publicCopy(key: Request, deps: Deps): Promise<Response | null> {
  const hit = await deps.cache?.match(key);
  if (!hit) return null;
  const stamped = hit.headers.get(CACHED_AT);
  if (!stamped) return null;
  const age = Math.ceil((deps.now().getTime() - Number(stamped)) / 1000);
  if (!Number.isFinite(age) || age < 0 || age >= CACHE_SECONDS) return null;
  const response = new Response(hit.body, hit);
  response.headers.delete(CACHED_AT);
  response.headers.set('cache-control', `public, max-age=${CACHE_SECONDS - age}`);
  return response;
}

/**
 * Drawing a dashboard is the most expensive thing this service does, so public pages come
 * from the edge cache. Only pages with data are cached, so publishing and a first upload
 * show at once.
 * The limit applies to cache misses, by address and page: GitHub's image proxy fetches
 * everyone's dashboards from a few addresses, and must not be blocked for that.
 */
async function cachedPublic(request: Request, deps: Deps, render: () => Promise<Response>): Promise<Response> {
  const key = publicKey(request);
  const cacheable = CACHED_THEMES.includes(themeNamed(new URL(key.url).searchParams.get('theme')));
  const hit = cacheable && await publicCopy(key, deps);
  if (hit) return hit;
  if (deps.allow && !(await deps.allow('public', `${clientIp(request)}:${new URL(request.url).pathname.toLowerCase()}`))) return tooMany();
  const response = await render();
  if (!cacheable) response.headers.set('cache-control', 'no-store');
  else if (deps.cache && response.headers.get('cache-control') === PUBLIC_CACHE) keepPublic(key, response.clone(), deps);
  return response;
}

const LANDING_LEADERS = 5;
/**
 * Where a location keeps what the landing page shows of the rankings. No page is served from here.
 * The name changes when the kept shape does, so a newer page never reads an older board.
 */
const landingBoardKey = (origin: string) => new Request(`${origin}/cache/landing-board-3`);

/** Choose a public report with both sources, independent of rank. Cache only the figures shown. */
async function reportPreview(deps: Deps): Promise<LandingBoard['preview']> {
  const now = deps.now();
  const user = await deps.db.prepare(`SELECT u.id, u.login, u.timezone FROM users u
    JOIN github_stats g ON g.user_id = u.id
    WHERE u.is_public = 1 AND (EXISTS (SELECT 1 FROM usage_daily WHERE user_id = u.id)
      OR EXISTS (SELECT 1 FROM tool_totals WHERE user_id = u.id))
    ORDER BY g.collected_at DESC, u.id LIMIT 1`).first<Pick<UserRow, 'id' | 'login' | 'timezone'>>();
  const [usage, snapshot] = user ? await Promise.all([loadUsage(deps.db, user.id), loadGitHubStats(deps.db, user.id)]) : [[], null];
  const tokens = user && computeTokens(usage, {}, user.timezone, now, null);
  const report = tokens && snapshot && user ? { tokens, github: snapshot.metrics, timezone: user.timezone, login: user.login } : { ...sampleReport(now), login: null };
  const { activity, thisYear } = report.github!;
  return {
    login: report.login, timezone: report.timezone, days: weeklyUsage(report.tokens!).days,
    contributions: activity?.weekly ?? thisYear.calendar,
    period: activity ? `7 days to ${activity.through} · ${activity.timezone}` : String(thisYear.year),
    commits: thisYear.commits, pulls: thisYear.pulls, year: thisYear.year,
  };
}

/**
 * Where a location keeps what a public profile page shows to signed-out visitors, so the
 * dashboard isn't drawn again for each of them. No page is served from here.
 */
export const profilePageKey = (origin: string, login: string) => new Request(`${origin}/cache/profile-page-4/${login.toLowerCase()}`);

/**
 * The top of the public rankings, for the landing page. Ranking every profile is too much
 * work for the most visited page, so each location keeps the answer as long as a public page.
 */
export async function landingBoard(origin: string, deps: Deps): Promise<LandingBoard> {
  const key = landingBoardKey(origin);
  const kept = await publicCopy(key, deps);
  if (kept) return kept.json();
  const ranked = await rankBoard(deps.db, rankingPeriod('all', deps.now()), { kind: 'public' });
  const board: LandingBoard = {
    preview: await reportPreview(deps),
    leaders: ranked.users.slice(0, LANDING_LEADERS).map(({ rank, label, tokens }) => ({ rank, label, tokens })),
    participants: ranked.position.participants,
    tokens: ranked.tokens,
  };
  // An empty board isn't kept, so the first published profile shows at once.
  if (deps.cache && board.leaders.length) keepPublicData(key, board, deps);
  return board;
}

/**
 * Removes a profile from this location's cache. Other locations let it expire, so a page
 * made private can stay visible there for up to five minutes.
 * A request may make only so many calls to the cache and the database together, 50 on
 * Cloudflare's free plan, and this list is most of them. So only what is kept under an
 * address known without reading the profile is cached at all: text cards and a review of
 * a named year are drawn on request instead. If a copy still can't be removed, it is left
 * to expire like those elsewhere, rather than failing the request that already made the
 * profile private.
 */
async function purgeProfile(request: Request, deps: Deps, login: string): Promise<void> {
  const { cache } = deps;
  if (!cache) return;
  const origin = new URL(request.url).origin;
  const base = `${origin}/u/${login.toLowerCase()}`;
  const images = [`${base}/dashboard.svg`, `${base}/ranking.svg`, ...COMPONENT_KEYS.map((key) => `${base}/components/${key}.svg`)];
  const urls = [
    profilePageKey(origin, login).url,
    landingBoardKey(origin).url,
    `${origin}/sitemap.xml`,
    `${base}/${PREVIEW_IMAGE}`,
    `${base}/rank-badge.svg`,
    ...BADGE_METRICS.map((metric) => badgeAddress(`${base}/badge.svg`, metric)),
    ...CACHED_THEMES.flatMap((theme) => [false, true].map((graph) => cardAddress(`${base}/card.svg`, theme, graph))),
    ...images.flatMap((image) => CACHED_THEMES.map((theme) => themed(image, theme))),
  ];
  const removals = await Promise.allSettled(urls.map(async (url) => cache.delete(new Request(url))));
  const failed = removals.filter((removal) => removal.status === 'rejected').length;
  if (failed) console.error(JSON.stringify({ message: 'profile cache purge incomplete', failed, of: urls.length }));
}

// Public pages. A private or missing profile answers the same way, so neither is revealed.

export async function publicProfile(login: string, deps: Deps): Promise<UserRow | null> {
  const user = await userByLogin(deps.db, login);
  return user?.is_public === 1 ? user : null;
}

const favicon = () =>
  new Response(LOGO_SVG, {
    headers: {
      'content-type': 'image/svg+xml; charset=utf-8',
      'cache-control': 'public, max-age=86400',
      'content-security-policy': "default-src 'none'",
      'x-content-type-options': 'nosniff',
    },
  });

const svgNotFound = () => new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } });

/** Only an image with data is cached, so the first upload shows at once. */
const svg = (body: string, cacheable: boolean) =>
  new Response(body, {
    headers: {
      'content-type': 'image/svg+xml; charset=utf-8',
      'cache-control': cacheable ? PUBLIC_CACHE : 'no-store',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:",
      'x-content-type-options': 'nosniff',
    },
  });

/** The place on the lifetime public board, which the profile page shows too. */
export const lifetimePosition = async (user: UserRow, deps: Deps) => (await publicRankings(deps.db, rankingPeriod('all', deps.now()), user.id)).position;

/** The metrics with the profile's place on the lifetime public board, for the images that draw it. */
async function rankedMetrics(user: UserRow, deps: Deps): Promise<Metrics> {
  const [{ metrics }, rank] = await Promise.all([buildMetrics(user, deps), lifetimePosition(user, deps)]);
  return { ...metrics, rank };
}

/** The parts of the dashboard that draw the rank. Ranking every profile is costly, so no other part asks for it. */
const RANKED_PARTS = new Set(['profile', 'tokens']);

async function serveDashboardSvg(login: string, theme: Theme, origin: string, deps: Deps): Promise<Response> {
  const user = await publicProfile(login, deps);
  if (!user) return svgNotFound();
  const metrics = await rankedMetrics(user, deps);
  return svg(renderDashboard(await withAvatar(metrics, user, origin, deps), theme), hasData(metrics));
}

/** `year` is the year an address asks the year in review for. Other parts have none. */
async function serveComponentSvg(login: string, key: string, theme: Theme, origin: string, deps: Deps, year: number | null = null): Promise<Response> {
  if (!isComponentKey(key)) return svgNotFound();
  const user = await publicProfile(login, deps);
  if (!user) return svgNotFound();
  const metrics = RANKED_PARTS.has(key) ? await rankedMetrics(user, deps) : (await buildMetrics(user, deps)).metrics;
  const drawn = key === 'profile' ? await withAvatar(metrics, user, origin, deps) : metrics;
  // A review of a named year is drawn each time: one copy per year a person could name
  // would be more than making a profile private could remove.
  return svg(renderComponent(drawn, key, theme, year), year === null && availableComponents(metrics).some((item) => item.key === key));
}


async function serveBadge(login: string, metric: BadgeMetric, deps: Deps): Promise<Response> {
  const user = await publicProfile(login, deps);
  if (!user) return svgNotFound();
  // Ranking every profile is the costly part, so only the rank badge asks for it, and it asks for nothing else.
  const badge = metric === 'rank'
    ? badgeFor(metric, { tokens: null, github: null, position: await lifetimePosition(user, deps) })
    : badgeFor(metric, { ...(await buildMetrics(user, deps)).metrics, position: null });
  // A badge without its figure isn't cached, so the first upload shows at once.
  return svg(renderBadge(badge), badge.known);
}

/** Who a profile is, where it stands and its lifetime tokens, as one badge. */
async function serveRankBadge(login: string, origin: string, deps: Deps): Promise<Response> {
  const user = await publicProfile(login, deps);
  if (!user) return svgNotFound();
  const [{ metrics }, position, avatar] = await Promise.all([
    buildMetrics(user, deps),
    lifetimePosition(user, deps),
    avatarData(user.avatar_url, origin, deps, BADGE_AVATAR_PIXELS),
  ]);
  const badge = rankBadgeFor({ login: user.login, avatar }, metrics.tokens, position);
  // Like any badge, it isn't kept until it has its figure, so the first upload shows at once.
  return svg(renderRankBadge(badge), badge.known);
}

async function serveSmallCard(login: string, theme: Theme, graph: boolean, deps: Deps): Promise<Response> {
  const user = await publicProfile(login, deps);
  if (!user) return svgNotFound();
  const [{ metrics }, position] = await Promise.all([buildMetrics(user, deps), lifetimePosition(user, deps)]);
  return svg(renderSmallCard(metrics, position, theme, graph), hasData(metrics));
}

async function serveRankingCard(login: string, theme: Theme, deps: Deps): Promise<Response> {
  const user = await publicProfile(login, deps);
  if (!user) return svgNotFound();
  const now = deps.now();
  const [board, days] = await Promise.all([
    rankBoard(deps.db, rankingPeriod('all', now), { kind: 'public' }, { viewerId: user.id }),
    recentRankingDays(deps.db, user.id, now),
  ]);
  return svg(renderRankingCard(user.login, board.position, board.viewerTokens, days, theme), board.position.rank !== null);
}

async function serveCard(login: string, key: string, deps: Deps): Promise<Response> {
  const notFound = () => new Response('Not found', { status: 404 });
  if (!CARD_KEYS.includes(key)) return notFound();
  const user = await publicProfile(login, deps);
  if (!user) return notFound();
  const { metrics } = await buildMetrics(user, deps);
  const card = buildCards(metrics).find((item: Card) => item.key === key);
  if (!card) return notFound();
  // Text cards are read by people now and then, not embedded anywhere, so they aren't kept.
  return new Response(cardContent(card, metrics.generatedDate), {
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
  });
}

/** The picture sites show where a link to the profile is shared. They want a PNG, so it is drawn here. */
export const PREVIEW_IMAGE = 'og.png';

async function servePreview(login: string, deps: Deps): Promise<Response> {
  const user = await publicProfile(login, deps);
  if (!user) return svgNotFound();
  const [{ metrics }, { position }] = await Promise.all([buildMetrics(user, deps), publicRankings(deps.db, rankingPeriod('all', deps.now()), user.id)]);
  return new Response(await renderPreview(previewData(metrics, position)), {
    headers: { 'content-type': 'image/png', 'cache-control': hasData(metrics) ? PUBLIC_CACHE : 'no-store', 'x-content-type-options': 'nosniff' },
  });
}



// Website sign-in.

/**
 * Where a sign-in returns to, when it began on a group's page: an invite link opened while
 * signed out. Only an address on this site and under /groups/ is taken, so a sign-in link
 * can't be made to send someone elsewhere.
 */
export function returnPath(value: string | null, origin: string, encoded = false): string | null {
  try {
    if (value && encoded) value = decodeURIComponent(value);
    if (!value || !value.startsWith('/') || value.length > 300) return null;
    const target = new URL(value, origin);
    return target.origin === origin && target.pathname.startsWith('/groups/') ? `${target.pathname}${target.search}` : null;
  } catch {
    return null;
  }
}

async function startLogin(request: Request, deps: Deps): Promise<Response> {
  if (deps.allow && !(await deps.allow('strict', clientIp(request)))) return tooMany();
  if (!deps.githubClientId) return html(errorPage(503, 'GitHub sign-in is not configured on this server.', null), 503);
  const url = new URL(request.url);
  const state = randomToken('');
  // The state cookie also carries where to return to, so no third cookie is needed.
  const next = returnPath(url.searchParams.get('next'), url.origin);
  const authorize = new URL('https://github.com/login/oauth/authorize');
  authorize.searchParams.set('client_id', deps.githubClientId);
  authorize.searchParams.set('redirect_uri', `${url.origin}/auth/callback`);
  authorize.searchParams.set('scope', 'read:user');
  authorize.searchParams.set('state', state);
  return redirect(authorize.toString(), { 'set-cookie': cookie(request, STATE_COOKIE, next ? `${state}.${encodeURIComponent(next)}` : state, 600) });
}

async function finishLogin(request: Request, deps: Deps): Promise<Response> {
  const url = new URL(request.url);
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  const [expected, next] = (readCookie(request, STATE_COOKIE) ?? '').split('.');
  if (!code || !state || !expected || !(await safeEqual(state, expected))) {
    return html(errorPage(400, 'That sign-in link expired. Please try again.', null), 400);
  }
  const identity = await identityFromCode(authConfig(deps), code, `${url.origin}/auth/callback`);
  const now = deps.now();
  const user = await upsertUser(deps.db, identity, now.toISOString());
  const token = randomToken('omsw_');
  const expires = new Date(now.getTime() + WEB_SESSION_SECONDS * 1000).toISOString();
  await createSession(deps.db, await hashToken(token), user.id, 'web', null, expires, now.toISOString());
  // The cookie is the browser's to send, so what it says is checked again before it is followed.
  const location = returnPath(next ?? null, url.origin, true) ?? '/me';
  const headers = new Headers({ location, 'cache-control': 'no-store' });
  headers.append('set-cookie', cookie(request, SESSION_COOKIE, token, WEB_SESSION_SECONDS));
  headers.append('set-cookie', cookie(request, STATE_COOKIE, '', 0));
  return new Response(null, { status: 303, headers });
}

// The signed-in dashboard.

/** The private dashboard as one image, for its owner only. The page itself is drawn under app/. */
async function serveReport(request: Request, deps: Deps): Promise<Response> {
  const viewer = await viewerFromCookie(request, deps);
  if (!viewer) return redirect('/login');
  // The image is drawn for every request and kept nowhere, so its owner is limited too.
  if (deps.allow && !(await deps.allow('public', `report:${viewer.id}`))) return tooMany();
  // A private profile is on no board, so nothing is ranked for its report.
  const metrics = viewer.is_public ? await rankedMetrics(viewer, deps) : (await buildMetrics(viewer, deps)).metrics;
  return svg(renderDashboard(await withAvatar(metrics, viewer, new URL(request.url).origin, deps)), false);
}

/** A private preview has no login in its address. Never fall through to a public image,
 * even for a signed-in viewer, and never put arbitrary selections in the edge cache. */
async function serveSelection(request: Request, deps: Deps, area: string, login: string | undefined, wrapped: boolean) {
  const { origin, searchParams: query } = new URL(request.url);
  const selection = (query.get(wrapped ? 'include' : 'parts') ?? '').split(',');
  if (selection.length > 20 || selection.some(key => !/^[a-z-]{1,24}$/.test(key)) || new Set(selection).size !== selection.length) return svgNotFound();
  const theme = themeNamed(query.get('theme'));
  const keys = selection.filter(isComponentKey);
  if (!wrapped && keys.length !== selection.length) return svgNotFound();
  if (deps.allow && !await deps.allow('public', `selection:${clientIp(request)}`)) return tooMany();
  let metrics: Metrics;
  if (area === 'demo') {
    metrics = sampleReport(deps.now());
  } else {
    const user = login ? await publicProfile(login, deps) : await viewerFromCookie(request, deps);
    if (!user) return svgNotFound();
    metrics = !wrapped && user.is_public && keys.some(key => RANKED_PARTS.has(key))
      ? await rankedMetrics(user, deps) : (await buildMetrics(user, deps)).metrics;
    if (!wrapped && keys.includes('profile')) metrics = await withAvatar(metrics, user, origin, deps);
  }
  let body: string;
  if (wrapped) {
    const report = recaps(metrics).find(row => row.year === yearAsked(query));
    if (!report || selection.some(key => !report.fields.some(field => field.key === key))) return svgNotFound();
    body = renderWrapped(metrics.profile.login, report, selection, theme);
  } else {
    body = renderReadme(metrics, keys, theme);
  }
  const response = svg(previewScheme(body, theme, query.get('mode')), false);
  if (area === 'me') response.headers.set('cross-origin-resource-policy', 'same-origin');
  return response;
}

async function handleWebPost(request: Request, path: string, deps: Deps): Promise<Response> {
  if (!isSameOrigin(request)) return html(errorPage(403, 'That request came from another site.', null), 403);
  const viewer = await viewerFromCookie(request, deps);
  if (!viewer) return redirect('/login');
  const now = deps.now().toISOString();
  // Room for the profile form, whose fields can be written in any script.
  const form = new URLSearchParams(await readLimited(request, 8192));

  if (path === '/logout') {
    const token = readCookie(request, SESSION_COOKIE);
    if (token) await deleteSession(deps.db, await hashToken(token));
    return redirect('/', { 'set-cookie': cookie(request, SESSION_COOKIE, '', 0) });
  }
  if (path === '/me/visibility') {
    const isPublic = form.get('public') === '1';
    await setPublic(deps.db, viewer.id, isPublic, now);
    if (!isPublic) await purgeProfile(request, deps, viewer.login);
    return redirect('/me#settings');
  }
  if (path === '/me/profile') {
    await saveProfile(deps.db, viewer.id, manualProfileJson(manualProfileFromForm(form)), now);
    await purgeProfile(request, deps, viewer.login);
    return redirect('/me#profile-header');
  }
  if (path === '/me/delete') {
    // This can't be undone, so it takes more than a stray click.
    if (form.get('confirm')?.trim().toLowerCase() !== viewer.login.toLowerCase()) {
      return html(errorPage(400, 'Nothing was deleted. Type your GitHub username to confirm.', viewer), 400);
    }
    await deleteUser(deps.db, viewer.id);
    await purgeProfile(request, deps, viewer.login);
    return redirect('/', { 'set-cookie': cookie(request, SESSION_COOKIE, '', 0) });
  }
  const machineAction = /^\/me\/machines\/([a-f0-9]{16,64})\/(rename|delete)$/.exec(path);
  if (machineAction) {
    const [, machineId, action] = machineAction;
    if (action === 'delete') await deleteMachine(deps.db, viewer.id, machineId);
    else await renameMachine(deps.db, viewer.id, machineId, cleanMachineName(form.get('name')));
    return redirect('/me#machines');
  }
  if (path === '/groups' || path.startsWith('/groups/')) {
    // Starting and joining are what an account could repeat, to fill the tables or to guess an invite code.
    const guarded = path === '/groups' || path.endsWith('/join');
    if (guarded && deps.allow && !(await deps.allow('strict', `groups:${viewer.id}`))) return tooMany();
    const answer = await groupPost(deps.db, viewer, path, form, now);
    return 'location' in answer ? redirect(answer.location) : html(answer.page, answer.status);
  }
  return html(errorPage(404, 'Page not found.', viewer), 404);
}

// The API agents use.

async function handleApi(request: Request, path: string, deps: Deps): Promise<Response> {
  const now = deps.now();
  if (path === '/v1/config' && request.method === 'GET') {
    return json({ githubClientId: deps.githubClientId || null, allowAnyGitHubToken: deps.allowAnyGitHubToken });
  }
  if (path === '/v1/auth/token' && request.method === 'POST') {
    if (deps.allow && !(await deps.allow('strict', clientIp(request)))) return json({ error: 'Too many sign-in attempts. Try again in a minute.' }, 429);
    const body = (await readJson(request, 8192)) as { githubToken?: unknown; machine?: unknown };
    if (typeof body?.githubToken !== 'string' || !body.githubToken) throw new BadRequest('githubToken is required');
    const machine = parseMachine(body.machine);
    const identity = await identityFromAgentToken(authConfig(deps), body.githubToken);
    const user = await upsertUser(deps.db, identity, now.toISOString());
    const machines = await listMachines(deps.db, user.id);
    if (machines.length >= MAX_MACHINES_PER_ACCOUNT && !machines.some((row) => row.id === machine.id)) {
      return json({ error: 'This account has too many machines. Remove one on your dashboard.' }, 403);
    }
    await upsertMachine(deps.db, user.id, machine, now.toISOString());
    const token = randomToken('omsa_');
    await createSession(deps.db, await hashToken(token), user.id, 'agent', machine.id, daysFrom(now, AGENT_SESSION_DAYS), now.toISOString());
    return json({ token, user: { login: user.login, public: user.is_public === 1 } });
  }

  const session = await agentSession(request, deps);
  if (!session) return json({ error: 'Sign in again with `oms login`.' }, 401);
  // Writing costs far more than reading, and an agent only has a few uploads to make.
  const kind = request.method === 'GET' ? 'public' : 'strict';
  if (deps.allow && !(await deps.allow(kind, `agent:${session.user_id}`))) return json({ error: 'Too many requests. Try again in a minute.' }, 429);
  if (path === '/v1/rankings' && request.method === 'GET') {
    // Older v1 clients requesting no period expect a seven-day range with start and end dates.
    const period = rankingPeriod(new URL(request.url).searchParams.get('days') ?? '7', now);
    const [{ users, position }, personal] = await Promise.all([publicRankings(deps.db, period, session.user_id), personalRankings(deps.db, session.user_id, period)]);
    // A client prints each provider by its name. The ID beside it is for this server's own pages.
    return json({ period, users, position, machines: personal.machines, providers: personal.providers.map(({ tool: _, ...row }) => row) });
  }

  if (path === '/v1/usage' && request.method === 'PUT') {
    let upload;
    try {
      upload = parseUsageUpload(await readJson(request, MAX_USAGE_BYTES), now);
      if (upload.machine.id !== session.machine_id) return json({ error: 'This token belongs to another machine.' }, 403);
      await upsertMachine(deps.db, session.user_id, upload.machine, now.toISOString());
      await saveUsage(deps.db, session.user_id, upload, now.toISOString());
    } catch (error) {
      const issue = error instanceof OverQuota ? 'quota' : error instanceof BadRequest ? 'invalid' : 'server';
      await recordSyncIssue(deps.db, session, issue).catch(() => {});
      throw error;
    }
    if (!session.expires_at || session.expires_at < daysFrom(now, AGENT_SESSION_RENEW_DAYS)) {
      await renewSession(deps.db, session.token_hash, daysFrom(now, AGENT_SESSION_DAYS));
    }
    // A machine that can't read GitHub would hold the lease and fail, keeping others waiting.
    return json({ ok: true, collectGitHub: upload.canCollectGitHub && (await claimGitHubCollection(deps.db, session.user_id, now)) });
  }
  if (path === '/v1/github' && request.method === 'PUT') {
    const metrics = parseGitHubMetrics(await readJson(request, MAX_GITHUB_BYTES));
    const user = await userById(deps.db, session.user_id);
    if (metrics.login.toLowerCase() !== user?.login.toLowerCase()) return json({ error: 'These stats belong to another GitHub account.' }, 403);
    await saveGitHubStats(deps.db, session.user_id, metrics, now.toISOString());
    return json({ ok: true });
  }
  if (path === '/v1/me' && request.method === 'GET') {
    const user = await userById(deps.db, session.user_id);
    if (!user) return json({ error: 'Account not found.' }, 401);
    const [machines, { metrics }, memberships] = await Promise.all([listMachines(deps.db, user.id), buildMetrics(user, deps), groupsOf(deps.db, user.id)]);
    const totals = new Map((metrics.tokens?.machines ?? []).map((row) => [row.id, row]));
    return json({
      login: user.login,
      public: user.is_public === 1,
      profileUrl: `${new URL(request.url).origin}/u/${encodeURIComponent(user.login)}`,
      groups: memberships.map(({ name }) => name),
      machine: session.machine_id,
      tokens: metrics.tokens ? {
        total: metrics.tokens.total, weekly: weeklyUsage(metrics.tokens), unassigned: metrics.tokens.unassigned,
        tools: metrics.tokens.tools.map(({ tool, total, scope, machines: count, activity }) => ({ tool, total, scope, machines: count, activity })),
      } : null,
      github: metrics.github ? { commits: metrics.github.counts.commits, pulls: metrics.github.counts.pulls } : null,
      machines: machines.map((machine) => {
        const usage = totals.get(machine.id);
        return {
          id: machine.id, name: machine.name, platform: machine.platform, lastSeenAt: machine.last_seen_at,
          lastSyncedAt: machine.last_synced_at, syncIssue: machine.sync_issue,
          tokens: usage?.total ?? 0, last7: usage?.last7 ?? 0, last30: usage?.last30 ?? 0,
        };
      }),
    });
  }
  if (path === '/v1/me' && request.method === 'PATCH') {
    const body = (await readJson(request, 1024)) as { public?: unknown };
    if (typeof body?.public !== 'boolean') throw new BadRequest('public must be true or false');
    await setPublic(deps.db, session.user_id, body.public, now.toISOString());
    if (!body.public) {
      const user = await userById(deps.db, session.user_id);
      if (user) await purgeProfile(request, deps, user.login);
    }
    return json({ ok: true, public: body.public });
  }
  if (path === '/v1/auth/logout' && request.method === 'POST') {
    const header = request.headers.get('authorization') as string;
    await deleteSession(deps.db, await hashToken(header.slice(7)));
    return json({ ok: true });
  }
  return json({ error: 'Not found.' }, 404);
}

async function route(request: Request, deps: Deps): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;

  if (path.startsWith('/v1/')) {
    try {
      return await handleApi(request, path, deps);
    } catch (error) {
      if (error instanceof BadRequest) return json({ error: error.message }, 400);
      if (error instanceof AuthError) return json({ error: error.message }, 401);
      if (error instanceof OverQuota) return json({ error: error.message }, 429);
      throw error;
    }
  }
  if (request.method === 'POST') return handleWebPost(request, path, deps);
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method not allowed', { status: 405 });

  if (path === '/healthz') return json({ ok: true });
  if (path === '/favicon.svg') return favicon();
  // Browsers that look here before reading the page's icon link get the same icon.
  if (path === '/favicon.ico') return new Response(null, { status: 301, headers: { location: '/favicon.svg', 'cache-control': 'public, max-age=86400' } });
  // `curl -fsSL https://ohmystats.dev/install.sh | sh` and `irm .../install.ps1 | iex` both follow this.
  if (INSTALL_SCRIPTS.has(path)) return new Response(null, { status: 302, headers: { location: `${LATEST_RELEASE}${path}`, 'cache-control': PUBLIC_CACHE } });
  if (path === '/login') return startLogin(request, deps);
  if (path === '/auth/callback') return finishLogin(request, deps);
  if (path === '/me/report.svg') return serveReport(request, deps);
  const selection = /^\/(me|demo|u\/([A-Za-z0-9-]{1,39}))\/(readme|wrapped)\.svg$/.exec(path);
  if (selection) return serveSelection(request, deps, selection[1], selection[2], selection[3] === 'wrapped');

  // What search engines ask for.
  if (path === '/robots.txt') return crawlerFile(robotsTxt(url.origin), 'text/plain', PUBLIC_CACHE);
  // The sitemap names every public profile, so it is kept, and purged, like a profile's own pages.
  if (path === '/sitemap.xml') {
    return cachedPublic(request, deps, async () => crawlerFile(sitemapXml(url.origin, await publicLogins(deps.db)), 'application/xml', PUBLIC_CACHE));
  }

  // A profile, and what is published under it. Anything else under a profile is not found.
  // The profile page itself is drawn under app/.
  const profile = /^\/u\/([A-Za-z0-9-]{1,39})\/([a-z0-9./-]+)$/.exec(path);
  if (profile) {
    const [, login, resource] = profile;
    const theme = themeNamed(url.searchParams.get('theme'));
    if (resource === 'dashboard.svg') return cachedPublic(request, deps, () => serveDashboardSvg(login, theme, url.origin, deps));
    if (resource === 'ranking.svg') return cachedPublic(request, deps, () => serveRankingCard(login, theme, deps));
    if (resource === PREVIEW_IMAGE) return cachedPublic(request, deps, () => servePreview(login, deps));
    if (resource === 'badge.svg') {
      // A metric that doesn't exist is refused here, before the cache or the profile is read.
      const metric = badgeMetricNamed(url.searchParams.get('metric'));
      return metric ? cachedPublic(request, deps, () => serveBadge(login, metric, deps)) : svgNotFound();
    }
    if (resource === 'rank-badge.svg') return cachedPublic(request, deps, () => serveRankBadge(login, url.origin, deps));
    if (resource === 'card.svg') return cachedPublic(request, deps, () => serveSmallCard(login, theme, graphAsked(url.searchParams), deps));
    const [, cardKey] = /^cards\/([a-z]+)\.txt$/.exec(resource) ?? [];
    if (cardKey) return cachedPublic(request, deps, () => serveCard(login, cardKey, deps));
    const [, componentKey] = /^components\/([a-z]+)\.svg$/.exec(resource) ?? [];
    if (componentKey) {
      const year = componentKey === 'year' ? yearAsked(url.searchParams) : null;
      return cachedPublic(request, deps, () => serveComponentSvg(login, componentKey, theme, url.origin, deps, year));
    }
  }
  return html(errorPage(404, 'Page not found.', await viewerFromCookie(request, deps)), 404);
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Development shortcuts apply only on this computer, whatever the settings say. */
export const isLocalRequest = (request: Request) => LOCAL_HOSTS.has(new URL(request.url).hostname);

export async function handle(request: Request, deps: Deps): Promise<Response> {
  try {
    // Sign-in tokens must not cross the network in the clear. 308 keeps the method and body.
    const url = new URL(request.url);
    if (url.protocol === 'http:' && !LOCAL_HOSTS.has(url.hostname)) {
      url.protocol = 'https:';
      return new Response(null, { status: 308, headers: { location: url.toString(), 'cache-control': 'no-store' } });
    }
    return await route(request, deps);
  } catch (error) {
    if (error instanceof BadRequest) return html(errorPage(400, error.message, null), 400);
    if (error instanceof AuthError) return html(errorPage(401, error.message, null), 401);
    console.error(JSON.stringify({ message: 'unhandled error', path: new URL(request.url).pathname, error: String(error) }));
    return html(errorPage(500, 'Something went wrong on our side.', null), 500);
  }
}
