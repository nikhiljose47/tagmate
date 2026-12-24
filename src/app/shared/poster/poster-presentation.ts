import { postSource, withoutWrittenSource } from '../utils/post-source.util';
import { Tag } from '../../core/models/tag.model';
import { POSTER_ASSET_INDEX } from './poster-asset-index.generated';
import { resolveSubject, SubjectMatch } from './poster-subjects';

/**
 * Graphic-poster body engine (visual-v2, subject-aware).
 * Pure, deterministic: same post id + same eligible data => same plan.
 * Artwork follows the resolved subject (poster-subjects.ts); with no confident subject the
 * poster is typographic. Structure per layout lives in poster-body.component.scss.
 * Assets are local files under /media/assets/todbook-art (public/), never user input.
 */

export const POSTER_ENGINE_ENABLED = true; // flip to false to restore the legacy gradient/emoji body
export const POSTER_ART_BASE = 'media/assets/todbook-art/';
const VISUAL_VERSION = 'visual-v2';

export type FamilyId =
  | 'a01'
  | 'a02'
  | 'b01'
  | 'b02'
  | 'd01'
  | 'd02'
  | 'd03'
  | 'd04'
  | 'd05'
  | 'd06';
export type LayoutId =
  | 'a01-shape-corners'
  | 'a01-color-stage'
  | 'a01-geometric-grid'
  | 'a02-circle-editorial'
  | 'a02-cover-split'
  | 'a02-type-feature'
  | 'b01-duotone-cutout'
  | 'b01-layered-frames'
  | 'b01-object-collage'
  | 'b02-shared-table'
  | 'b02-character-story'
  | 'b02-market-vignette'
  | 'd01-optical-window'
  | 'd01-two-ink'
  | 'd01-vintage-print'
  | 'd02-paper-note'
  | 'd02-scrapbook-cluster'
  | 'd02-folded-poster'
  | 'd03-object-stage'
  | 'd03-floating-orbit'
  | 'd03-dimensional-type'
  | 'd04-modular-grid'
  | 'd04-diagonal-fields'
  | 'd04-type-rhythm'
  | 'd05-burst'
  | 'd05-speech'
  | 'd05-action-lines'
  | 'd06-single-ticket'
  | 'd06-stacked-tickets'
  | 'd06-stamp-edition';
export type ContentKind =
  | 'event'
  | 'deadline'
  | 'offer'
  | 'job'
  | 'notice'
  | 'alert'
  | 'poll'
  | 'service'
  | 'community'
  | 'general';

export interface Fact {
  kind: 'date' | 'time' | 'price' | 'deadline' | 'availability' | 'duration' | 'requirement';
  label: string;
  value: string;
}
export interface PrimaryAction {
  kind: 'detail';
  label: string;
}

export interface PostViewData {
  id: string;
  category: string;
  origin: 'user' | 'business' | 'ingested';
  title: string;
  summary?: string;
  facts: readonly Fact[];
  sourceLabel?: string;
  /** `ml` when the title is Malayalam, for shaping and line height. */
  lang?: 'ml';
  titleSize: 's' | 'm' | 'l';
  long: boolean;
}

/** back = shape behind the hero, hero = subject artwork, echo = second print of the hero, acc = related accent. */
export interface PosterArt {
  src: string;
  slot: 'back' | 'hero' | 'echo' | 'acc';
  kind: 'svg' | 'object' | 'photo';
}
export type Rhythm = 'compact' | 'medium' | 'hero';

export interface PostPresentation {
  layout: LayoutId;
  family: FamilyId;
  contentKind: ContentKind;
  paletteId: string;
  palette: Palette;
  rhythm: Rhythm;
  subject: SubjectMatch;
  art: readonly PosterArt[];
  hasHero: boolean;
  texture?: string;
  seed: number;
  primary?: PrimaryAction;
  view: PostViewData;
}

interface Palette {
  bg: string;
  fg: string;
  accent: string;
  panel: string;
  panelFg: string;
  ink: string;
}

