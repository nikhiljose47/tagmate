import { Tag } from '../../core/models/tag.model';
import { pickAsset, PoolName } from './poster-asset-pools';

/**
 * Graphic-poster body engine (visual-v1).
 * Pure, deterministic: same post id + same eligible data => same plan.
 * Assets are local files under /media/assets/todbook-art (public/), never user input.
 */

export const POSTER_ENGINE_ENABLED = true; // flip to false to restore the legacy gradient/emoji body
export const POSTER_ART_BASE = 'media/assets/todbook-art/';
const VISUAL_VERSION = 'visual-v1';

export type FamilyId = 'a01' | 'a02' | 'b01' | 'b02' | 'd01' | 'd02' | 'd03' | 'd04' | 'd05' | 'd06';
export type LayoutId =
  | 'a01-shape-corners' | 'a01-color-stage' | 'a01-geometric-grid'
  | 'a02-circle-editorial' | 'a02-cover-split' | 'a02-type-feature'
  | 'b01-duotone-cutout' | 'b01-layered-frames' | 'b01-object-collage'
  | 'b02-shared-table' | 'b02-character-story' | 'b02-market-vignette'
  | 'd01-optical-window' | 'd01-two-ink' | 'd01-vintage-print'
  | 'd02-paper-note' | 'd02-scrapbook-cluster' | 'd02-folded-poster'
  | 'd03-object-stage' | 'd03-floating-orbit' | 'd03-dimensional-type'
  | 'd04-modular-grid' | 'd04-diagonal-fields' | 'd04-type-rhythm'
  | 'd05-burst' | 'd05-speech' | 'd05-action-lines'
  | 'd06-single-ticket' | 'd06-stacked-tickets' | 'd06-stamp-edition';
export type ContentKind =
  | 'event' | 'deadline' | 'offer' | 'job' | 'notice' | 'alert' | 'poll' | 'service' | 'community' | 'general';

export interface Fact {
  kind: 'date' | 'time' | 'price' | 'deadline' | 'availability' | 'duration' | 'requirement';
  label: string;
  value: string;
}
export interface PrimaryAction { kind: 'detail'; label: string; }

export interface PostViewData {
  id: string;
  category: string;
  origin: 'user' | 'business' | 'ingested';
  title: string;
  summary?: string;
  facts: readonly Fact[];
  sourceLabel?: string;
  latinTitle: boolean;
  long: boolean;
}

export interface PosterArt { src: string; slot: 'hero' | 'acc1' | 'acc2' | 'extra'; kind: 'svg' | 'object' | 'person' | 'photo'; }

export interface PostPresentation {
  layout: LayoutId;
  family: FamilyId;
  contentKind: ContentKind;
  paletteId: string;
  palette: Palette;
  motifId: string;
  art: readonly PosterArt[];
  texture?: string;
  hasPhoto: boolean;
  seed: number;
  primary?: PrimaryAction;
  view: PostViewData;
}

interface Palette { bg: string; fg: string; accent: string; panel: string; panelFg: string; ink: string; }

