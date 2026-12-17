import { commas, compact } from '../../shared/format.ts';
import type { GitHubProfile, Metrics, TokenMetrics } from '../../shared/metrics.ts';
import { manualProfileFromJson, PROFILE_LIMITS, STATUS_CHOICES, type ManualProfile } from '../../shared/profile.ts';
import { recaps } from '../../shared/render/wrapped.ts';
import { Insights } from '../insights.tsx';
import { DeveloperWrapped } from '../cards.tsx';
import { availableComponents } from '../../shared/render/svg.ts';
import { addDays, dayData, selectedPeriod, type DayData, type UsagePeriod } from '../../shared/usage.ts';
import { groupsOf, type GroupSummary } from '../../server/groups.ts';
import { Command } from '../copy.tsx';
import { buildMetrics } from '../../server/app.ts';
import { listMachines, type MachineRow, type UserRow } from '../../server/db.ts';
import { SITE, type Part } from '../../server/pages.ts';
import { activityIcons, ActivityPanels, EmbedCode, UsageExplorer } from '../activity.tsx';
import { GitHubSetup, InstallCommands } from '../common.tsx';
import { GitHubReport } from '../report.tsx';
import { HeatSummary } from '../days.tsx';
import { MachineMonths } from '../trends.tsx';
import { Layout } from '../layout.tsx';
import type { PageModule } from '../page.ts';
import { WorkspaceSections } from './workspace.tsx';

/** The signed-in dashboard, including the machine and sharing details only its owner sees. */

function MachineRows({ machines, tokens }: { machines: MachineRow[]; tokens: TokenMetrics | null }) {
  const totals = new Map(tokens?.machines.map((row) => [row.id, row]));
  return machines.map((machine) => {
    const usage = totals.get(machine.id);
    return (
      <tr key={machine.id}>
        <td>
          <form className="inline" method="post" action={`/me/machines/${machine.id}/rename`}>
            <input type="text" name="name" defaultValue={machine.name} aria-label="Machine name" maxLength={64} />
            <button>Rename</button>
          </form>
        </td>
        <td>{machine.platform ?? '-'}</td>
        <td className="num">{commas(usage?.last7 ?? 0)}</td>
        <td className="num">{commas(usage?.last30 ?? 0)}</td>
        <td className="num">{commas(usage?.total ?? 0)}</td>
        <td>
          {machine.last_synced_at ? <time dateTime={machine.last_synced_at}>{`${machine.last_synced_at.slice(0, 16).replace('T', ' ')} UTC`}</time> : 'Not recorded'}
          {machine.sync_issue ? <div className="danger">Sync failed</div> : null}
        </td>
        <td>
          <details className="confirm">
            <summary className="danger">Remove</summary>
            <form className="inline" method="post" action={`/me/machines/${machine.id}/delete`}>
              <span className="muted">Deletes its data and signs it out.</span>
              <button className="danger">Remove this machine</button>
            </form>
          </details>
        </td>
      </tr>
    );
  });
}

function githubStatus(github: GitHubProfile | null): string {
  if (!github) return 'none read yet';
  if (github.status) return [github.status.emoji, github.status.message ?? (github.status.busy ? 'Busy' : '')].filter(Boolean).join(' ') || 'set';
  return github.hireable ? 'Available for hire' : 'none set';
}

