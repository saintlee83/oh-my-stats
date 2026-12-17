import { commas, compact, providerName } from '../format.ts';
import type { Metrics } from '../metrics.ts';
import { MONTHS } from '../time.ts';
import { hasModelName } from '../series.ts';
import { BOLD, fitted, surface, text, type Theme } from './svg.ts';

export interface WrappedField {
  key: string;
  label: string;
  value: string;
  hours?: number[];
}

export interface Recap {
  year: number;
  cutoff: string;
  period: string;
  fields: WrappedField[];
}

const most = (rows: [string, number][]) =>
  rows.filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0];

/** Use calendar-year aggregates only. Older snapshots have no dated languages or commit hours. */
export function recaps({ tokens, github, generatedDate, timezone }: Metrics): Recap[] {
  const current = Number(generatedDate.slice(0, 4));
  const years = new Set([...(tokens?.years ?? []), ...(github?.years ?? [])].map(row => row.year));
  const reports: Recap[] = [];
  for (const year of [...years].filter(year => Number.isInteger(year) && year >= 1000 && year <= current).sort((a, b) => b - a)) {
    const ai = tokens?.years.find(row => row.year === year);
    const git = github?.years.find(row => row.year === year);
    const activity = github?.activity;
    const details = activity?.years.find(row => row.year === year);
    const end = year === current ? generatedDate : `${year}-12-31`;
    const cutoff = !ai && activity && activity.through < end ? activity.through : end;
    const fields: WrappedField[] = [];
    const add = (key: string, label: string, value: string | undefined) => {
      if (value) fields.push({ key, label, value });
    };
    if (ai && tokens) {
      add('tokens', 'Dated AI tokens', compact(ai.total));
      add('days', 'Active AI days', commas(ai.activeDays));
      const tool = most(Object.entries(ai.byTool));
      add('tool', 'Favorite tool by tokens', tool && providerName(tool));
      const models = new Map<string, number>();
      for (const { model, total } of ai.models) if (hasModelName(model)) models.set(model, (models.get(model) ?? 0) + total);
      add('model', 'Favorite logged model', most([...models]));
      const months = new Map<string, number>();
      for (const day of tokens.dated) {
        if (!day.date.startsWith(`${year}-`) || day.date > cutoff) continue;
        const key = day.date.slice(5, 7);
        months.set(key, (months.get(key) ?? 0) + day.total);
      }
      add('month', 'Busiest month by AI tokens', MONTHS[Number(most([...months])) - 1]);
      add('streak', 'Longest AI streak', `${commas(ai.bestStreak)} ${ai.bestStreak === 1 ? 'day' : 'days'}`);
      if (ai.messages) add('responses', 'Logged responses', commas(ai.messages));
    }
    if (git) {
      add('contributions', 'GitHub contributions', commas(git.calendar));
      add('commits', 'Commits', commas(git.commits));
      add('pulls', 'Pull requests', commas(git.pulls));
      add('reviews', 'Reviews', commas(git.reviews));
      const grid = github?.yearGrid.find(row => row.year === year);
      if (grid) {
        const max = Math.max(0, ...grid.months.slice(0, Number(cutoff.slice(5, 7))));
        if (max) add('github-month', 'Busiest month by GitHub events', MONTHS[grid.months.indexOf(max)]);
      }
      if (details) {
        add('languages', 'Top languages by lines added', details.languages.slice(0, 3).map(row => row.name).join(' · '));
        if (details.bestStreak) add('github-streak', 'Longest GitHub streak', `${commas(details.bestStreak)} ${details.bestStreak === 1 ? 'day' : 'days'}`);
        const peak = Math.max(...details.hours);
        if (peak > 0) {
          const hour = details.hours.indexOf(peak);
          const at = (h: number) => `${String(h % 24).padStart(2, '0')}:00`;
          fields.push({ key: 'hours', label: 'Peak coding hour by commits', value: `${at(hour)} – ${at(hour + 1)}`, hours: details.hours });
        }
      }
    }
    if (!fields.length) continue;
    const label = cutoff.endsWith('-12-31') ? 'Full year' : 'Year to date';
    const githubSpan = git && activity && (activity.through < cutoff || activity.timezone !== timezone)
      ? ` · GitHub through ${activity.through < cutoff ? activity.through : cutoff} (${activity.timezone})` : '';
    reports.push({ year, cutoff, period: `${label} · ${year}-01-01 – ${cutoff} · ${timezone}${githubSpan}`, fields });
  }
  return reports;
}