// Contrast-checked pairs: fg on bg and panelFg on panel are >= 4.5:1.
const PALETTES: Record<FamilyId, Record<string, Palette>> = {
  a01: {
    field: { bg: '#17643f', fg: '#fff9df', accent: '#ff8fc7', panel: '#fff9df', panelFg: '#143d2a', ink: '#ffcf3f' },
    plum: { bg: '#4a2160', fg: '#fff4e6', accent: '#ffb23f', panel: '#fff4e6', panelFg: '#3b1a4d', ink: '#ff6f61' },
  },
  a02: {
    cream: { bg: '#f5f0e7', fg: '#18181b', accent: '#b8145f', panel: '#18181b', panelFg: '#f5f0e7', ink: '#18181b' },
    paper: { bg: '#fbf7ee', fg: '#111827', accent: '#c2185b', panel: '#111827', panelFg: '#fbf7ee', ink: '#374151' },
  },
  b01: {
    pink: { bg: '#ff4f9a', fg: '#1a1a1a', accent: '#ff7a1a', panel: '#fff7ea', panelFg: '#1a1a1a', ink: '#14532d' },
    orange: { bg: '#ff7a1a', fg: '#1a1a1a', accent: '#2f9e5b', panel: '#fff7ea', panelFg: '#1a1a1a', ink: '#ff4f9a' },
  },
  b02: {
    green: { bg: '#2f7d4f', fg: '#fffaf0', accent: '#ffb84d', panel: '#fffaf0', panelFg: '#1f3b2c', ink: '#ff7a59' },
    terracotta: { bg: '#b4532a', fg: '#fff8ee', accent: '#ffd166', panel: '#fff8ee', panelFg: '#4a1f0c', ink: '#2f7d4f' },
  },
  d01: {
    print: { bg: '#f4e4c3', fg: '#39231e', accent: '#a3362a', panel: '#fff6e3', panelFg: '#39231e', ink: '#1f4e79' },
    teal: { bg: '#efe2c8', fg: '#1d3331', accent: '#1f6f6b', panel: '#fff7e6', panelFg: '#1d3331', ink: '#c2452d' },
  },
  d02: {
    blue: { bg: '#2c5fd6', fg: '#ffffff', accent: '#ff6b9d', panel: '#fbf4e4', panelFg: '#1d1d1f', ink: '#ffcf3f' },
    tomato: { bg: '#e2483d', fg: '#ffffff', accent: '#2c5fd6', panel: '#fbf4e4', panelFg: '#1d1d1f', ink: '#ffcf3f' },
  },
  d03: {
    sun: { bg: '#ffda63', fg: '#29263b', accent: '#7b5cff', panel: '#29263b', panelFg: '#fff6d6', ink: '#ff5d8f' },
    mint: { bg: '#bff0dc', fg: '#1d2a3b', accent: '#ff7a59', panel: '#1d2a3b', panelFg: '#f0fff8', ink: '#5b6cff' },
  },
  d04: {
    swiss: { bg: '#ffffff', fg: '#111111', accent: '#e63323', panel: '#111111', panelFg: '#ffffff', ink: '#1d4ed8' },
    ochre: { bg: '#f7f4ec', fg: '#111111', accent: '#1d4ed8', panel: '#111111', panelFg: '#f7f4ec', ink: '#e8a317' },
  },
  d05: {
    night: { bg: '#122a52', fg: '#fff5d9', accent: '#ff2d8a', panel: '#fff5d9', panelFg: '#122a52', ink: '#ffe14d' },
    pop: { bg: '#ffe14d', fg: '#1a1033', accent: '#ff2d8a', panel: '#ffffff', panelFg: '#1a1033', ink: '#1e63ff' },
  },
  d06: {
    ochre: { bg: '#2e2a24', fg: '#fdf3dc', accent: '#e8a33d', panel: '#f6e3b4', panelFg: '#2e2118', ink: '#c75b2a' },
    rust: { bg: '#5b2a1e', fg: '#fdf0dc', accent: '#f0b54a', panel: '#f8e7c2', panelFg: '#2e1810', ink: '#2f5d62' },
  },
};

const a = (p: string) => POSTER_ART_BASE + (/\.(webp|svg|png)$/.test(p) ? p : p + '.svg');

/**
 * Art slot reference. Plain string = bundled original SVG id.
 * '@pool' / '@pool2' / '@pool3' = n-th distinct stable pick from a category-aware pool
 * (obj, person, photo, paper, geo); '|fallback' is used when the pool is empty.
 */
type Ref = string;
interface LayoutDef { family: FamilyId; hero: Ref; acc?: Ref[]; extra?: Ref; texture?: string; needs?: 'date'; photo?: boolean; }