/** Each field shows the GitHub value it falls back to as its placeholder. */
function ProfileForm({ manual, github }: { manual: ManualProfile; github: GitHubProfile | null }) {
  const field = (name: keyof typeof PROFILE_LIMITS, label: string, fallback: string | null | undefined, hint: string) => {
    const attrs = { name, maxLength: PROFILE_LIMITS[name], placeholder: fallback ?? hint, autoComplete: 'off', defaultValue: manual[name] ?? '' };
    return name === 'bio'
      ? <label className="wide">{label}<textarea {...attrs} rows={2} /></label>
      : <label>{label}<input type="text" {...attrs} /></label>;
  };
  return (
    <div className="panel" id="profile-header">
      <h2>Profile header</h2>
      <p>Shown at the top of your dashboard, and as its own <code>profile</code> part. Leave a field empty to use your GitHub profile, when optional GitHub activity is synced.</p>
      <form method="post" action="/me/profile">
        <div className="fields">
          {field('name', 'Name', github?.name, 'Your name')}
          {field('title', 'Title', null, 'e.g. Backend engineer')}
          {field('company', 'Company', github?.company, 'e.g. Acme')}
          {field('location', 'Location', github?.location, 'e.g. Seoul')}
          <label>
            Status
            <select name="status" defaultValue={manual.status ?? ''}>
              <option value="">{`From GitHub (${githubStatus(github)})`}</option>
              {Object.entries(STATUS_CHOICES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          {field('bio', 'Bio', github?.bio, 'One line about you')}
        </div>
        <button className="primary">Save profile</button>
      </form>
    </div>
  );
}

function OverviewSummary({ metrics, days, period }: { metrics: Metrics; days: DayData | null; period: UsagePeriod | null }) {
  const { github, tokens, timezone } = metrics;
  const metric = (label: string, value: number, short = false) => (
    <div key={label}>
      <dt>{label}</dt>
      <dd title={commas(value)}>{short ? compact(value) : commas(value)}</dd>
    </div>
  );
  const stats = period && tokens?.total
    ? [
      metric(`${period.label} · AI tokens`, period.total, true),
      metric('Active days', period.activeDays),
      github ? metric('GitHub contributions · Lifetime', github.counts.calendar) : (
        <div key="connect-github"><dt>Repository access is optional</dt><dd><a href="#github-setup">Connect GitHub activity</a></dd></div>
      ),
    ]
    : github ? [metric('GitHub contributions', github.counts.calendar, true), metric('Commits', github.counts.commits), metric('Pull requests', github.counts.pulls)] : [];
  return (
    <section className="overview-summary" aria-label="Usage summary">
      <div>
        <dl className="summary-stats">{stats}</dl>
        {period?.range ? <p className="summary-note">{period.range.start} – {period.range.end} · {timezone}</p> : null}
        {tokens?.total ? (
          <p className="summary-note" title={commas(tokens.total)}>
            {compact(tokens.total)} lifetime tokens{tokens.undated ? ` · ${commas(tokens.undated)} undated` : ''}
          </p>
        ) : null}
      </div>
      {days?.days.length ? <HeatSummary data={days} timezone={timezone} /> : null}
    </section>
  );
}

function AccountPanel({ user }: { user: UserRow }) {
  return (
    <div className="panel">
      <h2>Account</h2>
      <form method="post" action="/logout"><button>Sign out</button></form>
      <details className="confirm" style={{ marginTop: 12 }}>
        <summary className="danger">Delete my account and data</summary>
        <form method="post" action="/me/delete">
          <p>This deletes everything on this server and signs out every machine. To confirm, type your GitHub username, <code>{user.login}</code>.</p>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <input type="text" name="confirm" aria-label="Your GitHub username" maxLength={39} autoComplete="off" spellCheck={false} required />
            <button className="danger">Delete everything</button>
          </div>
        </form>
      </details>
    </div>
  );
}

interface DashboardProps {
  user: UserRow;
  machines: MachineRow[];
  metrics: Metrics;
  parts: Part[];
  origin: string;
  manual: ManualProfile;
  groups: GroupSummary[];
  search: string;
}

function FailedSync({ machines }: { machines: MachineRow[] }) {
  const failed = machines.filter(machine => machine.sync_issue);
  if (!failed.length) return null;
  const reason = {
    invalid: 'The upload was rejected. Check the terminal error and inspect the data with oms preview.',
    quota: 'Daily upload limit reached. Retry after midnight UTC.',
    server: 'The server could not save this upload. Try again in a few minutes.',
  };
  return (
    <section className="panel" role="alert">
      <h2 className="danger">Usage sync failed</h2>
      {failed.map(machine => <p key={machine.id}><strong>{machine.name}</strong> · {reason[machine.sync_issue!]}</p>)}
      <p>Retry on the affected machine, then <a href="/me">refresh the dashboard</a>.</p>
      <Command text="oms sync" />
    </section>
  );
}

function DashboardView({ user, machines, metrics, parts, origin, manual, groups, search }: DashboardProps) {
  const { github, tokens } = metrics;
  // Worked out once: the calendar, the summary and each period's chart are drawn from the same days.
  const days = tokens ? dayData(tokens) : null;
  const url = `${origin}/u/${encodeURIComponent(user.login)}`;
  const isPublic = user.is_public === 1;
  const reports = recaps(metrics);
  const area = isPublic ? 'public' : 'preview';
  const lastSync = machines.flatMap(row => row.last_synced_at ? [row.last_synced_at] : []).sort().at(-1);
  const query = new URLSearchParams(search);
  const selection = tokens ? selectedPeriod(tokens, query) : null;
  const setup = !machines.length || (!tokens?.total && !github);
  const failed = machines.some(row => row.sync_issue);
  const names = new Map(machines.map(machine => [machine.id, machine.name]));
  const syncLabel = lastSync ? new Date(lastSync).toLocaleString('en-US', {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: user.timezone, timeZoneName: 'short',
  }) : '';
  const unassigned = tokens && Object.values(tokens.unassigned).some((n) => n > 0) ? tokens.unassigned : null;

  const overview = (
    <>
      <FailedSync machines={machines} />
      {setup && failed ? (
        <details className="panel" id="connect">
          <summary>Review setup and upload details</summary>
          <InstallCommands origin={origin} github={!github} />
        </details>
      ) : setup ? (
        <section className="panel" id="connect">
          <h2>{!machines.length ? 'Connect your first machine' : lastSync ? 'No usage records found' : 'Machine connected · Ready to sync'}</h2>
          <p>{!machines.length ? 'Use the same GitHub account on every computer.' : lastSync
            ? 'The upload succeeded. Use a supported tool on this machine, check its log folder and run oms preview before syncing again.'
            : 'Run oms sync on your connected machine and refresh this page. Check the terminal for offline or sign-in errors.'}</p>
          <InstallCommands origin={origin} github={!github} />
        </section>
      ) : null}
      {tokens?.total || github ? <OverviewSummary metrics={metrics} days={days} period={selection?.period ?? null} /> : null}
      {tokens?.total && days && selection ? <UsageExplorer tokens={tokens} days={days} timezone={metrics.timezone} selection={selection} /> : null}
      {github && !tokens?.total ? <section className="panel"><h2>Connect AI usage</h2><p>Use a supported AI tool, then run <code>oms sync</code> to add usage from this machine.</p></section> : null}
      {github || tokens?.total ? (
        <details className="report-preview">
          <summary>Full developer report</summary>
          <div className="report-scroll"><img src="/me/report.svg" loading="lazy" alt="Your developer stats report" /></div>
        </details>
      ) : null}
    </>
  );

  const activity = tokens?.dated.length && days ? (
    <>
      <p><a href="#periods">Choose a usage range</a> for daily activity, providers, models and cost.</p>
      <ActivityPanels tokens={tokens} days={days} timezone={metrics.timezone} />
    </>
  ) : (
    <div className="panel"><h2>Activity</h2><p>The calendar and provider activity appear after your first dated token sync.</p><a href="#machines">View machines</a></div>
  );

  const machinesPanel = machines.length ? (
    <>
      <div className="panel">
        <h2>Machines</h2>
        <div className="table" tabIndex={0} role="region" aria-label="Connected machines">
          <table>
            <thead><tr><th>Name</th><th>Platform</th><th className="num">Tokens · last 7d</th><th className="num">Tokens · last 30d</th><th className="num">Lifetime tokens</th><th>Last successful sync</th><th></th></tr></thead>
            <tbody>
              <MachineRows machines={machines} tokens={tokens} />
              {unassigned ? (
                <tr>
                  <td colSpan={2}>No matching device</td>
                  <td className="num">{commas(unassigned.last7)}</td>
                  <td className="num">{commas(unassigned.last30)}</td>
                  <td className="num">{commas(unassigned.total)}</td>
                  <td colSpan={2}></td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
        <p className="muted">Last 7 days from {addDays(metrics.generatedDate, -6)} and last 30 days from {addDays(metrics.generatedDate, -29)}, both through {metrics.generatedDate} · {metrics.timezone}. Sync times use UTC.</p>
        <p className="muted">Scheduled uploads run once a day by default. Run <code>oms sync</code> on a machine to update it now. Account-wide usage is attributed using local logs. Unmatched usage stays in the account total. Removing a machine deletes its data and signs it out.</p>
        {!github && !setup ? <GitHubSetup /> : null}
      </div>
      {tokens ? <MachineMonths tokens={tokens} names={names} timezone={metrics.timezone} /> : null}
    </>
  ) : (
    <div className="panel"><h2>Machines</h2><p>No machines connected yet.</p><a href="#connect">Connect your first machine</a></div>
  );

  const settings = (
    <>
      <div className="panel">
        <h2>Public profile <span className={`badge${isPublic ? ' live' : ''}`}>{isPublic ? 'Public' : 'Private'}</span></h2>
        {isPublic ? <p>Anyone can see your profile at <a href={url}>{url}</a>.</p> : <p>Public profile, ranking entries and image URLs are off. You can preview everything here before publishing.</p>}
        <ul className="sharing-list">
          <li><strong>Profile</strong> · Your header, timezone, daily AI totals, tools, models, response counts, API-equivalent cost and available GitHub activity become public and searchable. Device details stay private.</li>
          <li><strong>Public rankings</strong> · {tokens?.total ? `@${user.login} · ${commas(tokens.total)} lifetime tokens. Positive scores qualify for the relevant boards.` : 'No eligible usage yet.'}</li>
          <li><strong>README images and exports</strong> · Anyone can embed or save the published report and cards.</li>
        </ul>
        <div className="actions">
          <a className="button" href="/me/preview">Preview public profile</a>
          {parts.length ? <a className="button" href="#embed">Preview README cards</a> : null}
        </div>
        <p>Making the profile private removes public listings and disables image URLs. Cached copies may last up to five minutes, and search engines, proxies and saved copies can last longer. Group sharing continues.</p>
        {groups.length ? <p><a href="#group-sharing">Group sharing</a> stays on for {groups.map(group => group.name).join(', ')}.</p> : null}
        <form method="post" action="/me/visibility">
          <input type="hidden" name="public" value={isPublic ? '0' : '1'} />
          <button className={isPublic ? '' : 'primary'}>{isPublic ? 'Make private' : 'Publish profile'}</button>
        </form>
      </div>
      <section className="panel" id="group-sharing">
        <h2>Group sharing <span className="badge">{groups.length ? `${groups.length} joined` : 'Off'}</span></h2>
        {groups.length ? (
          <>
            <p>Members of these groups see @{user.login} and your token totals for each ranking period, even after unpublishing. Leave a group to stop sharing there.</p>
            <ul>{groups.map(group => <li key={group.slug}><a href={`/groups/${group.slug}`}>{group.name}</a> · {group.is_public ? 'Public group' : 'Private group'}{group.owned ? ' · Owner' : ''}</li>)}</ul>
          </>
        ) : <p>You have not joined any groups. Joining shares your username and period totals with members, even while private.</p>}
        <a href="/groups">Manage groups</a> · <a href="/privacy#groups">Group privacy</a>
      </section>
      <ProfileForm manual={manual} github={github?.profile ?? null} />
      <AccountPanel user={user} />
    </>
  );

  return (
    <Layout title={`Your dashboard · ${SITE}`} viewer={user} icons={activityIcons(tokens)}>
      <link rel="stylesheet" href="/dashboard.css" precedence="default" />
      <div className="workspace-head">
        <div>
          <h1>Personal dashboard</h1>
          <p className="sync-line">
            <span>{`@${user.login}`}</span>
            <span>{isPublic ? 'Public profile' : 'Private profile'}</span>
            <span>{lastSync ? <>{'Last successful sync '}<time dateTime={lastSync}>{syncLabel}</time></> : tokens || github ? 'Last successful sync time not recorded' : 'Waiting for your first sync'}</span>
          </p>
        </div>
        <div className="actions">
          <a className="button" href="/me/rankings">My rankings</a>
          {isPublic ? <a className="button public-link" href={url}>Public profile <span aria-hidden="true">↗</span></a> : null}
        </div>
      </div>
      <WorkspaceSections sections={[
        { id: 'overview', label: 'Overview', content: overview },
        { id: 'activity', label: 'Activity', content: activity },
        ...(github ? [{ id: 'github', label: 'GitHub', content: <GitHubReport github={github} timezone={metrics.timezone} /> }] : []),
        { id: 'machines', label: 'Machines', count: machines.length, content: machinesPanel },
        ...(tokens?.dated.length || github ? [{ id: 'insights', label: 'Insights', content: <Insights metrics={metrics} query={query} machines={names} /> }] : []),
        { id: 'embed', label: 'Cards', content: <section className="panel"><h2>README card builder</h2><EmbedCode login={user.login} origin={origin} area={area} parts={parts} /></section> },
        ...(reports.length ? [{ id: 'wrapped', label: 'Wrapped', content: <DeveloperWrapped reports={reports} login={user.login} origin={origin} area={area} /> }] : []),
        { id: 'settings', label: 'Settings', content: settings },
      ]} />
    </Layout>
  );
}

export const me: PageModule<DashboardProps> = {
  async load({ viewer, deps, url }) {
    if (!viewer) return { redirect: '/login' };
    const [machines, { metrics }, groups] = await Promise.all([listMachines(deps.db, viewer.id), buildMetrics(viewer, deps), groupsOf(deps.db, viewer.id)]);
    return {
      props: { user: viewer, machines, metrics, groups, search: url.search, parts: availableComponents(metrics), origin: url.origin, manual: manualProfileFromJson(viewer.profile) },
    };
  },
  View: DashboardView,
};
