import type { Metrics } from '../../shared/metrics.ts';
import { sampleReport } from '../../shared/demo.ts';
import { recaps } from '../../shared/render/wrapped.ts';
import { Insights } from '../insights.tsx';
import { DeveloperWrapped } from '../cards.tsx';
import { buildCards } from '../../shared/render/cards.ts';
import { PREVIEW_HEIGHT, PREVIEW_WIDTH } from '../../shared/render/preview.ts';
import { availableComponents } from '../../shared/render/svg.ts';
import { dayData, selectedPeriod } from '../../shared/usage.ts';
import { buildMetrics, hasData, keepPublicData, lifetimePosition, PREVIEW_IMAGE, profilePageKey, publicCopy, publicProfile, type Deps } from '../../server/app.ts';
import type { UserRow } from '../../server/db.ts';
import { profileCount, SITE } from '../../server/pages.ts';
import { projectedPosition } from '../../server/rankings.ts';
import { commas } from '../../shared/format.ts';
import { ActivityPanels, activityIcons, EmbedCode, UsageExplorer } from '../activity.tsx';
import { Avatar, GitHubMark, Ohmi } from '../common.tsx';
import { CopyButton } from '../copy.tsx';
import { Layout } from '../layout.tsx';
import type { PageModule } from '../page.ts';
import { CombinedOverview, GitHubReport } from '../report.tsx';
import { WorkspaceSections } from './workspace.tsx';

const LOGIN = /^[A-Za-z0-9-]{1,39}$/;

interface Shown {
  metrics: Metrics;
  avatar: string | null;
  since: string | null;
}

interface ProfileProps extends Shown {
  origin: string;
  viewer: UserRow | null;
  search: string;
  mode: 'public' | 'preview' | 'demo';
  projection?: Awaited<ReturnType<typeof projectedPosition>>;
}

/** Keep the public cache independent of the selected period and free of machine records. */
async function shown(user: UserRow, deps: Deps): Promise<Shown> {
  const [{ metrics }, rank] = await Promise.all([buildMetrics(user, deps), user.is_public ? lifetimePosition(user, deps) : null]);
  const tokens = metrics.tokens ? { ...metrics.tokens, machines: [], unassigned: { total: 0, last7: 0, last30: 0 } } : null;
  return { metrics: { ...metrics, tokens, rank }, avatar: user.avatar_url, since: user.created_at };
}

