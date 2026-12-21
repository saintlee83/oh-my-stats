import { Command, Installer } from './copy.tsx';
import type { CSSProperties } from 'react';
import { commas, compact, money, providerName, shareOf } from '../shared/format.ts';
import { AVATARS, GITHUB_MARK, HOSTED_ORIGIN, type ProfileRows } from '../server/pages.ts';
import { PROVIDER_ICONS } from '../server/provider-icons.ts';
import type { Standing } from '../server/rankings.ts';

/** Pieces several pages share. React escapes every value, so nothing here escapes by hand. */

/** A GitHub avatar at twice the size it's drawn, for sharp screens. The page may load images from nowhere else. */
export function Avatar({ url, size }: { url: string | null; size: number }) {
  if (!url) return null;
  try {
    const sized = new URL(url);
    if (sized.protocol !== 'https:' || sized.origin !== AVATARS) return null;
    sized.searchParams.set('s', String(size * 2));
    return <img src={sized.toString()} alt="" width={size} height={size} />;
  } catch {
    return null;
  }
}

/** The ID a mark is drawn under: a provider ID that someone made up gets the mark for any other tool. */
export const iconId = (id: string) => (PROVIDER_ICONS.has(id) ? id : 'other');

/**
 * A tool's mark, by reference to the drawing `Layout` puts on the page once. The page must
 * name every tool it marks in `Layout`'s `icons`. The reference is written out as markup, the
 * same as the server's other pages write it.
 */
export function ProviderIcon({ id }: { id: string }) {
  return <svg className="provider-icon" aria-hidden="true" dangerouslySetInnerHTML={{ __html: `<use href="#provider-${iconId(id)}"/>` }} />;
}

/** A tool's mark, then its name. The mark is decoration: the name says the same to a screen reader. */
export function ProviderLabel({ id }: { id: string }) {
  return (
    <>
      <ProviderIcon id={id} />
      {providerName(id)}
    </>
  );
}

const GITHUB_PATHS = GITHUB_MARK.replace(/^<svg[^>]*>|<\/svg>$/g, '');

export function GitHubMark() {
  return <svg viewBox="0 0 16 16" aria-hidden="true" dangerouslySetInnerHTML={{ __html: GITHUB_PATHS }} />;
}

/** Ohmi greets visitors above the report and smiles in the sample profile. */
export function Ohmi({ avatar = false }: { avatar?: boolean }) {
  const head = '/ohmi/ohmi-modern-head.svg';
  if (avatar) return <img className="ohmi-avatar" src={`${head}#done`} width={64} height={64} alt="" />;
  return (
    <div className="ohmi-greeting">
      <span>Hi, I’m <strong>Ohmi!</strong></span>
      <img src={head} width={60} height={60} alt="" />
    </div>
  );
}

/**
 * A number in a table: the short figure to scan, and the exact one beneath it when they differ.
 * A phone has room for one column of numbers, so `narrow` is what it shows beneath instead:
 * the figure of a column it leaves out.
 */
export function Figure({ short, exact = short, narrow = '' }: { short: string; exact?: string; narrow?: string }) {
  return (
    <>
      <strong>{short}</strong>
      {narrow ? <small className="narrow">{narrow}</small> : null}
      {short === exact ? null : <small>{exact}</small>}
    </>
  );
}

/** A cost as its short figure and its exact one. Under a cent, the amount itself would read as nothing. */
export const costFigures = (cost: number): [short: string, exact: string] =>
  cost < 0.005 ? ['<$0.01', '<$0.01'] : [money(cost), `$${cost.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`];

/** A share of the leader, as the width of a row's bar. */
export const share = (fraction: number): CSSProperties => ({ '--share': `${(100 * fraction).toFixed(1)}%` }) as CSSProperties;

type StandingRow = Standing & { name?: string | null; cost?: number; tool?: string };

/**
 * A ranked list. Totals span orders of magnitude, so each row has the short figure to
 * scan, the exact one beneath it, and a bar comparing it with the leader. Rows with a `tool`
 * are marked, so their page names those tools in `Layout`'s `icons`.
 */