// Contrast-checked pairs: fg on bg and panelFg on panel are >= 4.5:1.
const PALETTES: Record<FamilyId, Record<string, Palette>> = {
  a01: {
    field: {
      bg: '#17643f',
      fg: '#fff9df',
      accent: '#ff8fc7',
      panel: '#fff9df',
      panelFg: '#143d2a',
      ink: '#ffcf3f',
    },
    plum: {
      bg: '#4a2160',
      fg: '#fff4e6',
      accent: '#ffb23f',
      panel: '#fff4e6',
      panelFg: '#3b1a4d',
      ink: '#ff6f61',
    },
  },
  a02: {
    cream: {
      bg: '#f5f0e7',
      fg: '#18181b',
      accent: '#b8145f',
      panel: '#18181b',
      panelFg: '#f5f0e7',
      ink: '#18181b',
    },
    paper: {
      bg: '#fbf7ee',
      fg: '#111827',
      accent: '#c2185b',
      panel: '#111827',
      panelFg: '#fbf7ee',
      ink: '#374151',
    },
  },
  b01: {
    pink: {
      bg: '#ff4f9a',
      fg: '#1a1a1a',
      accent: '#ff7a1a',
      panel: '#fff7ea',
      panelFg: '#1a1a1a',
      ink: '#14532d',
    },
    orange: {
      bg: '#ff7a1a',
      fg: '#1a1a1a',
      accent: '#2f9e5b',
      panel: '#fff7ea',
      panelFg: '#1a1a1a',
      ink: '#ff4f9a',
    },
  },
  b02: {
    green: {
      bg: '#2f7d4f',
      fg: '#fffaf0',
      accent: '#ffb84d',
      panel: '#fffaf0',
      panelFg: '#1f3b2c',
      ink: '#ff7a59',
    },
    terracotta: {
      bg: '#b4532a',
      fg: '#fff8ee',
      accent: '#ffd166',
      panel: '#fff8ee',
      panelFg: '#4a1f0c',
      ink: '#2f7d4f',
    },
  },
  d01: {
    print: {
      bg: '#f4e4c3',
      fg: '#39231e',
      accent: '#a3362a',
      panel: '#fff6e3',
      panelFg: '#39231e',
      ink: '#1f4e79',
    },
    teal: {
      bg: '#efe2c8',
      fg: '#1d3331',
      accent: '#1f6f6b',
      panel: '#fff7e6',
      panelFg: '#1d3331',
      ink: '#c2452d',
    },
  },
  d02: {
    blue: {
      bg: '#2c5fd6',
      fg: '#ffffff',
      accent: '#ff6b9d',
      panel: '#fbf4e4',
      panelFg: '#1d1d1f',
      ink: '#ffcf3f',
    },
    tomato: {
      bg: '#e2483d',
      fg: '#ffffff',
      accent: '#2c5fd6',
      panel: '#fbf4e4',
      panelFg: '#1d1d1f',
      ink: '#ffcf3f',
    },
  },
  d03: {
    sun: {
      bg: '#ffda63',
      fg: '#29263b',
      accent: '#7b5cff',
      panel: '#29263b',
      panelFg: '#fff6d6',
      ink: '#ff5d8f',
    },
    mint: {
      bg: '#bff0dc',
      fg: '#1d2a3b',
      accent: '#ff7a59',
      panel: '#1d2a3b',
      panelFg: '#f0fff8',
      ink: '#5b6cff',
    },
  },
  d04: {
    swiss: {
      bg: '#ffffff',
      fg: '#111111',
      accent: '#e63323',
      panel: '#111111',
      panelFg: '#ffffff',
      ink: '#1d4ed8',
    },
    ochre: {
      bg: '#f7f4ec',
      fg: '#111111',
      accent: '#1d4ed8',
      panel: '#111111',
      panelFg: '#f7f4ec',
      ink: '#e8a317',
    },
  },
  d05: {
    night: {
      bg: '#122a52',
      fg: '#fff5d9',
      accent: '#ff2d8a',
      panel: '#fff5d9',
      panelFg: '#122a52',
      ink: '#ffe14d',
    },
    pop: {
      bg: '#ffe14d',
      fg: '#1a1033',
      accent: '#ff2d8a',
      panel: '#ffffff',
      panelFg: '#1a1033',
      ink: '#1e63ff',
    },
  },
  d06: {
    ochre: {
      bg: '#2e2a24',
      fg: '#fdf3dc',
      accent: '#e8a33d',
      panel: '#f6e3b4',
      panelFg: '#2e2118',
      ink: '#c75b2a',
    },
    rust: {
      bg: '#5b2a1e',
      fg: '#fdf0dc',
      accent: '#f0b54a',
      panel: '#f8e7c2',
      panelFg: '#2e1810',
      ink: '#2f5d62',
    },
  },
};

