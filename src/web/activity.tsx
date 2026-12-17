import type { CSSProperties } from 'react';
import { commas, compact, costLabel, percent, providerName, shareOf } from '../shared/format.ts';
import { providerMix } from '../shared/insights.ts';
import type { TokenMetrics } from '../shared/metrics.ts';
import { seriesOf, type Series } from '../shared/series.ts';
import { addDays, breakdownFor, DAY_MODELS, EARLIEST_USAGE, RANGE_CHOICES, type selectedPeriod, tokenMix, UNKNOWN_MODEL, type DayData, type Share, type UsagePeriod } from '../shared/usage.ts';
import type { Part } from '../server/pages.ts';
import type { ImageArea } from '../shared/embed.ts';
import { CardBuilder } from './cards.tsx';
import { ProviderLabel } from './common.tsx';
import { UsageCalendar } from './days.tsx';
import { ActivityChart } from './pages/workspace.tsx';
import { MonthlyActivity, TrendPanels } from './trends.tsx';

/** The panels the public profile and the private dashboard share: usage over time, the token mix, and how to embed a profile. */

/** Every tool these panels mark, for the page's `Layout` `icons`. */
export const activityIcons = (tokens: TokenMetrics | null) => (tokens ? tokens.tools.map(({ tool }) => tool) : []);

export function EmbedCode({ login, origin, area, parts }: { login: string; origin: string; area: ImageArea; parts: Part[] }) {
  const url = `${origin}/u/${encodeURIComponent(login)}`;
  return (
    <>
      <CardBuilder login={login} origin={origin} area={area} parts={parts} />
      {area === 'public' ? (
        <details className="image-links">
          <summary>Individual SVGs, small cards and badges</summary>
          <ul>
            <li><a href={`${url}/dashboard.svg`}>Full dashboard</a></li>
            {parts.map(part => <li key={part.key}><a href={`${url}/components/${part.key}.svg`}>{part.label}</a></li>)}
            <li><a href={`${url}/card.svg`}>Small card</a> · <a href={`${url}/card.svg?graph=1`}>With calendar</a></li>
            <li><a href={`${url}/ranking.svg`}>Token ranking</a> · <a href={`${url}/rank-badge.svg`}>Rank badge</a> · <a href={`${url}/badge.svg`}>Token badge</a></li>
          </ul>
        </details>
      ) : null}
    </>
  );
}