function ProfileView({ metrics, avatar, since, origin, viewer, search, mode, projection }: ProfileProps) {
  const { profile: person, tokens, github, rank, timezone } = metrics;
  const login = encodeURIComponent(person.login);
  const url = `${origin}/u/${login}`;
  const mine = viewer?.login === person.login;
  const publicPage = mode === 'public';
  const sample = mode === 'demo';
  const days = tokens ? dayData(tokens) : null;
  const joined = since ? `Joined ${new Date(since).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' })}` : '';
  const about = [person.name, joined].filter(Boolean).join(' · ');
  const role = [person.title, person.company, person.location, person.status?.label].filter(Boolean).join(' · ');
  const share = `https://x.com/intent/post?text=${encodeURIComponent(`${mine ? 'My' : `${person.login}’s`} developer stats on ${SITE}`)}&url=${encodeURIComponent(url)}`;
  const reports = recaps(metrics);
  const cards = buildCards(metrics);
  const query = new URLSearchParams(search);
  const image = publicPage ? {
    url: `${url}/${PREVIEW_IMAGE}`, width: PREVIEW_WIDTH, height: PREVIEW_HEIGHT,
    alt: `The stats of @${person.login}: AI tokens, rank, contributions and a calendar of AI usage over the last year.`,
  } : undefined;
  const overview = (
    <>
      <CombinedOverview metrics={metrics} />
      {hasData(metrics) && !sample ? (
        <details className="report-preview">
          <summary>Full developer report</summary>
          <div className="report-scroll">
            <img src={publicPage ? `/u/${login}/dashboard.svg` : '/me/report.svg'} loading="lazy" alt={`Developer stats for @${person.login}`} />
          </div>
        </details>
      ) : null}
    </>
  );
  const ai = tokens && tokens.total > 0 && days ? (
    <>
      <UsageExplorer tokens={tokens} days={days} timezone={timezone} selection={selectedPeriod(tokens, query)} />
      {days.days.length ? <ActivityPanels tokens={tokens} days={days} timezone={timezone} /> : null}
    </>
  ) : null;
  const embed = (
    <div className="panel">
      <h2>Add this to your GitHub profile</h2>
      <EmbedCode login={person.login} origin={origin} area={mode} parts={availableComponents(metrics)} />
      {publicPage && cards.length ? (
        <details>
          <summary>Text cards</summary>
          <ul>{cards.map(card => <li key={card.key}><a href={`/u/${login}/cards/${card.key}.txt`}>{card.title}</a></li>)}</ul>
        </details>
      ) : null}
    </div>
  );
  return (
    <Layout
      title={`${sample ? 'Sample report' : `@${person.login}`} on ${SITE}`}
      viewer={viewer} origin={publicPage ? origin : undefined} image={image}
      description={`The developer stats of @${person.login}: AI tokens and GitHub contributions, counted across every machine.`}
      icons={activityIcons(tokens)}
    >
      {mode === 'preview' ? (
        <aside className="panel">
          <p><strong>Private preview</strong> · Only you can open this preview. Publishing is separate. <a href="/me#settings">Back to sharing settings</a></p>
          {projection ? (
            <p>Ranking preview · @{person.login} · {commas(tokens!.total)} lifetime tokens · {projection.participants === 1
              ? 'You would be the only qualifying profile.'
              : `Projected #${commas(projection.rank)} of ${commas(projection.participants)} if published now.`}</p>
          ) : null}
        </aside>
      ) : null}
      {sample ? <p className="panel"><strong>Sample report</strong> · All activity and prices here are illustrative. This profile does not participate in rankings.</p> : null}
      <div className="profile">
        {sample ? <Ohmi avatar /> : <Avatar url={avatar} size={64} />}
        <div>
          <h1>{sample ? person.name : `@${person.login}`}</h1>
          {about && !sample ? <p>{about}</p> : null}
          {role ? <p>{role}</p> : null}
          {person.bio ? <p>{person.bio}</p> : null}
          {rank?.rank && rank.participants > 1 ? <p><a className="badge" href="/rankings">{`#${rank.rank} of ${profileCount(rank.participants)}, by lifetime AI tokens`}</a></p> : null}
        </div>
        <div className="actions">
          {mine ? <a className="button" href="/me#profile-header">Edit profile</a> : <a className="button primary" href="/#setup">Create your profile</a>}
          {!sample ? <a className="button" href={`https://github.com/${login}`} rel="noopener"><GitHubMark />GitHub</a> : null}
          {publicPage ? <>
            <a className="button" href={share} rel="noopener">Share on X</a>
            <CopyButton text={url} label="Copy link" fallback />
          </> : null}
        </div>
      </div>
      <WorkspaceSections sections={[
        { id: 'overview', label: 'Overview', content: overview },
        ...(ai ? [{ id: 'ai', label: 'AI Usage', content: ai }] : []),
        ...(github ? [{ id: 'github', label: 'GitHub', content: <GitHubReport github={github} timezone={timezone} /> }] : []),
        ...(tokens?.dated.length || github ? [{ id: 'insights', label: 'Insights', content: <Insights metrics={metrics} query={query} /> }] : []),
        { id: 'embed', label: 'Cards', content: embed },
        ...(reports.length ? [{ id: 'wrapped', label: 'Wrapped', content: <DeveloperWrapped reports={reports} login={person.login} origin={origin} area={mode} /> }] : []),
      ]} />
    </Layout>
  );
}

export const profile: PageModule<ProfileProps> = {
  async load({ url, viewer, deps, params }) {
    const login = params.login ?? '';
    if (!LOGIN.test(login)) return { notFound: true };
    const key = profilePageKey(url.origin, login);
    const kept = viewer ? null : await publicCopy(key, deps);
    let page: Shown;
    if (kept) {
      page = (await kept.json()) as Shown;
    } else {
      const user = await publicProfile(login, deps);
      if (!user) return { notFound: true };
      page = await shown(user, deps);
      if (!viewer && hasData(page.metrics) && deps.cache) keepPublicData(key, page, deps);
    }
    return { props: { ...page, origin: url.origin, viewer, search: url.search, mode: 'public' } };
  },
  View: ProfileView,
  notFound: 'This profile is private or does not exist.',
};

export const preview: PageModule<ProfileProps> = {
  async load({ viewer, deps, url }) {
    if (!viewer) return { redirect: '/login' };
    const page = await shown(viewer, deps);
    const total = page.metrics.tokens?.total ?? 0;
    const projection = !viewer.is_public && total > 0 ? await projectedPosition(deps.db, total) : null;
    return { props: { ...page, projection, origin: url.origin, viewer, search: url.search, mode: 'preview' } };
  },
  View: ProfileView,
};

export const demo: PageModule<ProfileProps> = {
  async load({ url, viewer, deps }) {
    return { props: { metrics: sampleReport(deps.now()), avatar: null, since: null, origin: url.origin, viewer, search: url.search, mode: 'demo' } };
  },
  View: ProfileView,
};
