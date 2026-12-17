import { commas, compact, percent, providerName } from '../shared/format.ts';
import { monthlyRecap, weeklyUsage } from '../shared/insights.ts';
import type { GitHubMetrics, Metrics } from '../shared/metrics.ts';
import { addDays } from '../shared/usage.ts';
import { WEEKDAYS } from '../shared/time.ts';

function Stat({ label, value, note }: { label: string; value: number; note?: string }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd title={commas(value)}>{value >= 100_000 ? compact(value) : commas(value)}</dd>
      {note ? <small>{note}</small> : null}
    </div>
  );
}

function Languages({ github }: { github: GitHubMetrics }) {
  const rows = github.languages.filter(row => row.lines > 0).slice(0, 5);
  if (!rows.length) return null;
  return (
    <section className="panel">
      <h2>Top languages · Lifetime</h2>
      <p className="muted">By lines added, including gists. {github.coverage.churnPending ? 'Some commits are still processing.' : ''}</p>
      <ul className="languages">
        {rows.map(({ name, lines, share }, i) => (
          <li key={name}>
            <span>{name}</span>
            <span className="language-bar"><i style={{ background: `var(--s${i + 1})`, width: percent(share) }} /></span>
            <strong title={`${commas(lines)} lines`}>{percent(share)}</strong>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function CombinedOverview({ metrics }: { metrics: Metrics }) {
  const { tokens, github, timezone, generatedDate } = metrics;
  const week = tokens?.dated.length ? weeklyUsage(tokens) : null;
  const peak = Math.max(1, ...(week?.days.map(d => d.total) ?? []));
  const activity = github?.activity;
  const recap = monthlyRecap(metrics);
  const hasRecap = [recap.tokens, recap.commits, recap.pulls, recap.reviews].some(n => n !== null);
  if (!tokens?.total && !github) return <section className="panel"><h2>Waiting for the first sync</h2><p>No activity has been reported yet.</p></section>;
  return (
    <>
      <div className="combined" aria-label="Developer report">
        {tokens?.total ? (
          <section>
            <h2>{week ? 'AI usage · Last 7 days' : 'AI usage · Lifetime'}</h2>
            <p>{week ? `${week.days[0].date} – ${generatedDate} · ${timezone}` : 'No dated records'}</p>
            <div className="peek-stat">
              <strong title={commas(week?.total ?? tokens.total)}>{compact(week?.total ?? tokens.total)} <small>tokens</small></strong>
              {week?.total ? (
                <div className="peek-bars" role="img" aria-label={week.days.map(d => `${d.date} · ${commas(d.total)} tokens`).join(', ')}>
                  {week.days.map(d => <i key={d.date} style={{ height: percent(d.total / peak) }} title={`${d.date} · ${commas(d.total)} tokens`} />)}
                </div>
              ) : null}
            </div>
            <p>{week ? `${compact(tokens.total)} lifetime` : ''}{tokens.undated ? ` · ${commas(tokens.undated)} undated` : ''}</p>
            <p>{providerName(tokens.tools[0].tool)} leads lifetime usage.</p>
          </section>
        ) : null}
        {github ? (
          <section>
            <h2>{`GitHub · ${activity ? 'Last 7 days' : github.thisYear.year}`}</h2>
            <p>{activity ? `${addDays(activity.through, -6)} – ${activity.through} · ${activity.timezone}` : `GitHub contribution graph · ${github.thisYear.year}`}</p>
            <strong>{commas(activity?.weekly ?? github.thisYear.calendar)} <small>contributions</small></strong>
            <p>{github.thisYear.year} · {commas(github.thisYear.commits)} commits · {commas(github.thisYear.pulls)} pull requests</p>
            <p>{commas(github.counts.calendar)} lifetime contributions</p>
          </section>
        ) : null}
      </div>
      <div className="recap-grid">
        {hasRecap ? (
          <section className="panel">
            <h2>Monthly recap · {recap.month}</h2>
            <p className="muted">{recap.month}-01 – {addDays(generatedDate.slice(0, 7) + '-01', -1)} · {timezone}</p>
            <dl className="recap-stats">
              {recap.tokens !== null ? <Stat label="Dated AI tokens" value={recap.tokens} /> : null}
              {recap.commits !== null ? <Stat label="Commits" value={recap.commits} /> : null}
              {recap.pulls !== null ? <Stat label="Pull requests" value={recap.pulls} /> : null}
              {recap.reviews !== null ? <Stat label="Reviews" value={recap.reviews} /> : null}
            </dl>
          </section>
        ) : null}
        {github ? <Languages github={github} /> : null}
      </div>
    </>
  );
}

export function GitHubReport({ github, timezone }: { github: GitHubMetrics; timezone: string }) {
  const { counts, rhythm, months, monthly, activity, coverage } = github;
  const zone = activity?.timezone ?? timezone;
  const peak = Math.max(1, ...rhythm.weekdays);
  const languages = activity?.years.filter(row => row.languages.length) ?? [];
  return (
    <>
      <section className="panel">
        <h2>GitHub activity · Lifetime</h2>
        <dl className="recap-stats">
          <Stat label="Commits" value={counts.commits} />
          <Stat label="Pull requests" value={counts.pulls} />
          <Stat label="Reviews" value={counts.reviews} />
          <Stat label="Issues" value={counts.issues} />
        </dl>
        <p className="muted">From {commas(coverage.reposWalked)} repositories. {coverage.reposFailed ? `${commas(coverage.reposFailed)} could not be read. ` : ''}The GitHub graph can include contributions without an itemized breakdown.</p>
      </section>
      <div className="recap-grid">
        <section className="panel" id="github-months">
          <h2>Contributions · Last 12 months</h2>
          <p className="muted">{months[0]} – {activity?.through ?? months.at(-1)} · {zone}</p>
          <div className="table" role="region" aria-label="Monthly contributions" tabIndex={0}>
            <table>
              <thead><tr><th>Month</th><th className="num">Commits</th><th className="num">PRs</th><th className="num">Reviews</th><th className="num">Issues</th></tr></thead>
              <tbody>
                {months.map((month, i) => <tr key={month}><td>{month}</td>{[monthly.commits, monthly.pulls, monthly.reviews, monthly.issues].map((values, j) => <td className="num" key={j}>{commas(values[i])}</td>)}</tr>).reverse()}
              </tbody>
            </table>
          </div>
        </section>
        <div>
          {rhythm.total ? (
            <section className="panel">
              <h2>Coding rhythm · Lifetime</h2>
              <p className="muted">Commits, pull requests, issues and reviews · {zone}</p>
              <ul className="languages">
                {rhythm.weekdays.map((value, i) => <li key={i}><span>{WEEKDAYS[i]}</span><span className="language-bar"><i style={{ width: percent(value / peak) }} /></span><strong>{commas(value)}</strong></li>)}
              </ul>
              {rhythm.peak ? <p>Peak activity on {WEEKDAYS[rhythm.peak.weekday]} at {rhythm.peak.hour}:00.</p> : null}
            </section>
          ) : null}
          <Languages github={github} />
        </div>
      </div>
      {languages.length ? (
        <section className="panel">
          <h2>Language trends · By year</h2>
          <p className="muted">Top languages by lines added in dated commits through {activity?.through} · {zone}. Gists are excluded.</p>
          {languages.map(row => <p key={row.year}><strong>{row.year}</strong> · {row.languages.slice(0, 3).map(lang => `${lang.name} ${commas(lang.count)}`).join(' · ')}</p>)}
        </section>
      ) : null}
    </>
  );
}
