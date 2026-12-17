import type { ComponentKey } from './render/svg.ts';
import type { Theme } from './render/themes.ts';

export type Preset = 'Compact' | 'Standard' | 'Full';
export type ImageArea = 'public' | 'preview' | 'demo';
export type CardPart = { key: ComponentKey; label: string };

export function presetParts(preset: Preset, parts: CardPart[]) {
  const available = parts.map(part => part.key);
  if (preset === 'Full') return available.filter(key => key !== 'year');
  if (preset === 'Compact') return available.slice(0, 1);
  return available.filter(key => ['profile', 'weekly', 'contributions', 'recap'].includes(key));
}

export function selectionPath(area: ImageArea, login: string, theme: Theme, keys: string[], year?: number) {
  const base = area === 'public' ? `/u/${encodeURIComponent(login)}` : area === 'preview' ? '/me' : '/demo';
  const image = year ? `wrapped.svg?year=${year}&include=` : 'readme.svg?parts=';
  return `${base}/${image}${keys.join(',')}&theme=${theme}`;
}

/** Both formats link to the profile, even when the image is a single small part. */
export function embedMarkup(profile: string, image: string, alt: string) {
  const html = (s: string) => s.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return {
    markdown: `[![${alt.replace(/[\\[\]]/g, '\\$&')}](${image})](${profile})`,
    html: `<a href="${html(profile)}"><img src="${html(image)}" alt="${html(alt)}"></a>`,
  };
}