/** Filter before building text, descriptions or geometry. No hidden metrics ride in the download. */
export function renderWrapped(login: string, recap: Recap, include: string[], theme: Theme) {
  const selected = recap.fields.filter(row => include.includes(row.key));
  const title = `Developer Wrapped · ${recap.year}`;
  const description = [`@${login}`, recap.period, ...selected.map(row => `${row.label} · ${row.value}`)].join('. ');
  const rhythm = selected.find(field => field.hours);
  const tiles = selected.filter(field => !field.hours);
  const width = 768;
  const rows = Math.ceil(tiles.length / 2);
  const height = 200 + rows * 102 + (rhythm ? 130 : 0);
  let body = fitted(36, 42, `@${login}`, 500, 16 * BOLD, 'tile-text');
  body += text(36, 93, title, 'wrapped-title');
  body += fitted(36, 124, recap.period, width - 72, 14, 'label');
  for (let i = 0; i < 32; i++) {
    const x = width - 36 - 8 * 15 + (i % 8) * 15;
    const y = 36 + Math.floor(i / 8) * 15;
    body += `<rect x="${x}" y="${y}" width="12" height="12" rx="3" fill="var(--h${(i * 7 + Math.floor(i / 8)) % 6})"/>`;
  }
  tiles.forEach(({ label, value }, i) => {
    const x = i % 2 ? 392 : 36;
    const y = 150 + Math.floor(i / 2) * 102;
    const span = i % 2 === 0 && i === tiles.length - 1 ? width - 72 : 340;
    body += `<rect x="${x}" y="${y}" width="${span}" height="88" rx="12" fill="var(--h0)"/>`;
    body += `<rect x="${x + 18}" y="${y + 18}" width="9" height="9" rx="2" fill="var(--h${3 + i % 3})"/>`;
    body += text(x + 34, y + 28, label, 'wrapped-label');
    body += fitted(x + 18, y + 63, value, span - 36, 25 * BOLD, 'wrapped-stat');
  });
  if (rhythm?.hours) {
    const y = 150 + rows * 102;
    const peak = Math.max(1, ...rhythm.hours);
    body += `<rect x="36" y="${y}" width="696" height="116" rx="12" fill="var(--h0)"/>`;
    body += text(54, y + 38, rhythm.label, 'wrapped-label') + text(54, y + 76, rhythm.value, 'wrapped-stat');
    rhythm.hours.forEach((count, hour) => {
      const x = 312 + hour * 17;
      const h = count ? Math.max(3, 58 * count / peak) : 1;
      body += `<rect x="${x}" y="${y + 79 - h}" width="13" height="${h}" rx="2" fill="var(--${count === peak ? 'h5' : count ? 'h3' : 'grid'})"/>`;
      if (hour % 6 === 0 || hour === 23) body += text(x + 6, y + 99, String(hour).padStart(2, '0'), 'label', 'middle');
    });
  }
  body += text(36, height - 26, 'oh-my-stats', 'h1');
  body += text(width - 36, height - 26, 'Reported activity', 'note', 'end');
  return surface(theme, title, description, width, height, body, `
    .wrapped-title { font-size: 38px; font-weight: 700; }
    .wrapped-label { font-size: 14px; fill: var(--ink2); }
    .wrapped-stat { font-size: 25px; font-weight: 650; }
  `);
}