const a = (p: string) => POSTER_ART_BASE + (/\.(webp|svg|png)$/.test(p) ? p : p + '.svg');

interface LayoutDef {
  family: FamilyId;
  rhythm: Rhythm;
  /** Works without subject artwork; `neutral` is the geometry shown in its place. */
  bare?: true;
  neutral?: string;
  /** Typographic design: only used when there is no subject artwork. */
  typeOnly?: true;
  back?: string;
  echo?: true;
  /** Number of same-subject accents. */
  acc?: number;
  /** Fact/copy sit in half-width columns, so long text is not eligible. */
  columns?: true;
  needsDate?: true;
  /** Only for subjects whose hero artwork is a figure. */
  figure?: true;
  texture?: true;
}

/** 30 compositions; structure lives in poster-body.component.scss under `.pb--<layout>`. */
const LAYOUTS: Record<LayoutId, LayoutDef> = {
  'a01-shape-corners': {
    family: 'a01',
    rhythm: 'hero',
    bare: true,
    back: 'a01-geometric/soft-flower',
  },
  'a01-color-stage': { family: 'a01', rhythm: 'hero' },
  'a01-geometric-grid': {
    family: 'a01',
    rhythm: 'medium',
    bare: true,
    neutral: '@geo',
    columns: true,
  },
  'a02-circle-editorial': { family: 'a02', rhythm: 'hero', back: 'a02-editorial/ink-arrow' },
  'a02-cover-split': { family: 'a02', rhythm: 'hero', columns: true },
  'a02-type-feature': { family: 'a02', rhythm: 'compact', bare: true, typeOnly: true },
  'b01-duotone-cutout': { family: 'b01', rhythm: 'hero', texture: true },
  'b01-layered-frames': { family: 'b01', rhythm: 'hero', echo: true },
  'b01-object-collage': { family: 'b01', rhythm: 'hero', back: '@paper', acc: 1, texture: true },
  'b02-shared-table': { family: 'b02', rhythm: 'hero', acc: 1 },
  'b02-character-story': { family: 'b02', rhythm: 'hero', figure: true },
  'b02-market-vignette': { family: 'b02', rhythm: 'hero', acc: 1 },
  'd01-optical-window': { family: 'd01', rhythm: 'hero' },
  'd01-two-ink': {
    family: 'd01',
    rhythm: 'hero',
    echo: true,
    bare: true,
    columns: true,
    texture: true,
  },
  'd01-vintage-print': { family: 'd01', rhythm: 'medium', texture: true },
  'd02-paper-note': { family: 'd02', rhythm: 'medium', back: 'd02-paper/tape', texture: true },
  'd02-scrapbook-cluster': { family: 'd02', rhythm: 'hero', back: '@paper', acc: 1, texture: true },
  'd02-folded-poster': { family: 'd02', rhythm: 'hero', columns: true, texture: true },
  'd03-object-stage': { family: 'd03', rhythm: 'hero' },
  'd03-floating-orbit': { family: 'd03', rhythm: 'hero', acc: 2 },
  'd03-dimensional-type': { family: 'd03', rhythm: 'medium' },
  'd04-modular-grid': {
    family: 'd04',
    rhythm: 'medium',
    bare: true,
    neutral: 'd04-swiss/circle-modules',
    columns: true,
  },
  'd04-diagonal-fields': {
    family: 'd04',
    rhythm: 'medium',
    bare: true,
    neutral: 'd04-swiss/half-disc',
  },
  'd04-type-rhythm': { family: 'd04', rhythm: 'compact', bare: true, typeOnly: true },
  'd05-burst': { family: 'd05', rhythm: 'hero', back: 'd05-comic/explosion' },
  'd05-speech': { family: 'd05', rhythm: 'medium' },
  'd05-action-lines': { family: 'd05', rhythm: 'hero' },
  'd06-single-ticket': { family: 'd06', rhythm: 'medium', bare: true, needsDate: true },
  'd06-stacked-tickets': { family: 'd06', rhythm: 'medium', needsDate: true },
  'd06-stamp-edition': { family: 'd06', rhythm: 'medium', bare: true, needsDate: true },
};
const LAYOUT_IDS = Object.keys(LAYOUTS) as LayoutId[];
/** Always readable, no artwork needed: used when nothing in the category's families fits. */
const SAFE_LAYOUTS: LayoutId[] = ['a02-type-feature', 'd04-type-rhythm', 'd04-diagonal-fields'];