function ProviderActivity({ tokens, timezone }: { tokens: TokenMetrics | null; timezone: string }) {
  if (!tokens) return null;
  const end = tokens.daily.at(-1)!.date;
  return (
    <section className="panel">
      <h2>Provider activity · 7 and 30 days</h2>
      <p className="muted">{`${timezone} · ${addDays(end, -6)} – ${end} vs ${addDays(end, -13)} – ${addDays(end, -7)}. Last 30 days from ${addDays(end, -29)} to ${end}.`}</p>
      <div className="table" role="region" aria-label="Provider activity table" tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th>Provider</th><th className="num">Tokens · last 7d</th><th className="num">Tokens · prior 7d</th>
              <th className="num">Active days · 30d</th><th className="num">Responses · 30d</th><th className="num">Tokens / response · 30d</th>
            </tr>
          </thead>
          <tbody>
            {tokens.tools.map(({ tool, activity: a }) => (
              <tr key={tool}>
                <td><ProviderLabel id={tool} /></td>
                <td className="num">{compact(a.last7)}</td>
                <td className="num">{compact(a.previous7)}</td>
                <td className="num">{a.activeDays30}</td>
                <td className="num">{commas(a.responses30)}</td>
                <td className="num">{a.tokensPerResponse30 === null ? '—' : compact(a.tokensPerResponse30)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted">Response counts and averages use responses recorded by your synced machines.</p>
    </section>
  );
}

const dayCount = (count: number) => `${commas(count)} ${count === 1 ? 'day' : 'days'}`;

/** A series color. The stylesheet has `--s1` to `--s8`, and `--s0` for names drawn together. */
const seriesColor = (slot: number): CSSProperties => ({ background: `var(--s${slot})` });

interface ShareRow {
  key: string;
  label: string;
  slot: number;
  tokens: number;
  share: number;
  /** A provider's ID, for its mark. */
  icon?: string;
}

/**
 * Most used first: each name with a color of its own, and the period's largest few whatever
 * their color, since a color goes by lifetime use and a model that is new can lead a week
 * without one. Every other name is added up in one gray row, and listed in `others`.
 */
function shareRows(rows: Share[], series: Series[], kind: 'providers' | 'models'): { parts: ShareRow[]; others: ShareRow[] } {
  const known = new Map(series.map((item) => [item.key, item]));
  const row = ({ key, tokens, share }: Share): ShareRow =>
    ({ key, label: known.get(key)?.label ?? key, slot: known.get(key)?.slot ?? 0, tokens, share, icon: kind === 'providers' ? key : undefined });
  const named = rows.filter(({ key }, index) => index < DAY_MODELS || known.get(key)?.slot || key === UNKNOWN_MODEL);
  const others = rows.filter((item) => !named.includes(item));
  // One name left over keeps its row: adding it up would only hide it.
  if (others.length < 2) return { parts: rows.map(row), others: [] };
  const sum = (pick: (item: Share) => number) => others.reduce((total, item) => total + pick(item), 0);
  const rest = { key: '', label: `${commas(others.length)} other ${kind}`, slot: 0, tokens: sum((item) => item.tokens), share: sum((item) => item.share) };
  return { parts: [...named.map(row), rest], others: others.map(row) };
}

/**
 * How a period's tokens split by provider or by model: a thin bar for the split at a glance,
 * then a table that names each part beside its color and gives its figures, so the colors are
 * never the only way to tell the parts apart.
 */
export function ShareBreakdown({ title, kind, rows, series, note, empty }: {
  /** Left out where the panel around it has a heading already. */
  title?: string;
  kind: 'providers' | 'models';
  rows: Share[];
  series: Series[];
  note?: string | null;
  empty: string;
}) {
  const { parts, others } = shareRows(rows, series, kind);
  const line = (part: ShareRow) => (
    <tr key={part.key}>
      <td><i style={seriesColor(part.slot)}></i>{part.icon ? <ProviderLabel id={part.icon} /> : part.label}</td>
      <td className="num" title={`${commas(part.tokens)} tokens`}>{compact(part.tokens)}</td>
      <td className="num"><strong>{shareOf(part.share)}</strong></td>
    </tr>
  );
  const head = <thead className="sr"><tr><th>{kind === 'providers' ? 'Provider' : 'Model'}</th><th>Tokens</th><th>Share</th></tr></thead>;
  return (
    <div className="breakdown">
      {title ? <h3>{title}</h3> : null}
      {parts.length ? (
        <>
          <div className="mix-bar" role="img" aria-label={parts.map((part) => `${part.label} ${shareOf(part.share)}`).join(', ')}>
            {parts.map((part) => (
              <span key={part.key} style={{ flexGrow: (part.share * 100).toFixed(2), ...seriesColor(part.slot) }} title={`${part.label} · ${shareOf(part.share)} · ${commas(part.tokens)} tokens`}></span>
            ))}
          </div>
          <table className="shares">{head}<tbody>{parts.map(line)}</tbody></table>
          {/* The names the gray row adds up, one by one, so every model used can be read. */}
          {others.length ? (
            <details className="more-shares">
              <summary>{`Show the ${commas(others.length)} other ${kind}`}</summary>
              <table className="shares">{head}<tbody>{others.map(line)}</tbody></table>
            </details>
          ) : null}
        </>
      ) : (
        <p className="muted">{empty}</p>
      )}
      {note ? <p className="muted">{note}</p> : null}
    </div>
  );
}

/** Says when the models listed cover less than the period's tokens, and why. */
export function modelNote({ total, named, models }: Pick<UsagePeriod, 'total' | 'named' | 'models'>): string | null {
  if (!models.length || !named) return null;
  if (named < total) return `Models are named for ${compact(named)} of these ${compact(total)} tokens. The rest are missing model details.`;
  // A tool's own daily figures can put a logged response on the day before or after its log does.
  if (named > total) return `Logged responses name models for ${compact(named)} tokens, more than the ${compact(total)} counted in this period. A tool’s own daily figures can put a response on a neighbouring day.`;
  return null;
}

/** A period's providers and its models, side by side. */
function Breakdowns({ period, series }: { period: UsagePeriod; series: { providers: Series[]; models: Series[] } }) {
  return (
    <div className="breakdowns">
      <ShareBreakdown title="By provider" kind="providers" rows={period.providers} series={series.providers} empty="No usage in this period." />
      <ShareBreakdown title={period.named > period.total ? "By model · Share of known-model logs only" : "By model"} kind="models" rows={period.models} series={series.models} note={modelNote(period)} empty={period.total ? 'No synced log names a model for this period.' : 'No usage in this period.'} />
    </div>
  );
}

function PeriodPane({ period, tokens, timezone, series }: { period: UsagePeriod; tokens: TokenMetrics; timezone: string; series: { providers: Series[]; models: Series[] } }) {
  const figure = (label: string, value: string, detail: string) => (
    <div className="figure" key={label}>
      <span>{label}</span>
      <strong>{value}</strong>
      <span>{detail}</span>
    </div>
  );
  const short = compact(period.total);
  const exact = commas(period.total);
  const { range, top, busiest, firstDay } = period;
  // Lifetime has no number of days to be active out of, so it says when its days began.
  const outOf = range ? `of ${dayCount(range.days)}${period.key === 'month' ? ' so far' : ''}` : firstDay ? `since ${firstDay}` : 'No dated usage';
  const undated = tokens.undated;
  const last = tokens.dated.at(-1)?.date;
  const note = range ? `${range.start} – ${range.end}` : firstDay ? `Dated activity from ${firstDay} to ${last}` : 'No dated activity';
  return (
    <>
      <p className="muted">{note} · {timezone}. Ranking windows use UTC.</p>
      <div className="figures">
        {figure('Tokens', short, [short === exact ? '' : exact, !range && undated ? `${commas(undated)} undated` : ''].filter(Boolean).join(' · '))}
        {figure('Active days', commas(period.activeDays), outOf)}
        {figure('Most used provider', top ? providerName(top.tool) : '—', top ? `${percent(top.share)} of tokens` : 'No usage')}
        {figure('Busiest day', busiest?.date ?? '—', busiest ? `${compact(busiest.total)} tokens` : 'No dated usage')}
      </div>
      {!range && undated ? <p className="muted">Undated usage counts only toward lifetime totals. Charts and dated periods exclude it.</p> : null}
      <Breakdowns period={period} series={series} />
    </>
  );
}

const swatch = (key: string): CSSProperties => ({ background: `var(--${key})` });

/** A thin bar for the split at a glance, above a table that names each part and gives its figures. */
function TokenMixPanel({ tokens, period }: { tokens: ReturnType<typeof breakdownFor>; period: UsagePeriod }) {
  const { known, parts } = tokenMix(tokens);
  if (!known) {
    return (
      <section className="panel">
        <h2>Token mix · {period.label}</h2>
        <p>No tokens with a known breakdown in this range.</p>
      </section>
    );
  }
  return (
    <section className="panel mix">
      <h2>Token mix · {period.label}</h2>
      <p className="muted">{known > period.total ? `Shares of ${commas(known)} logged tokens. Provider dates differ.` : `Shares of the ${commas(known)} tokens with a breakdown out of ${commas(period.total)} total.`}</p>
      <div className="mix-bar" role="img" aria-label={parts.map((part) => `${part.label} ${percent(part.share)}`).join(', ')}>
        {parts.filter((part) => part.tokens > 0).map(({ key, label, share }) => (
          <span key={key} style={{ flexGrow: (share * 100).toFixed(2), ...swatch(key) }} title={`${label} · ${percent(share)}`}></span>
        ))}
      </div>
      <div className="table">
        <table>
          <thead><tr><th>Kind</th><th className="num">Share</th><th className="num">Tokens</th></tr></thead>
          <tbody>
            {parts.map(({ key, label, tokens: count, share }) => (
              <tr key={key}>
                <td><i style={swatch(key)}></i>{label}</td>
                <td className="num">{percent(share)}</td>
                <td className="num">{commas(count)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted"><strong>{commas(tokens.nonCache)} non-cache tokens</strong> · Input plus output.</p>
      <p className="muted">Cache-read share is {percent(tokens.cacheReadShare!)} of all four known counts. Cache hit rate is {tokens.cacheHitRate === null ? 'unavailable' : percent(tokens.cacheHitRate)} of input, cache reads and cache writes combined.</p>
    </section>
  );
}

function CostPanel({ period, values }: { period: UsagePeriod; values: ReturnType<typeof breakdownFor> }) {
  const { known, cost, priced, unpriced } = values;
  const partial = priced < known || known < period.total;
  return (
    <section className="panel cost-panel">
      <h2>API-equivalent cost · {period.label}</h2>
      <strong>{priced ? costLabel(cost, true, partial) : 'No priced usage'}</strong>
      <p>{commas(priced)} priced tokens {known > period.total ? `of ${commas(known)} in logs` : `of ${commas(period.total)} total`}.</p>
      {unpriced.length ? <p>Missing prices for {unpriced.join(', ')}.</p> : null}
      {known > period.named ? <p>{commas(known - period.named)} tokens have counts but no model name.</p> : null}
      {period.total > known ? <p>{commas(period.total - known)} tokens have no known model or breakdown.</p> : null}
      <p className="muted">Uses current LiteLLM public API list prices in USD, including for past usage. Missing cache prices use the input rate. Subscription bills may differ. A ≥ marks a lower bound.</p>
      <a href="/how-we-count#cost">How we count cost</a>
    </section>
  );
}

export function RangePicker({ period, today, target = 'periods', lifetime = true }: { period: UsagePeriod; today: string; target?: string; lifetime?: boolean }) {
  const custom = period.key === 'custom';
  return (
    <div className="range-picker">
      <nav className="segments" aria-label="Usage range">
        {RANGE_CHOICES.filter(([key]) => lifetime || key !== 'all').map(([key, label]) => (
          <a key={key} href={`?range=${key}#${target}`} aria-current={key === period.key ? 'page' : undefined}>{label}</a>
        ))}
      </nav>
      <details open={custom}>
        <summary>Custom dates</summary>
        <form method="get" action={`#${target}`} className="inline">
          <input type="hidden" name="range" value="custom" />
          <label>From <input type="date" name="from" min={EARLIEST_USAGE} max={today} defaultValue={period.range?.start ?? addDays(today, -29)} required /></label>
          <label>To <input type="date" name="to" min={EARLIEST_USAGE} max={today} defaultValue={period.range?.end ?? today} required /></label>
          <button>Apply dates</button>
        </form>
      </details>
    </div>
  );
}

interface ActivityProps {
  tokens: TokenMetrics;
  days: DayData;
  timezone: string;
}

export function UsageExplorer({ tokens, days, timezone, selection }: ActivityProps & { selection: ReturnType<typeof selectedPeriod> }) {
  const { period, error } = selection;
  const values = breakdownFor(tokens, period);
  const { range } = period;
  const first = range?.start ?? tokens.dated[0]?.date;
  const last = range?.end ?? tokens.dated.at(-1)?.date;
  const size = first && last ? (Date.parse(last) - Date.parse(first)) / 86_400_000 + 1 : 0;
  return (
    <div id="periods">
      <section className="panel">
        <h2>Usage by period · {period.label}</h2>
        <RangePicker today={days.today} period={period} />
        {error ? <p role="alert">{error}</p> : null}
        <PeriodPane period={period} tokens={tokens} timezone={timezone} series={seriesOf(tokens)} />
      </section>
      <div id="token-chart">
        {size && period.activeDays ? size <= 90
          ? <ActivityChart data={days} size={size} end={last} timezone={timezone} />
          : <MonthlyActivity tokens={tokens} first={first!} last={last!} timezone={timezone} />
          : <p className="muted">No dated usage in this period.</p>}
      </div>
      <div className="activity-panels" id="token-mix">
        <TokenMixPanel tokens={values} period={period} />
        <CostPanel period={period} values={values} />
      </div>
    </div>
  );
}

/** These comparisons have their own windows, independent of the range above. */
export function ActivityPanels({ tokens, days, timezone }: ActivityProps) {
  const mix = providerMix(tokens);
  const shareLabel = (value: number | null) => (value === null ? '—' : percent(value));
  return (
    <>
      <UsageCalendar data={days} timezone={timezone} />
      <div className="activity-panels">
        <ProviderActivity tokens={tokens} timezone={timezone} />
        <section className="panel">
          <h2>Provider share · Last month and this month</h2>
          <p className="muted">{`${mix.previousMonth}-01 – ${addDays(mix.today.slice(0, 7) + "-01", -1)} vs ${mix.today.slice(0, 7)}-01 – ${mix.today} · ${timezone}.`}</p>
          {mix.rows.length ? (
            <div className="table" role="region" aria-label="Monthly provider shares" tabIndex={0}>
              <table>
                <thead><tr><th>Provider</th><th className="num">{mix.previousMonth}</th><th className="num">{mix.today.slice(0, 7)}</th><th className="num">Change</th></tr></thead>
                <tbody>
                  {mix.rows.map(({ tool, share, priorShare }) => {
                    const delta = share === null || priorShare === null ? null : (share - priorShare) * 100;
                    return (
                      <tr key={tool}>
                        <td><ProviderLabel id={tool} /></td>
                        <td className="num">{shareLabel(priorShare)}</td>
                        <td className="num">{shareLabel(share)}</td>
                        <td className="num">{delta === null ? '—' : `${delta > 0 ? '+' : ''}${delta.toFixed(1)} pp`}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <p>No dated usage in either month.</p>
          )}
        </section>
      </div>
      <TrendPanels tokens={tokens} timezone={timezone} />
    </>
  );
}
