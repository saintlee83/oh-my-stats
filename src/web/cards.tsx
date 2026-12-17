'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { embedMarkup, presetParts, selectionPath, type CardPart, type ImageArea, type Preset } from '../shared/embed.ts';
import type { ComponentKey } from '../shared/render/svg.ts';
import { DEFAULT_THEME, THEME_LABELS, THEME_NAMES, type Theme } from '../shared/render/themes.ts';
import type { Recap } from '../shared/render/wrapped.ts';
import { CopyButton } from './copy.tsx';

interface ImageProps {
  login: string;
  origin: string;
  area: ImageArea;
}

type Choice = { key: string; label: string };

/** Leave room to see the image on a phone before expanding the long list. */
function Selections({ label, count, children }: { label: string; count: number; children: ReactNode }) {
  const list = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (list.current && window.matchMedia('(max-width: 760px)').matches) list.current.open = false;
  }, []);
  return (
    <details className="component-choices" open ref={list}>
      <summary>{label} · {count} selected</summary>
      {children}
    </details>
  );
}

/** Rasterize the exact SVG shown, locally. A private export never goes to an image service. */
async function downloadPng(source: string, name: string) {
  const image = new Image();
  image.src = source;
  await image.decode();
  const canvas = document.createElement('canvas');
  const scale = Math.min(2, 8192 / Math.max(image.naturalWidth, image.naturalHeight));
  canvas.width = Math.round(image.naturalWidth * scale);
  canvas.height = Math.round(image.naturalHeight * scale);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas unavailable');
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('PNG unavailable');
  const link = document.createElement('a');
  link.download = name;
  link.href = URL.createObjectURL(blob);
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function ExportPreview({ login, origin, area, items, year, controls }: ImageProps & { items: Choice[]; year?: number; controls: ReactNode }) {
  const [theme, setTheme] = useState<Theme>(DEFAULT_THEME);
  const [mode, setMode] = useState<'light' | 'dark'>('light');
  const [message, setMessage] = useState('');
  const [badImage, setBadImage] = useState('');
  const path = selectionPath(area, login, theme, items.map(row => row.key), year);
  const source = `${path}&mode=${mode}`;
  const filename = `oh-my-stats-${login}-${year ?? 'readme'}`;
  const alt = `${year ? `Developer Wrapped ${year}` : 'Developer stats'} for @${login} · ${items.map(row => row.label).join(', ')}`;
  const published = area === 'public';
  const code = published ? embedMarkup(`${origin}/u/${encodeURIComponent(login)}`, origin + path, alt) : null;
  async function save() {
    setMessage('Preparing PNG…');
    try {
      await downloadPng(source, filename + '.png');
      setMessage('PNG download started.');
    } catch {
      setMessage('PNG export failed. Try downloading the SVG.');
    }
  }
  return (
    <div className="builder">
      <div className="builder-controls">
        {controls}
        <label>Theme
          <select value={theme} onChange={event => setTheme(event.target.value as Theme)}>
            {THEME_NAMES.map(key => <option key={key} value={key}>{THEME_LABELS[key]}</option>)}
          </select>
        </label>
        <fieldset>
          <legend>Preview background</legend>
          <div className="actions">
            {(['light', 'dark'] as const).map(value => (
              <button key={value} type="button" aria-pressed={value === mode} onClick={() => setMode(value)}>
                {value === 'light' ? 'Light' : 'Dark'}
              </button>
            ))}
          </div>
        </fieldset>
      </div>
      <div className="builder-output">
        {!published ? <p className="muted">{area === 'demo' ? 'Sample data · Try the controls or download an example.' : 'Private preview · Downloads stay local. Publishing is separate. Public embed links are disabled here.'}</p> : null}
        {items.length ? (
          <>
            <div className="card-image" data-mode={mode} tabIndex={0} role="region" aria-label="Image preview">
              <img src={source} loading="lazy" alt={alt} onError={() => setBadImage(source)} onLoad={() => setBadImage('')} />
            </div>
            {badImage === source ? <p role="alert">Could not load this image. Refresh the page and try again.</p> : null}
            <div className="actions">
              {code ? <CopyButton text={code.markdown} label="Copy Markdown" /> : null}
              <a className="button" download={filename + '.svg'} href={path}>Download SVG</a>
              <button type="button" onClick={save}>Download PNG</button>
            </div>
            <p role="status" className="muted">{message}</p>
            <p className="muted">The SVG follows the reader’s light or dark mode. The PNG uses the preview background.</p>
            {code ? (
              <>
                <details open>
                  <summary>Linked Markdown</summary>
                  <pre><code>{code.markdown}</code></pre>
                </details>
                <details>
                  <summary>HTML</summary>
                  <pre><code>{code.html}</code></pre>
                  <CopyButton text={code.html} label="Copy HTML" />
                </details>
              </>
            ) : null}
          </>
        ) : <p role="status">Select at least one item to preview or export.</p>}
      </div>
    </div>
  );
}

const PRESETS: Preset[] = ['Compact', 'Standard', 'Full'];

export function CardBuilder({ parts, ...props }: ImageProps & { parts: CardPart[] }) {
  const [selected, setSelected] = useState(() => presetParts('Standard', parts));
  const [status, setStatus] = useState('');
  const items = selected.map(key => parts.find(row => row.key === key)!);
  const move = (index: number, delta: number) => {
    const next = selected.slice();
    const [key] = next.splice(index, 1);
    next.splice(index + delta, 0, key);
    setSelected(next);
    setStatus(`${items[index].label} moved to position ${index + delta + 1}.`);
  };
  const toggle = (key: ComponentKey) => {
    setSelected(selected.includes(key) ? selected.filter(k => k !== key) : [...selected, key]);
    setStatus('');
  };
  const controls = (
    <>
      <fieldset>
        <legend>Preset</legend>
        <div className="actions">
          {PRESETS.map(name => {
            const keys = presetParts(name, parts);
            return <button key={name} type="button" aria-pressed={selected.join() === keys.join()} onClick={() => { setSelected(keys); setStatus(''); }}>{name}</button>;
          })}
        </div>
      </fieldset>
      <Selections label="Choose and reorder" count={selected.length}>
        <ul className="component-list">
          {[...items, ...parts.filter(row => !selected.includes(row.key))].map(({ key, label }, i) => (
            <li key={key}>
              <label><input type="checkbox" checked={selected.includes(key)} onChange={() => toggle(key)} />{label}</label>
              {selected.includes(key) ? (
                <div>
                  <button type="button" aria-label={`Move ${label} up`} disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
                  <button type="button" aria-label={`Move ${label} down`} disabled={i === items.length - 1} onClick={() => move(i, 1)}>↓</button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
        <span className="sr" role="status">{status}</span>
      </Selections>
    </>
  );
  return <ExportPreview {...props} items={items} controls={controls} />;
}

export function DeveloperWrapped({ reports, ...props }: ImageProps & { reports: Recap[] }) {
  const [year, setYear] = useState(reports[0].year);
  const [excluded, setExcluded] = useState<string[]>([]);
  const report = reports.find(r => r.year === year) ?? reports[0];
  const items = report.fields.filter(row => !excluded.includes(row.key));
  return (
    <section className="panel">
      <h2>Developer Wrapped</h2>
      <p>{report.period}</p>
      <ExportPreview {...props} year={report.year} items={items} controls={
        <>
          <label>Year
            <select value={report.year} onChange={e => setYear(Number(e.target.value))}>
              {reports.map(r => <option key={r.year} value={r.year}>{r.year}</option>)}
            </select>
          </label>
          <Selections label="Include in the image" count={items.length}>
            <ul className="component-list">
              {report.fields.map(({ key, label }) => (
                <li key={key}>
                  <label><input type="checkbox" checked={!excluded.includes(key)} onChange={() => setExcluded(excluded.includes(key) ? excluded.filter(k => k !== key) : [...excluded, key])} />{label}</label>
                </li>
              ))}
            </ul>
          </Selections>
        </>
      } />
      <p className="muted">Only dated activity for this year is included. Peak coding hour is the hour of day with the most commits. Languages use lines added in dated commits. Older GitHub snapshots may lack these figures. Removing a metric affects this export only.</p>
    </section>
  );
}