export function Standings({ rows, column, tokenColumn, profiles = null }: { rows: StandingRow[]; column: string; tokenColumn: string; profiles?: ProfileRows | null }) {
  if (!rows.length) return <p>No token usage for this period.</p>;
  const byCost = profiles?.cost !== undefined;
  const score = (row: StandingRow) => (byCost ? row.cost ?? 0 : row.tokens);
  const most = score(rows[0]);
  return (
    <div className="table">
      <table className="standings">
        <thead>
          <tr>
            {profiles?.single ? null : <th className="rank">Rank</th>}
            <th>{column}</th>
            <td className="meter" aria-hidden="true"></td>
            {byCost ? (
              <>
                <th className="num">{profiles?.cost}</th>
                <th className="num wide">{tokenColumn}</th>
              </>
            ) : (
              <th className="num">{tokenColumn}</th>
            )}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => {
            const mine = profiles?.viewer?.toLowerCase() === row.label.toLowerCase();
            const login = encodeURIComponent(row.label);
            const handle = `@${row.label}`;
            const coverage = profiles?.coverage?.[index];
            const partial = coverage && (coverage.priced < coverage.logged || (coverage.reported !== null && coverage.logged < coverage.reported));
            const cost = byCost ? costFigures(row.cost ?? 0).map(value =>
              partial ? `≥${value === '<$0.01' ? '$' + row.cost : value}` : value) : [];
            return (
              <tr key={index} className={mine ? 'me' : undefined}>
                {profiles?.single ? null : <td className="rank">
                  <span className="place" data-place={profiles && row.rank <= 3 ? row.rank : undefined}>{row.rank}</span>
                </td>}
                <td className="who">
                  {profiles ? (
                    <>
                      <a href={`/u/${login}`}>
                        <img src={`${AVATARS}/${login}?s=56`} alt="" width={28} height={28} loading="lazy" />
                        {profiles.names && row.name ? (
                          <span>
                            <b>{row.name}</b>
                            <small>{handle}</small>
                          </span>
                        ) : (
                          handle
                        )}
                      </a>
                      {mine ? <span className="badge">You</span> : null}
                    </>
                  ) : row.tool ? (
                    <ProviderLabel id={row.tool} />
                  ) : (
                    row.label
                  )}
                </td>
                <td className="meter" aria-hidden="true">
                  {profiles?.single ? null : <span style={share(score(row) / most)}></span>}
                </td>
                {byCost ? (
                  <>
                    <td className="num">
                      <Figure short={cost[0]} exact={cost[1]} narrow={`${compact(row.tokens)} ${row.tokens === 1 ? 'token' : 'tokens'}`} />
                      {coverage ? (
                        <small className="coverage" title={`${commas(coverage.priced)} priced · ${commas(coverage.logged)} logged${coverage.reported === null ? '' : ` · ${commas(coverage.reported)} reported`}`}>
                          {coverage.reported === null ? 'Model logs only' : coverage.logged > coverage.reported ? 'Logs exceed reported total' : `${shareOf(coverage.logged / coverage.reported)} logged`}
                          <br />{shareOf(coverage.priced / coverage.logged)} of logs priced
                        </small>
                      ) : null}
                    </td>
                    <td className="num wide">
                      <Figure short={compact(row.tokens)} exact={commas(row.tokens)} />
                    </td>
                  </>
                ) : (
                  <td className="num">
                    <Figure short={compact(row.tokens)} exact={commas(row.tokens)} />
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function InstallCommands({ origin, github = true }: { origin: string; github?: boolean }) {
  const login = `oms login${origin === HOSTED_ORIGIN ? '' : ` --server ${origin}`}`;
  return (
    <div className="setup">
      <ol className="setup-list">
        <li><h3>Install oms</h3><Installer origin={origin} /></li>
        <li>
          <h3>Connect this machine</h3>
          <p>Approve the code with the GitHub account you use here. Sign-in registers this machine’s name, hashed ID, platform and agent version. Repository access is optional.</p>
          <Command text={login} />
        </li>
        <li><h3>Inspect the upload <small>Optional</small></h3><p>Check the next usage request, including totals and metadata, before sending it.</p><Command text="oms preview" /></li>
        <li>
          <h3>Sync once</h3>
          <p>Send usage now, then <a href="/me">open your dashboard</a>. Repeat on each computer. Your first sync keeps your new profile private.</p>
          <Command text="oms sync" />
        </li>
        <li>
          <h3>Automate updates <small>Optional</small></h3>
          <p>Read logs every 5 minutes and upload once a day by default. Run a manual sync for an immediate update.</p>
          <Command text="oms service install" />
        </li>
        {github ? <li><GitHubSetup /></li> : null}
      </ol>
      <aside className="upload-note">
        <h3>Your code and prompts stay on your machine.</h3>
        <p>Run <code>oms preview</code> to inspect usage totals and metadata before uploading.</p>
        <h3>Stored by this service</h3>
        <ul>
          <li>Token and response counts by date, tool and model, plus Codex’s account total.</li>
          <li>Machine name, hashed ID, platform, agent version, sync status and timezone.</li>
          <li>GitHub account details. Optional repository sync adds activity totals and public profile fields in a separate upload.</li>
        </ul>
        <h3>Visible to others</h3>
        <p>Publishing enables the public report, rankings and README images. Machine details stay private. Members of groups you join see your username and period totals even with a private profile.</p>
        <a href="/privacy">Read the sharing rules</a>
      </aside>
    </div>
  );
}

export function GitHubSetup() {
  return (
    <details className="github-setup">
      <summary>Add GitHub activity (optional)</summary>
      <p id="github-setup">
        <code>oms login</code> is enough for AI usage. Install <a href="https://cli.github.com/">GitHub CLI</a> on one computer for repository access.
      </p>
      <Command text="gh auth status" />
      <p>If signed out, sign in with the same account you used for oms.</p>
      <Command text="gh auth login" />
      <p>Collect available commits, pull requests, reviews and languages now and on future syncs. The repository token stays here.</p>
      <Command text="oms sync --github" />
      <p>Only if GitHub CLI reports missing scopes, refresh access and retry. <code>repo</code> grants read and write access. OMS reads activity. <code>read:org</code> reads organization and team membership.</p>
      <Command text="gh auth refresh -s repo,read:org" />
    </details>
  );
}