const ALL: FamilyId[] = ['a01', 'a02', 'b01', 'b02', 'd01', 'd02', 'd03', 'd04', 'd05', 'd06'];
/** Category -> eligible families (01 §5). */
const CATEGORY_FAMILIES: Record<string, FamilyId[]> = {
  dating: ['a02', 'd02'],
  game: ['a01', 'd05', 'd06'],
  job: ['a02', 'd04', 'd06'],
  around: ['a01', 'b01', 'b02', 'd02'],
  shop: ['a02', 'b01', 'd03', 'd06'],
  help: ['b02', 'd02', 'a02'],
  food: ['b01', 'b02', 'd03'],
  service: ['a02', 'd04', 'd06'],
  beauty: ['a02', 'b01', 'd02'],
  health: ['a02', 'd04'],
  fitness: ['a01', 'b02', 'd04'],
  learn: ['a01', 'a02', 'b02', 'd02'],
  auto: ['a02', 'd04', 'd06'],
  space: ['a02', 'b01', 'd04'],
  travel: ['a02', 'b01', 'd02'],
  event: ALL,
  notice: ['a02', 'd04', 'd06'],
  biz: ['a02', 'd04', 'b02'],
  alert: ['a02', 'd04'],
  poll: ['a01', 'b02', 'd05'],
  'hot-now': ['a01', 'a02', 'd05'],
  available: ['a02', 'd04', 'd06'],
};
const DEFAULT_FAMILIES: FamilyId[] = ['a01', 'a02', 'd01', 'd02', 'd04'];
/** Sensitive categories: calm typographic layouts only, no subject artwork. */
const RESTRAINED = new Set(['alert', 'health', 'notice', 'dating']);
const RESTRAINED_LAYOUTS: LayoutId[] = [
  'a02-type-feature',
  'd04-type-rhythm',
  'd04-modular-grid',
  'd04-diagonal-fields',
];

/** FNV-1a 32-bit unsigned. */
export function stableHash(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

const DATE_FMT = new Intl.DateTimeFormat('en-IN', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
});

/** Keeps "2:30 pm" on one line. */
const formatDate = (d: Date) => DATE_FMT.format(d).replace(/\s(?=[ap]\.?m)/i, '\u00a0');