/** 30 compositions; structure lives in poster-body.scss under `.pb--<layout>`. */
const LAYOUTS: Record<LayoutId, LayoutDef> = {
  'a01-shape-corners': { family: 'a01', hero: 'a01-geometric/soft-flower', acc: ['a01-geometric/squash-star', 'a01-geometric/sunburst'], extra: '@obj' },
  'a01-color-stage': { family: 'a01', hero: 'a01-geometric/arch-stack', acc: ['a01-geometric/orbit-circles', '@geo'], extra: '@obj' },
  'a01-geometric-grid': { family: 'a01', hero: 'a01-geometric/checker-ribbon', acc: ['@geo|a01-geometric/sunburst', 'a01-geometric/soft-flower'], extra: '@obj' },
  'a02-circle-editorial': { family: 'a02', hero: '@photo|a02-editorial/offset-disc', acc: ['a02-editorial/pink-asterisk', 'a02-editorial/oval-frame'], extra: 'a02-editorial/ink-arrow', photo: true },
  'a02-cover-split': { family: 'a02', hero: '@photo|b01-collage/portrait-profile', acc: ['a02-editorial/margin-rules', 'a02-editorial/pink-asterisk'], extra: 'a02-editorial/ink-underline', photo: true },
  'a02-type-feature': { family: 'a02', hero: 'a02-editorial/offset-disc', acc: ['a02-editorial/ink-underline'] },
  'b01-duotone-cutout': { family: 'b01', hero: '@photo|b01-collage/portrait-bob', acc: ['b01-collage/color-swatch', '@paper'], extra: 'b01-collage/ink-speckle', texture: '@tex', photo: true },
  'b01-layered-frames': { family: 'b01', hero: '@photo|b01-collage/cutout-frame', acc: ['@photo2|b01-collage/portrait-profile', 'b01-collage/color-swatch'], extra: '@paper', photo: true },
  'b01-object-collage': { family: 'b01', hero: '@photo|b01-collage/hand-cutout', acc: ['@paper|d02-paper/pink-torn', 'b01-collage/ink-speckle'], extra: 'b01-collage/hand-cutout', texture: '@tex', photo: true },
  'b02-shared-table': { family: 'b02', hero: 'b02-human/community-table', acc: ['@person|b02-human/shared-meal'], extra: '@person2' },
  'b02-character-story': { family: 'b02', hero: 'b02-human/two-creators', acc: ['@person|b02-human/helping-hands', '@person2'], extra: '@obj' },
  'b02-market-vignette': { family: 'b02', hero: 'b02-human/market-stall', acc: ['@person|b02-human/reader'], extra: '@obj' },
  'd01-optical-window': { family: 'd01', hero: 'd01-riso/perspective-checker', acc: ['d01-riso/offset-sun'], extra: '@obj', texture: '@tex' },
  'd01-two-ink': { family: 'd01', hero: 'd01-riso/offset-sun', acc: ['d01-riso/halftone-wave', 'd01-riso/registration-cross'], extra: '@geo', texture: '@tex' },
  'd01-vintage-print': { family: 'd01', hero: 'd01-riso/ink-stripes', acc: ['d01-riso/retro-scallop'], extra: '@obj', texture: '@tex' },
  'd02-paper-note': { family: 'd02', hero: 'd02-paper/cream-torn', acc: ['d02-paper/tape', '@paper|d02-paper/pink-torn'], extra: '@obj', texture: '@tex' },
  'd02-scrapbook-cluster': { family: 'd02', hero: '@paper|d02-paper/blue-torn', acc: ['d02-paper/newsprint-strip', 'd02-paper/paperclip'], extra: '@photo', texture: '@tex' },
  'd02-folded-poster': { family: 'd02', hero: '@obj|d02-paper/pink-torn', acc: ['d02-paper/tape', 'd02-paper/paperclip'], extra: '@paper2', texture: '@tex' },
  'd03-object-stage': { family: 'd03', hero: '@obj|d03-dimensional/glossy-orb', acc: ['d03-dimensional/rounded-podium', '@obj2|d03-dimensional/balloon-star'], extra: 'd03-dimensional/balloon-star' },
  'd03-floating-orbit': { family: 'd03', hero: '@obj|d03-dimensional/floating-cube', acc: ['@obj2|d03-dimensional/soft-ring', '@obj3|d03-dimensional/glossy-orb'], extra: 'd03-dimensional/soft-ring' },
  'd03-dimensional-type': { family: 'd03', hero: '@obj|d03-dimensional/ribbon-knot', acc: ['d03-dimensional/ribbon-knot'], extra: '@obj2' },
  'd04-modular-grid': { family: 'd04', hero: 'd04-swiss/grid-cross', acc: ['d04-swiss/circle-modules'], extra: '@geo' },
  'd04-diagonal-fields': { family: 'd04', hero: 'd04-swiss/diagonal-block', acc: ['d04-swiss/half-disc'], extra: '@obj' },
  'd04-type-rhythm': { family: 'd04', hero: 'd04-swiss/stacked-lines', acc: ['d04-swiss/modular-bars'], extra: '@geo' },
  'd05-burst': { family: 'd05', hero: 'd05-comic/explosion', acc: ['d05-comic/comic-dots', 'd05-comic/spark-pair'], extra: '@obj' },
  'd05-speech': { family: 'd05', hero: 'd05-comic/speech-bubble', acc: ['d05-comic/comic-dots'], extra: '@obj' },
  'd05-action-lines': { family: 'd05', hero: 'd05-comic/speed-lines', acc: ['d05-comic/lightning'], extra: '@obj' },
  'd06-single-ticket': { family: 'd06', hero: 'd06-ticket/ticket-outline', acc: ['d06-ticket/perforation'], extra: '@obj', needs: 'date' },
  'd06-stacked-tickets': { family: 'd06', hero: 'd06-ticket/stamp-border', acc: ['d06-ticket/corner-ornament'], extra: '@obj' },
  'd06-stamp-edition': { family: 'd06', hero: 'd06-ticket/rosette', acc: ['d06-ticket/double-rule'], extra: '@obj' },
};
const LAYOUT_IDS = Object.keys(LAYOUTS) as LayoutId[];

