import { commas, compact, percent, providerName } from '../shared/format.ts';
import { compareUsage, deviceChanges, type Delta } from '../shared/insights.ts';
import type { GitHubMetrics, Metrics } from '../shared/metrics.ts';
import { addDays, EARLIEST_USAGE, selectedPeriod, usageWindow } from '../shared/usage.ts';
import { RangePicker } from './activity.tsx';

const signed = (n: number) => `${n > 0 ? '+' : ''}${commas(n)}`;

function Changes({ title, rows, label, href, link = 'View breakdown' }: { title: string; rows: Delta[]; label: (key: string) => string; href: string; link?: string }) {
  const top = rows[0];
  return (
    <section className="panel">
      <h2>{title}</h2>
      {top ? (
        <>
          <p><strong>{label(top.key)}</strong> · {signed(top.change)} tokens</p>
          <div className="table" role="region" aria-label={title} tabIndex={0}>
            <table>
              <thead><tr><th>Source</th><th className="num">Prior</th><th className="num">Selected</th><th className="num">Change</th></tr></thead>
              <tbody>
                {rows.slice(0, 5).map(({ key, before, now, change }) => (
                  <tr key={key}>
                    <td className="source-name">{label(key)}</td>
                    <td className="num" title={commas(before)}>{compact(before)}</td>
                    <td className="num" title={commas(now)}>{compact(now)}</td>
                    <td className="num" title={signed(change)}>{!before && now ? 'New activity' : `${change > 0 ? '+' : ''}${compact(change)}`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : <p>No recorded change to compare.</p>}
      <a href={href}>{link}</a>
    </section>
  );
}

function GitHubChange({ github, href }: { github: GitHubMetrics; href: string }) {
  const activity = github.activity;
  if (!activity) return <section className="panel"><h2>GitHub history</h2><p>This snapshot has no weekly comparison.</p><a href={href}>View monthly contributions</a></section>;
  const { through, previous7, weekly, timezone } = activity;
  return (
    <section className="panel">
      <h2>GitHub contributions · Last reported week</h2>
      <p className="muted">{addDays(through, -6)} – {through} vs {addDays(through, -13)} – {addDays(through, -7)} · {timezone}</p>
      <p><strong>{commas(weekly)} contributions</strong> compared with {commas(previous7)} in the prior week. {!previous7 && weekly ? 'New activity' : `${signed(weekly - previous7)} contributions`}</p>
      <a href={href}>View GitHub activity</a>
    </section>
  );
}

const rate = (value: number | null) => value === null ? 'Unavailable' : percent(value);
const average = (value: number | null) => value === null ? 'Unavailable' : commas(value);

/** Source charts are plain links so comparisons work with browser history and no script. */
export function Insights({ metrics, query, machines }: { metrics: Metrics; query: URLSearchParams; machines?: Map<string, string> }) {
  const { tokens, timezone, generatedDate, github } = metrics;
  const selected = tokens?.dated.length && query.has('range') ? selectedPeriod(tokens, query) : null;
  const current = selected?.period.range ? selected.period : tokens?.dated.length ? usageWindow(tokens, 7) : null;
  const comparison = tokens && current && compareUsage(tokens, current);
  const link = (start: string, end: string, anchor: string) => `?range=custom&from=${start}&to=${end}#${anchor}`;
  const git = github ? <GitHubChange github={github} href={machines ? '#github' : '#github-months'} /> : null;
  if (!tokens || !current?.range || !comparison) return git ?? <p>Insights need dated activity.</p>;
  const { prior, before, now, change, growth, missingHistory, partialLogs, providers, models } = comparison;
  const range = current.range, earlier = prior.range!;
  const currentLink = (anchor: string) => link(range.start, range.end, anchor);
  const stats = [
    ['Logged responses', before.messages ? commas(before.messages) : 'Unavailable', now.messages ? commas(now.messages) : 'Unavailable'],
    ['Logged tokens per response', average(before.perResponse), average(now.perResponse)],
    ['Cache-read share', rate(before.cacheReadShare), rate(now.cacheReadShare)],
    ['Cache hit rate', rate(before.cacheHitRate), rate(now.cacheHitRate)],
    ['Cache writes', before.known ? commas(before.cacheWrite) : 'Unavailable', now.known ? commas(now.cacheWrite) : 'Unavailable'],
  ];
  return (
    <>
      <section className="panel">
        <h2>Usage changes · {range.days} {range.days === 1 ? 'day' : 'days'} per period</h2>
        <RangePicker period={current} today={generatedDate} target="insights" lifetime={false} />
        {selected?.error ? <p role="alert">{selected.error}</p> : null}
        <p>{range.start} – {range.end} vs {earlier.start} – {earlier.end} · {timezone}</p>
        {missingHistory ? <p className="coverage-note">Missing history · Dated usage starts {tokens.firstDay}. The earlier period may be incomplete.</p> : null}
        {partialLogs ? <p className="coverage-note">Partial coverage · Models and responses use logs. They cover {commas(now.known)} vs {commas(current.total)} reported tokens in the selected period and {commas(before.known)} vs {commas(prior.total)} in the prior period. Provider reporting dates can differ.</p> : null}
        {range.end === generatedDate ? <p className="muted">Today is in progress. Machines may still upload more activity.</p> : null}
        <p className="insight-total"><strong>{compact(current.total)} tokens</strong> · {signed(change)} {prior.total === 0 && current.total > 0 ? '· New activity' : growth !== null ? `(${growth > 0 ? '+' : ''}${percent(growth)})` : ''}</p>
        <p>Reported totals · {commas(current.total)} vs {commas(prior.total)} tokens</p>
        <div className="actions">
          <a href={currentLink('token-chart')}>Selected chart</a>
          {earlier.start >= EARLIEST_USAGE ? <a href={link(earlier.start, earlier.end, 'token-chart')}>Prior chart</a> : null}
        </div>
      </section>
      <div className="recap-grid">
        <Changes title="Largest provider changes" rows={providers} label={providerName} href={currentLink('periods')} />
        <Changes title="Largest logged model changes" rows={models} label={key => key} href={currentLink('periods')} />
      </div>
      {before.known || now.known ? (
        <section className="panel">
          <h2>Responses and cache use</h2>
          <p className="muted">Logged responses only. Cache-read share uses all four token counts. Hit rate excludes output.</p>
          <div className="table" role="region" aria-label="Responses and cache use" tabIndex={0}>
            <table>
              <thead><tr><th>Metric</th><th className="num">Prior</th><th className="num">Selected</th></tr></thead>
              <tbody>{stats.map(([label, prior, current]) => <tr key={label}><td>{label}</td><td className="num">{prior}</td><td className="num">{current}</td></tr>)}</tbody>
            </table>
          </div>
          <a href={currentLink('token-mix')}>View token mix</a>
        </section>
      ) : null}
      {machines ? <Changes title="Device changes · Only you" rows={deviceChanges(tokens, range)} label={key => machines.get(key) ?? 'Removed machine'} href="#machines" link="View machine activity" /> : null}
      {git}
    </>
  );
}
