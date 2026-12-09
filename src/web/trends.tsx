import type { CSSProperties } from 'react';
import { commas, compact, money, niceMax, percent, shareOf } from '../shared/format.ts';
import type { LoggedMonth, TokenMetrics } from '../shared/metrics.ts';
import { SERIES_COLORS, seriesOf } from '../shared/series.ts';
import { lastMonths, MONTHS, WEEKDAYS } from '../shared/time.ts';

/**
 * How usage changes from month to month, and how it falls across the week. The server draws
 * them: a bar's figures are its tooltip, and a screen reader reads them from a list instead.
 */

/**
 * One part of a bar. `place` keeps a name at the same height in every bar, and orders the key.
 * It also tells parts apart, since two machines can share a name.
 */
interface Part {
  name: string;
  /** A CSS color. */
  color: string;
  value: number;
  place: number;
}

interface Column {
  label: string;
  /** Everything the bar says, as a sentence. */
  detail: string;
  parts: Part[];
}

const seriesColor = (slot: number) => `var(--s${slot})`;

/** The color of a chart with a single series. */
const SINGLE = 'var(--meter)';

const monthName = (month: string) => `${MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

const tokensOf = (row: LoggedMonth['models'][number]) => row.input + row.output + row.cacheRead + row.cacheWrite;

/** Bars on one scale, each split from the baseline up, with a key when there is more than one name. */
function Columns({ columns, max, scale }: { columns: Column[]; max: number; scale: (value: number) => string }) {
  const keys = new Map<number, Part>();
  for (const { parts } of columns) for (const part of parts) if (!keys.has(part.place)) keys.set(part.place, part);
  return (
    <>
      <div className="plot-area" aria-hidden="true">
        <div className="plot-scale"><span>{scale(max)}</span><span>{scale(max / 2)}</span><span>{scale(0)}</span></div>
        <div className="plot">
          <div className="plot-slots">
            {columns.map(({ label, detail, parts }) => {
              const whole = sum(parts.map((part) => part.value));
              return (
                <span key={label} className="plot-slot" title={detail}>
                  {whole > 0 ? (
                    <i className="plot-bar" style={{ height: `${Math.min(100, (100 * whole) / max).toFixed(2)}%` }}>
                      {parts.map((part) => <b key={part.place} style={{ flexGrow: ((100 * part.value) / whole).toFixed(2), background: part.color }}></b>)}
                    </i>
                  ) : null}
                </span>
              );
            })}
          </div>
        </div>
      </div>
      <div className="plot-labels" aria-hidden="true">{columns.map(({ label }) => <span key={label}>{label}</span>)}</div>
      {keys.size > 1 ? (
        <div className="plot-keys" aria-hidden="true">
          <ul>{[...keys.values()].sort((a, b) => a.place - b.place).map(({ name, color, place }) => <li key={place}><i style={{ background: color }}></i>{name}</li>)}</ul>
        </div>
      ) : null}
      <ul className="sr">{columns.map(({ label, detail }) => <li key={label}>{detail}</li>)}</ul>
    </>
  );
}

/** Up to the last 12 months, from the first with usage. */
function monthsOf(tokens: TokenMetrics, first: string | undefined): string[] {
  const today = tokens.daily.at(-1)!.date;
  return first ? lastMonths(today.slice(0, 7), 12).filter((month) => month >= first) : [];
}

export function TrendPanels({ tokens }: { tokens: TokenMetrics }) {
  const months = monthsOf(tokens, [tokens.firstDay?.slice(0, 7), tokens.logged[0]?.month].filter((month) => month !== undefined).sort()[0]);
  const logged = new Map(tokens.logged.map(({ month, models }) => [month, models]));
  const known = new Map(seriesOf(tokens).models.map((item, place) => [item.key, { ...item, place }]));

  /** Models as parts of a bar: each with a color of its own, then the rest as one gray part on top. */
  const modelParts = (values: [model: string, value: number][]): Part[] => {
    const parts: Part[] = [];
    let rest = 0;
    for (const [model, value] of values) {
      const found = known.get(model);
      if (found?.slot) parts.push({ name: found.label, color: seriesColor(found.slot), value, place: found.place });
      else rest += value;
    }
    if (rest > 0) parts.push({ name: 'Other models', color: seriesColor(0), value: rest, place: Infinity });
    return parts.filter((part) => part.value > 0).sort((a, b) => a.place - b.place);
  };

  const shares: Column[] = months.map((month) => {
    const rows = logged.get(month) ?? [];
    const whole = sum(rows.map(tokensOf));
    const parts = whole ? modelParts(rows.map((row) => [row.model, tokensOf(row) / whole])) : [];
    return {
      label: MONTHS[Number(month.slice(5, 7)) - 1],
      detail: whole ? `${monthName(month)}: ${compact(whole)} tokens with a model named. ${parts.map((part) => `${part.name} ${shareOf(part.value)}`).join(', ')}.` : `${monthName(month)}: no logged responses.`,
      parts,
    };
  });

  const costs: Column[] = months.map((month) => {
    const rows = (logged.get(month) ?? []).filter((row) => row.cost);
    const parts = modelParts(rows.map((row) => [row.model, row.cost!]));
    const whole = sum(parts.map((part) => part.value));
    return {
      label: MONTHS[Number(month.slice(5, 7)) - 1],
      detail: whole ? `${monthName(month)}: ${money(whole)} at list price. ${parts.map((part) => `${part.name} ${money(part.value)}`).join(', ')}.` : `${monthName(month)}: no usage with a known price.`,
      parts,
    };
  });
  const costMax = niceMax(Math.max(0, ...costs.map(({ parts }) => sum(parts.map((part) => part.value)))));

  const caches: Column[] = months.map((month) => {
    const rows = logged.get(month) ?? [];
    const input = sum(rows.map((row) => row.input + row.cacheRead + row.cacheWrite));
    const share = input ? sum(rows.map((row) => row.cacheRead)) / input : 0;
    return {
      label: MONTHS[Number(month.slice(5, 7)) - 1],
      detail: input ? `${monthName(month)}: ${percent(share)} of ${compact(input)} input tokens read from cache.` : `${monthName(month)}: no logged responses.`,
      parts: [{ name: 'Cache reads', color: SINGLE, value: share, place: 0 }],
    };
  });

  // Over every logged response, not only the months shown.
  const perModel = new Map<string, { tokens: number; responses: number }>();
  for (const { models } of tokens.logged) {
    for (const row of models) {
      const entry = perModel.get(row.model) ?? { tokens: 0, responses: 0 };
      entry.tokens += tokensOf(row);
      entry.responses += row.responses;
      perModel.set(row.model, entry);
    }
  }
  const perResponse = [...perModel]
    .filter(([, entry]) => entry.responses > 0)
    .map(([model, entry]) => ({ model, value: entry.tokens / entry.responses, responses: entry.responses }))
    .sort((a, b) => b.value - a.value || a.model.localeCompare(b.model));

  const week = WEEKDAYS.map(() => ({ total: 0, days: 0 }));
  for (const { date, total } of tokens.dated) {
    const day = week[(new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7];
    day.total += total;
    day.days += 1;
  }
  const dated = sum(week.map((day) => day.total));
  const weekdays: Column[] = WEEKDAYS.map((label, index) => ({
    label,
    detail: `${label}: ${compact(week[index].total)} tokens, ${shareOf(dated ? week[index].total / dated : 0)} of dated tokens, on ${commas(week[index].days)} active ${week[index].days === 1 ? 'day' : 'days'}.`,
    parts: [{ name: 'Tokens', color: SINGLE, value: week[index].total, place: 0 }],
  }));

  const hasLogs = shares.some(({ parts }) => parts.length);
  return (
    <div className="activity-panels trends">
      {hasLogs ? (
        <section className="panel">
          <h2>Models by month</h2>
          <p className="muted">Each month’s share of the tokens logged responses name a model for, over the last 12 months.</p>
          <Columns columns={shares} max={1} scale={(value) => percent(value, 0)} />
        </section>
      ) : null}
      {costs.some(({ parts }) => parts.length) ? (
        <section className="panel">
          <h2>Cost by month</h2>
          <p className="muted">At API list price, for logged responses of models with a known price: a yardstick, not a bill.</p>
          <Columns columns={costs} max={costMax} scale={(value) => (value ? money(value) : '$0')} />
        </section>
      ) : null}
      {hasLogs ? (
        <section className="panel">
          <h2>Cache reads by month</h2>
          <p className="muted">Share of input tokens read from cache, which costs less than sending the same context again.</p>
          <Columns columns={caches} max={1} scale={(value) => percent(value, 0)} />
        </section>
      ) : null}
      {dated ? (
        <section className="panel">
          <h2>Tokens by day of the week</h2>
          <p className="muted">Every dated day so far, in the profile’s own time zone.</p>
          <Columns columns={weekdays} max={niceMax(Math.max(...week.map((day) => day.total)))} scale={compact} />
        </section>
      ) : null}
      {perResponse.length ? (
        <section className="panel">
          <h2>Tokens per response</h2>
          <p className="muted">By model, over every logged response. A response counts the context it reads from cache, so long sessions raise it.</p>
          <table className="shares per-response">
            <thead className="sr"><tr><th>Model</th><th aria-hidden="true"></th><th>Tokens per response</th></tr></thead>
            <tbody>
              {perResponse.map(({ model, value, responses }) => {
                const found = known.get(model);
                const color = seriesColor(found?.slot ?? 0);
                return (
                  <tr key={model}>
                    <td><i style={{ background: color }}></i>{found?.label ?? model}</td>
                    <td className="meter" aria-hidden="true"><span style={{ '--share': `${((100 * value) / perResponse[0].value).toFixed(1)}%`, background: color } as CSSProperties}></span></td>
                    <td className="num" title={`${commas(Math.round(value))} tokens per response, over ${commas(responses)} ${responses === 1 ? 'response' : 'responses'}`}>{compact(value)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      ) : null}
    </div>
  );
}

/** Each month's dated tokens by machine, for the dashboard: machine names are for their owner. */
export function MachineMonths({ tokens, names }: { tokens: TokenMetrics; names: Map<string, string> }) {
  const machines = tokens.machines.filter(({ monthly }) => monthly.length);
  const months = monthsOf(tokens, machines.flatMap(({ monthly }) => monthly.map(({ month }) => month)).sort()[0]);
  if (!months.length) return null;
  const columns: Column[] = months.map((month) => {
    const parts: Part[] = [];
    let rest = 0;
    // Most used first, so the first eight take the colors.
    machines.forEach(({ id, monthly }, place) => {
      const value = monthly.find((row) => row.month === month)?.total ?? 0;
      if (value && place < SERIES_COLORS) parts.push({ name: names.get(id) ?? 'Removed machine', color: seriesColor(place + 1), value, place });
      else rest += value;
    });
    if (rest) parts.push({ name: 'Other machines', color: seriesColor(0), value: rest, place: Infinity });
    const whole = sum(parts.map((part) => part.value));
    return {
      label: MONTHS[Number(month.slice(5, 7)) - 1],
      detail: whole ? `${monthName(month)}: ${compact(whole)} tokens. ${parts.map((part) => `${part.name} ${compact(part.value)}`).join(', ')}.` : `${monthName(month)}: no usage.`,
      parts,
    };
  });
  return (
    <section className="panel">
      <h2>Machines by month</h2>
      <p className="muted">The dated tokens each machine counted, over the last 12 months. Account usage with no matching machine is left out.</p>
      <Columns columns={columns} max={niceMax(Math.max(...columns.map(({ parts }) => sum(parts.map((part) => part.value)))))} scale={compact} />
    </section>
  );
}