const ALL: FamilyId[] = ['a01', 'a02', 'b01', 'b02', 'd01', 'd02', 'd03', 'd04', 'd05', 'd06'];
/** Category -> eligible families (01 §5). */
const CATEGORY_FAMILIES: Record<string, FamilyId[]> = {
  dating: ['a02', 'd02'], game: ['a01', 'd05', 'd06'], job: ['a02', 'd04', 'd06'],
  around: ['a01', 'b01', 'b02', 'd02'], shop: ['a02', 'b01', 'd03', 'd06'], help: ['b02', 'd02', 'a02'],
  food: ['b01', 'b02', 'd03'], service: ['a02', 'd04', 'd06'], beauty: ['a02', 'b01', 'd02'],
  health: ['a02', 'd04'], fitness: ['a01', 'b02', 'd04'], learn: ['a01', 'a02', 'b02', 'd02'],
  auto: ['a02', 'd04', 'd06'], space: ['a02', 'b01', 'd04'], travel: ['a02', 'b01', 'd02'],
  event: ALL, notice: ['a02', 'd04', 'd06'], biz: ['a02', 'd04', 'b02'], alert: ['a02', 'd04'],
  poll: ['a01', 'b02', 'd05'], 'hot-now': ['a01', 'a02', 'd05'], available: ['a02', 'd04', 'd06'],
};
const DEFAULT_FAMILIES: FamilyId[] = ['a01', 'a02', 'd01', 'd02', 'd04'];
/** Sensitive categories: restrained typographic layouts only, no figurative art. */
const RESTRAINED = new Set(['alert', 'health', 'notice', 'dating']);
const RESTRAINED_LAYOUTS: LayoutId[] = ['a02-type-feature', 'a02-cover-split', 'd04-modular-grid', 'd04-type-rhythm', 'd06-stamp-edition'];
/** Layouts whose hero is a figure/portrait — skip for restrained topics (avoid implying a real person). */
const FIGURATIVE = new Set<LayoutId>(['a02-cover-split', 'b01-duotone-cutout', 'b01-layered-frames', 'b02-character-story', 'b02-shared-table']);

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