function validDate(iso?: string): Date | undefined {
  if (!iso) return undefined;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

const HEADLINE_MAX = 90;

/**
 * Most posts have no separate title, only text. When its first line is a whole paragraph, the
 * headline is the opening phrase and the rest continues in the body: nothing is reworded or lost.
 */
function splitHeadline(line: string): [headline: string, rest: string] {
  if (line.length <= HEADLINE_MAX) return [line, ''];
  const opening = line.slice(0, HEADLINE_MAX);
  const breakAt = (pattern: RegExp) =>
    Math.max(-1, ...[...opening.matchAll(pattern)].map((m) => m.index + m[0].length));
  const sentence = breakAt(/[.!?।](?=\s)/g);
  const clause = breakAt(/[,;:](?=\s)|\s[–—-](?=\s)/g);
  const cut =
    sentence >= 20
      ? sentence
      : clause >= 25
        ? clause
        : opening.lastIndexOf(' ') >= 25
          ? opening.lastIndexOf(' ')
          : -1;
  return cut < 0 ? [line, ''] : [line.slice(0, cut).trim(), line.slice(cut).trim()];
}

export function normalizePost(post: Tag, id: string): PostViewData {
  const td = (
    post.templateData && typeof post.templateData === 'object' ? post.templateData : {}
  ) as Record<string, unknown>;
  const ingest =
    td['ingest'] && typeof td['ingest'] === 'object'
      ? (td['ingest'] as Record<string, unknown>)
      : undefined;
  const pres =
    td['presentation_v1'] && typeof td['presentation_v1'] === 'object'
      ? (td['presentation_v1'] as Record<string, unknown>)
      : undefined;

  const highlight = (post.highlight ?? '').trim();
  const lines = highlight.split(/\r?\n/);
  const stored = str(post.title);
  const [headline, rest] = stored ? [stored, ''] : splitHeadline(lines[0]?.trim() ?? '');
  const title = str(headline) ?? 'Untitled post';
  // Drop only an exact duplicated first line from the displayed body.
  const bodyLines = !stored || lines[0]?.trim() === title ? [rest, ...lines.slice(1)] : lines;
  const summary = str(pres?.['summary']) ?? str(bodyLines.join('\n'));

  const source = postSource(post);

  const facts: Fact[] = [];
  const start = validDate(post.eventStart);
  if (start) facts.push({ kind: 'date', label: 'When', value: formatDate(start) });
  const deadline = validDate(str(pres?.['deadlineAt']));
  if (deadline) facts.push({ kind: 'deadline', label: 'Apply by', value: formatDate(deadline) });
  const priceText =
    str(pres?.['priceText']) ??
    (typeof post.price === 'number' && post.price >= 0
      ? post.price === 0
        ? 'Free'
        : '₹' + post.price.toLocaleString('en-IN')
      : undefined);
  if (priceText) facts.push({ kind: 'price', label: 'Price', value: priceText });
  const avail = str(pres?.['availabilityText']) ?? str(post.availabilityNote);
  if (avail) facts.push({ kind: 'availability', label: 'Availability', value: avail });
  const dur = str(pres?.['durationText']);
  if (dur) facts.push({ kind: 'duration', label: 'Duration', value: dur });
  const req = str(pres?.['requirementText']);
  if (req) facts.push({ kind: 'requirement', label: 'Requirement', value: req });

  const longestWord = Math.max(...title.split(/\s+/).map((w) => w.length));
  const lang = /[\u0d00-\u0d7f]/.test(title) ? 'ml' : undefined;
  return {
    id,
    category: post.tag || 'general',
    origin: ingest ? 'ingested' : post.postType === 'business' ? 'business' : 'user',
    title,
    summary: source && summary ? str(withoutWrittenSource(summary)) : summary,
    facts,
    sourceLabel: source?.name,
    lang,
    titleSize:
      title.length > 48 || longestWord > 16
        ? 'l'
        : title.length > 24 || longestWord > 13 || lang
          ? 'm'
          : 's',
    long: (summary?.length ?? 0) + title.length > 260 || title.length > 80 || facts.length > 3,
  };
}

function contentKind(post: Tag, v: PostViewData): ContentKind {
  if (v.category === 'alert') return 'alert';
  if (v.category === 'poll' || post.pollOptions?.length) return 'poll';
  if (v.category === 'job') return 'job';
  if (v.category === 'notice') return 'notice';
  if (v.facts.some((f) => f.kind === 'deadline')) return 'deadline';
  if (post.eventStart || v.category === 'event') return 'event';
  if (v.facts.some((f) => f.kind === 'price') || v.category === 'shop') return 'offer';
  if (v.category === 'service' || v.category === 'biz') return 'service';
  if (['help', 'around', 'learn'].includes(v.category)) return 'community';
  return 'general';
}

const ACTION_LABELS: Record<ContentKind, string> = {
  event: 'View event',
  deadline: 'View details',
  offer: 'See offer',
  job: 'View job',
  notice: 'Read notice',
  alert: 'Read alert',
  poll: 'Answer poll',
  service: 'View service',
  community: 'Read more',
  general: 'Read more',
};

/** Layouts that crop artwork into a print or frame, so a photograph sits naturally in them. */
const FRAMED = new Set<LayoutId>([
  'a02-circle-editorial',
  'a02-cover-split',
  'b01-duotone-cutout',
  'b01-layered-frames',
  'b01-object-collage',
  'd02-paper-note',
  'd02-scrapbook-cluster',
  'd02-folded-poster',
]);
const ACCENT_ONLY = /\/(lotus|pencil|headphone)\.webp$/;
const FIGURE = /yoga-mat-pose/;
const artKind = (path: string): PosterArt['kind'] =>
  path.endsWith('.svg') ? 'svg' : path.includes('/photos/') ? 'photo' : 'object';

/** Approved artwork of this subject that suits the layout, best first. */
function heroesFor(layout: LayoutId, subjectArt: readonly string[]): string[] {
  const usable = subjectArt.filter((p) => !ACCENT_ONLY.test(p));
  if (LAYOUTS[layout].figure) return usable.filter((p) => FIGURE.test(p));
  if (!FRAMED.has(layout)) return usable.filter((p) => artKind(p) !== 'photo');
  const photos = usable.filter((p) => artKind(p) === 'photo');
  return photos.length ? photos : usable;
}

export function resolvePresentation(post: Tag, id: string): PostPresentation {
  const view = normalizePost(post, id);
  const kind = contentKind(post, view);
  const pres = post.templateData?.['presentation_v1'] as Record<string, unknown> | undefined;
  const subject = resolveSubject({
    title: view.title,
    summary: view.summary,
    category: view.category,
    subtype: post.postSubtype,
    metadataSubject: str(pres?.['subject']),
  });

  const restrained =
    RESTRAINED.has(view.category) ||
    subject.primary === 'civic.alert' ||
    subject.primary === 'health.general';
  // A stock photo beside something for sale would read as the actual item, so offers never get one.
  const subjectArt = restrained
    ? []
    : (POSTER_ASSET_INDEX.subjects[subject.primary] ?? []).filter(
        (p) => kind !== 'offer' || artKind(p) !== 'photo',
      );
  const hasDate = view.facts.some((f) => f.kind === 'date');
  const families = CATEGORY_FAMILIES[view.category] ?? DEFAULT_FAMILIES;
  const fits = (l: LayoutId) => {
    const def = LAYOUTS[l];
    if (def.needsDate && !hasDate) return false;
    if (def.columns && (view.long || view.facts.length > 2)) return false;
    return subjectArt.length ? !def.typeOnly && heroesFor(l, subjectArt).length > 0 : !!def.bare;
  };
  let eligible = restrained
    ? RESTRAINED_LAYOUTS.filter(fits)
    : LAYOUT_IDS.filter((l) => families.includes(LAYOUTS[l].family) && fits(l));
  // One lone match would make a whole category look identical; widen with the safe set.
  if (eligible.length < 2) eligible = [...new Set([...eligible, ...SAFE_LAYOUTS])];

  const key = (id || 'no-id') + '|' + VISUAL_VERSION;
  const pick = <T>(list: readonly T[], salt: string): T =>
    list[stableHash(key + '|' + salt) % list.length]!;
  const layout = id ? pick(eligible, 'layout') : 'a02-type-feature';
  const def = LAYOUTS[layout];
  const paletteId = pick(Object.keys(PALETTES[def.family]), 'palette');

  const art: PosterArt[] = [];
  const push = (path: string, slot: PosterArt['slot']) =>
    art.push({ src: a(path), slot, kind: artKind(path) });
  const fromPool = (ref: string) =>
    ref === '@paper' || ref === '@geo'
      ? pick(POSTER_ASSET_INDEX[ref === '@geo' ? 'geo' : 'paper'], ref)
      : ref;
  const heroes = heroesFor(layout, subjectArt).slice(0, 2);
  const hero = heroes.length ? pick(heroes, 'hero') : undefined;

  if (def.back) push(fromPool(def.back), 'back');
  if (hero) {
    push(hero, 'hero');
    if (def.echo) push(hero, 'echo');
    subjectArt
      .filter((p) => p !== hero && artKind(p) === 'object')
      .slice(0, view.long ? 0 : (def.acc ?? 0))
      .forEach((p) => push(p, 'acc'));
  } else if (def.neutral) {
    push(fromPool(def.neutral), 'hero');
  }

  return {
    layout,
    family: def.family,
    contentKind: kind,
    paletteId,
    palette: PALETTES[def.family][paletteId]!,
    rhythm: hero ? def.rhythm : 'compact',
    subject,
    art,
    hasHero: !!hero,
    texture: def.texture ? a(pick(POSTER_ASSET_INDEX.tex, 'tex')) : undefined,
    seed: stableHash(key),
    primary: id ? { kind: 'detail', label: ACTION_LABELS[kind] } : undefined,
    view,
  };
}