const DATE_FMT = new Intl.DateTimeFormat('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

function validDate(iso?: string): Date | undefined {
  if (!iso) return undefined;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

export function normalizePost(post: Tag, id: string): PostViewData {
  const td = (post.templateData && typeof post.templateData === 'object' ? post.templateData : {}) as Record<string, unknown>;
  const ingest = td['ingest'] && typeof td['ingest'] === 'object' ? (td['ingest'] as Record<string, unknown>) : undefined;
  const pres = td['presentation_v1'] && typeof td['presentation_v1'] === 'object' ? (td['presentation_v1'] as Record<string, unknown>) : undefined;

  const highlight = (post.highlight ?? '').trim();
  const lines = highlight.split(/\r?\n/);
  const title = str(post.title) ?? str(lines[0]) ?? 'Untitled post';
  // Drop only an exact duplicated first line from the displayed body.
  const bodyLines = lines[0]?.trim() === title ? lines.slice(1) : lines;
  const summary = str(pres?.['summary']) ?? str(bodyLines.join('\n'));

  const facts: Fact[] = [];
  const start = validDate(post.eventStart);
  if (start) facts.push({ kind: 'date', label: 'When', value: DATE_FMT.format(start) });
  const deadline = validDate(str(pres?.['deadlineAt']));
  if (deadline) facts.push({ kind: 'deadline', label: 'Apply by', value: DATE_FMT.format(deadline) });
  const priceText = str(pres?.['priceText']) ?? (typeof post.price === 'number' && post.price >= 0 ? (post.price === 0 ? 'Free' : '₹' + post.price.toLocaleString('en-IN')) : undefined);
  if (priceText) facts.push({ kind: 'price', label: 'Price', value: priceText });
  const avail = str(pres?.['availabilityText']) ?? str(post.availabilityNote);
  if (avail) facts.push({ kind: 'availability', label: 'Availability', value: avail });
  const dur = str(pres?.['durationText']);
  if (dur) facts.push({ kind: 'duration', label: 'Duration', value: dur });
  const req = str(pres?.['requirementText']);
  if (req) facts.push({ kind: 'requirement', label: 'Requirement', value: req });

  return {
    id,
    category: post.tag || 'general',
    origin: ingest ? 'ingested' : post.postType === 'business' ? 'business' : 'user',
    title,
    summary,
    facts,
    sourceLabel: str(ingest?.['source']),
    latinTitle: /^[\x20-\x7E]+$/.test(title) && title.length <= 28,
    long: (summary?.length ?? 0) + title.length > 260,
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
  event: 'View event', deadline: 'View details', offer: 'See offer', job: 'View job', notice: 'Read notice',
  alert: 'Read alert', poll: 'Answer poll', service: 'View service', community: 'Read more', general: 'Read more',
};

export function resolvePresentation(post: Tag, id: string): PostPresentation {
  const view = normalizePost(post, id);
  const kind = contentKind(post, view);
  const families = CATEGORY_FAMILIES[view.category] ?? DEFAULT_FAMILIES;
  const hasDate = view.facts.some((f) => f.kind === 'date');

  let eligible = RESTRAINED.has(view.category)
    ? RESTRAINED_LAYOUTS.filter((l) => !FIGURATIVE.has(l))
    : LAYOUT_IDS.filter((l) => families.includes(LAYOUTS[l].family) && (LAYOUTS[l].needs !== 'date' || hasDate));
  if (!eligible.length) eligible = ['a02-type-feature'];

  const key = (id || 'no-id') + '|' + VISUAL_VERSION;
  const seed = stableHash(key);
  const layout = id ? eligible[stableHash(key + '|layout') % eligible.length]! : 'a02-type-feature';
  const def = LAYOUTS[layout];
  const paletteIds = Object.keys(PALETTES[def.family]);
  const paletteId = paletteIds[stableHash(key + '|palette') % paletteIds.length]!;

  const used = new Set<string>();
  const resolveRef = (ref: Ref, salt: string): { src: string; kind: PosterArt['kind'] } | undefined => {
    const [head, fallback] = ref.split('|');
    if (!head!.startsWith('@')) return { src: a(head!), kind: 'svg' };
    const m = /^@([a-z]+)(\d?)$/.exec(head!);
    const pool = m?.[1] as PoolName;
    const picked = pickAsset(pool, view.category, stableHash(key + '|' + salt), used);
    if (picked) { used.add(picked.path); return { src: a(picked.path), kind: picked.kind }; }
    return fallback ? { src: a(fallback), kind: 'svg' } : undefined;
  };

  const restrained = RESTRAINED.has(view.category);
  const art: PosterArt[] = [];
  const hero = resolveRef(def.hero, 'hero');
  if (hero) art.push({ ...hero, slot: 'hero' });
  if (!restrained) {
    // Long text keeps hero + one accent; tall screens reveal the `extra` layer via CSS.
    (def.acc ?? []).slice(0, view.long ? 1 : 2).forEach((r, i) => {
      const x = resolveRef(r, 'acc' + i);
      if (x) art.push({ ...x, slot: i === 0 ? 'acc1' : 'acc2' });
    });
    if (def.extra && !view.long) {
      const x = resolveRef(def.extra, 'extra');
      if (x) art.push({ ...x, slot: 'extra' });
    }
  }
  const tex = def.texture === '@tex' ? pickAsset('tex', view.category, stableHash(key + '|tex'), used)?.path : def.texture ? 'textures/' + def.texture + '.webp' : undefined;
  const accents = art.filter((x) => x.slot !== 'hero');

  return {
    layout,
    family: def.family,
    contentKind: kind,
    paletteId,
    palette: PALETTES[def.family][paletteId]!,
    motifId: accents[0]?.src ?? 'none',
    art,
    texture: tex ? POSTER_ART_BASE + tex : undefined,
    hasPhoto: art.some((x) => x.kind === 'photo'),
    seed,
    primary: id ? { kind: 'detail', label: ACTION_LABELS[kind] } : undefined,
    view,
  };
}
