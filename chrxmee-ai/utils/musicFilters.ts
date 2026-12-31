// utils/musicFilters.ts
// Built-in Lavalink audio filters and per-user custom filter presets.
// Custom filters live in client.memory so they survive restarts.

export const MAX_CUSTOM_FILTERS = 20;

export interface EqualizerBand {
  band: number;
  gain: number;
}

export interface TimescaleFilter {
  speed: number;
  pitch: number;
  rate: number;
}

export interface TremoloFilter {
  frequency: number;
  depth: number;
}

export interface VibratoFilter {
  frequency: number;
  depth: number;
}

export interface RotationFilter {
  rotationHz: number;
}

export interface LowPassFilter {
  smoothing: number;
}

export interface ChannelMixFilter {
  leftToLeft?: number;
  leftToRight?: number;
  rightToLeft?: number;
  rightToRight?: number;
}

export interface KaraokeFilter {
  level: number;
  monoLevel: number;
  filterBand: number;
  filterWidth: number;
}

export interface DistortionFilter {
  sinOffset: number;
  sinScale: number;
  cosOffset: number;
  cosScale: number;
  tanOffset: number;
  tanScale: number;
  offset: number;
  scale: number;
}

export interface AudioFilters {
  volume?: number;
  equalizer?: EqualizerBand[];
  karaoke?: KaraokeFilter;
  timescale?: Partial<TimescaleFilter>;
  tremolo?: Partial<TremoloFilter>;
  vibrato?: Partial<VibratoFilter>;
  rotation?: RotationFilter;
  distortion?: Partial<DistortionFilter>;
  channelMix?: ChannelMixFilter;
  lowPass?: LowPassFilter;
}

export interface BuiltinFilter {
  key: string;
  label: string;
  description: string;
  filters: AudioFilters;
}

export interface CustomFilterEntry {
  name: string;
  filters: AudioFilters;
  summary: string;
  createdAt: number;
}

export interface CustomFilterOptions {
  base?: string | null;
  bass?: number | string | null;
  treble?: number | string | null;
  speed?: number | string | null;
  pitch?: number | string | null;
  rate?: number | string | null;
  volume?: number | string | null;
  rotation?: number | string | null;
  tremolo?: number | string | null;
  vibrato?: number | string | null;
  lowpass?: number | string | null;
  karaoke?: boolean | null;
  distortion?: boolean | null;
  mono?: boolean | null;
  [key: string]: unknown;
}

export type BuildCustomFilterResult =
  | { filters: AudioFilters; summary: string; error?: undefined }
  | { error: string; filters?: undefined; summary?: undefined };

export type NameValidation =
  | { ok: true; name: string; error?: undefined }
  | { error: string; ok?: undefined; name?: undefined };

export type AddCustomFilterResult =
  | { ok: true; entry: CustomFilterEntry; error?: undefined }
  | { error: string; ok?: undefined; entry?: undefined };

export type DeleteCustomFilterResult =
  | { ok: true; entry: CustomFilterEntry; error?: undefined }
  | { error: string; ok?: undefined; entry?: undefined };

export interface ResolvedFilter {
  key: string;
  label: string;
  description: string;
  filters: AudioFilters;
  reset?: boolean;
  custom: boolean;
}

export interface FilterChoiceOptions {
  includeReset?: boolean;
  builtinsOnly?: boolean;
  customOnly?: boolean;
  limit?: number;
}

export interface FilterChoice {
  name: string;
  value: string;
}

export interface MemoryLike {
  get?(key: string): unknown;
  set?(key: string, value: unknown): unknown;
  delete?(key: string): unknown;
}

export interface FilterClient {
  memory?: MemoryLike | null;
}

const round2 = (n: number): number => Math.round(Number(n) * 100) / 100;

function bassBands(amount: number): EqualizerBand[] {
  const weights = [1, 0.9, 0.75, 0.55, 0.35];
  return weights
    .map((w, band) => ({ band, gain: round2(Math.min(1, amount * 0.35 * w)) }))
    .filter((b) => b.gain > 0);
}

function trebleBands(amount: number): EqualizerBand[] {
  const bands = [10, 11, 12, 13, 14];
  const weights = [0.35, 0.55, 0.75, 0.9, 1];
  return bands
    .map((band, i) => ({ band, gain: round2(Math.min(1, amount * 0.35 * weights[i])) }))
    .filter((b) => b.gain > 0);
}

function mergeBands(...lists: EqualizerBand[][]): EqualizerBand[] {
  const map = new Map<number, number>();
  for (const list of lists) {
    for (const band of list || []) map.set(Number(band.band), round2(band.gain));
  }
  return [...map.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([band, gain]) => ({ band, gain }));
}

const KARAOKE: KaraokeFilter = { level: 1.0, monoLevel: 1.0, filterBand: 220.0, filterWidth: 100.0 };
const MONO_MIX: ChannelMixFilter = { leftToLeft: 0.5, leftToRight: 0.5, rightToLeft: 0.5, rightToRight: 0.5 };
const DISTORTION_MILD: DistortionFilter = {
  sinOffset: 0,
  sinScale: 1.08,
  cosOffset: 0,
  cosScale: 1.03,
  tanOffset: 0,
  tanScale: 0.94,
  offset: 0.02,
  scale: 0.95,
};
const DISTORTION_STRONG: DistortionFilter = {
  sinOffset: 0.05,
  sinScale: 1.35,
  cosOffset: 0,
  cosScale: 1.15,
  tanOffset: 0,
  tanScale: 0.82,
  offset: 0.06,
  scale: 0.86,
};

// Built-in presets. Keys stay short slugs; labels are what users see.
export const BUILTIN_FILTERS: BuiltinFilter[] = [
  {
    key: "bassboost",
    label: "Bassboost",
    description: "warm low-end boost",
    filters: { equalizer: bassBands(1.0) },
  },
  {
    key: "bass_extreme",
    label: "Bass Extreme",
    description: "heavy sub-bass boost",
    filters: { equalizer: bassBands(2.5), volume: 1.1 },
  },
  {
    key: "pop",
    label: "Pop",
    description: "punchy lows with bright highs",
    filters: {
      equalizer: mergeBands(
        bassBands(0.7),
        [{ band: 7, gain: 0.05 }, { band: 8, gain: 0.1 }],
        trebleBands(0.9)
      ),
    },
  },
  {
    key: "soft",
    label: "Soft",
    description: "gentle, muffled highs",
    filters: { lowPass: { smoothing: 20 } },
  },
  {
    key: "treble",
    label: "Treble Boost",
    description: "crisp high-end boost",
    filters: { equalizer: trebleBands(1.4) },
  },
  {
    key: "treblebass",
    label: "Treble + Bass",
    description: "V-shaped boost for lows and highs",
    filters: { equalizer: mergeBands(bassBands(1.4), trebleBands(1.4)) },
  },
  {
    key: "electronic",
    label: "Electronic",
    description: "club-style bass and sparkle",
    filters: {
      equalizer: mergeBands(bassBands(1.6), trebleBands(1.1)),
      timescale: { speed: 1.05, pitch: 1.0, rate: 1.0 },
    },
  },
  {
    key: "rock",
    label: "Rock",
    description: "punchy guitars and drums",
    filters: {
      equalizer: mergeBands(
        bassBands(1.0),
        [{ band: 5, gain: 0.1 }, { band: 6, gain: 0.18 }, { band: 7, gain: 0.2 }],
        trebleBands(1.1)
      ),
      volume: 1.05,
    },
  },
  {
    key: "nightcore",
    label: "Nightcore",
    description: "faster and higher",
    filters: { timescale: { speed: 1.2, pitch: 1.2, rate: 1.0 } },
  },
  {
    key: "daycore",
    label: "Daycore",
    description: "slower and lower",
    filters: { timescale: { speed: 0.85, pitch: 0.85, rate: 1.0 } },
  },
  {
    key: "vaporwave",
    label: "Vaporwave",
    description: "slow, low and dreamy",
    filters: { timescale: { speed: 0.8, pitch: 0.8, rate: 1.0 } },
  },
  {
    key: "slowed",
    label: "Slowed",
    description: "slower tempo, same pitch",
    filters: { timescale: { speed: 0.85, pitch: 1.0, rate: 1.0 } },
  },
  {
    key: "speedup",
    label: "Speed Up",
    description: "faster tempo, same pitch",
    filters: { timescale: { speed: 1.5, pitch: 1.0, rate: 1.0 } },
  },
  {
    key: "chipmunk",
    label: "Chipmunk",
    description: "high-pitched and fast",
    filters: { timescale: { speed: 1.15, pitch: 1.35, rate: 1.0 } },
  },
  {
    key: "deep",
    label: "Deep Voice",
    description: "lower pitch with extra bass",
    filters: {
      timescale: { speed: 0.9, pitch: 0.7, rate: 1.0 },
      equalizer: bassBands(0.8),
    },
  },
  {
    key: "8d",
    label: "8D Audio",
    description: "sound circles around your headphones",
    filters: { rotation: { rotationHz: 0.2 } },
  },
  {
    key: "spin",
    label: "Fast Spin",
    description: "faster head-spinning pan",
    filters: { rotation: { rotationHz: 0.65 }, equalizer: bassBands(0.8) },
  },
  {
    key: "karaoke",
    label: "Karaoke",
    description: "turns down the lead vocals",
    filters: { karaoke: { ...KARAOKE } },
  },
  {
    key: "tremolo",
    label: "Tremolo",
    description: "wobbly volume",
    filters: { tremolo: { frequency: 4.0, depth: 0.75 } },
  },
  {
    key: "vibrato",
    label: "Vibrato",
    description: "wobbly pitch",
    filters: { vibrato: { frequency: 4.0, depth: 0.75 } },
  },
  {
    key: "lofi",
    label: "Lo-Fi",
    description: "muffled, slightly slowed and wavy",
    filters: {
      lowPass: { smoothing: 25 },
      timescale: { speed: 0.95, pitch: 0.95, rate: 1.0 },
      tremolo: { frequency: 1.5, depth: 0.12 },
    },
  },
  {
    key: "underwater",
    label: "Underwater",
    description: "deep muffled swimmy sound",
    filters: {
      lowPass: { smoothing: 55 },
      tremolo: { frequency: 1.8, depth: 0.4 },
    },
  },
  {
    key: "radio",
    label: "Radio",
    description: "small old-speaker crunch",
    filters: {
      lowPass: { smoothing: 16 },
      distortion: { ...DISTORTION_MILD },
      volume: 0.95,
    },
  },
  {
    key: "distorted",
    label: "Distorted",
    description: "gritty distorted bass",
    filters: {
      distortion: { ...DISTORTION_STRONG },
      equalizer: bassBands(0.9),
    },
  },
  {
    key: "earrape",
    label: "Earrape (loud)",
    description: "very loud and crunchy",
    filters: {
      volume: 2.5,
      equalizer: bassBands(2.5),
      distortion: { ...DISTORTION_STRONG },
    },
  },
  {
    key: "mono",
    label: "Mono",
    description: "mixes left and right into mono",
    filters: { channelMix: { ...MONO_MIX } },
  },
  {
    key: "party",
    label: "Party",
    description: "bass, sparkle and swirling motion",
    filters: {
      equalizer: mergeBands(bassBands(1.4), trebleBands(1.2)),
      rotation: { rotationHz: 0.12 },
      tremolo: { frequency: 5.0, depth: 0.25 },
    },
  },
];

const BUILTIN_BY_KEY = new Map(BUILTIN_FILTERS.map((f) => [f.key, f]));

export function normName(value: unknown): string {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ");
}

export function findBuiltin(name: unknown): BuiltinFilter | null {
  const raw = String(name ?? "").trim();
  if (!raw) return null;
  if (BUILTIN_BY_KEY.has(raw.toLowerCase())) return BUILTIN_BY_KEY.get(raw.toLowerCase()) ?? null;
  const wanted = normName(raw);
  return (
    BUILTIN_FILTERS.find(
      (f) => normName(f.key) === wanted || normName(f.label) === wanted
    ) || null
  );
}

function cloneFilters(filters: unknown): AudioFilters {
  return JSON.parse(JSON.stringify(filters && typeof filters === "object" ? filters : {})) as AudioFilters;
}

// ── VALIDATION ──
export function validateFilterPayload(filters: unknown): string[] {
  const errors: string[] = [];
  if (!filters || typeof filters !== "object" || Array.isArray(filters)) {
    return ["filter payload must be an object"];
  }
  const payload = filters as Record<string, any>;
  const allowed = new Set([
    "volume", "equalizer", "karaoke", "timescale", "tremolo", "vibrato",
    "rotation", "distortion", "channelMix", "lowPass",
  ]);
  for (const key of Object.keys(payload)) {
    if (!allowed.has(key)) errors.push(`unknown filter field: ${key}`);
  }
  if (payload.volume !== undefined) {
    const v = Number(payload.volume);
    if (!Number.isFinite(v) || v < 0 || v > 5) errors.push("volume must be between 0 and 5");
  }
  if (payload.equalizer !== undefined) {
    if (!Array.isArray(payload.equalizer)) errors.push("equalizer must be a list of bands");
    else {
      const seen = new Set<number>();
      for (const band of payload.equalizer) {
        if (!band || !Number.isInteger(band.band) || band.band < 0 || band.band > 14) {
          errors.push("equalizer band must be an integer from 0 to 14");
          continue;
        }
        if (seen.has(band.band)) errors.push(`duplicate equalizer band ${band.band}`);
        seen.add(band.band);
        const gain = Number(band.gain);
        if (!Number.isFinite(gain) || gain < -0.25 || gain > 1) {
          errors.push(`equalizer band ${band.band} gain must be between -0.25 and 1`);
        }
      }
    }
  }
  if (payload.timescale !== undefined) {
    for (const key of ["speed", "pitch", "rate"]) {
      const v = payload.timescale?.[key];
      if (v === undefined) continue;
      if (!Number.isFinite(Number(v)) || Number(v) <= 0 || Number(v) > 5) {
        errors.push(`timescale ${key} must be greater than 0 and at most 5`);
      }
    }
  }
  if (payload.tremolo !== undefined) {
    const { frequency, depth } = payload.tremolo || {};
    if (frequency !== undefined && (!Number.isFinite(Number(frequency)) || Number(frequency) <= 0)) {
      errors.push("tremolo frequency must be greater than 0");
    }
    if (depth !== undefined && (!Number.isFinite(Number(depth)) || Number(depth) <= 0 || Number(depth) > 1)) {
      errors.push("tremolo depth must be greater than 0 and at most 1");
    }
  }
  if (payload.vibrato !== undefined) {
    const { frequency, depth } = payload.vibrato || {};
    if (frequency !== undefined && (!Number.isFinite(Number(frequency)) || Number(frequency) <= 0 || Number(frequency) > 14)) {
      errors.push("vibrato frequency must be greater than 0 and at most 14");
    }
    if (depth !== undefined && (!Number.isFinite(Number(depth)) || Number(depth) <= 0 || Number(depth) > 1)) {
      errors.push("vibrato depth must be greater than 0 and at most 1");
    }
  }
  if (payload.rotation !== undefined) {
    const hz = Number(payload.rotation?.rotationHz);
    if (!Number.isFinite(hz) || hz < 0) errors.push("rotationHz must be 0 or more");
  }
  if (payload.lowPass !== undefined) {
    const smoothing = Number(payload.lowPass?.smoothing);
    if (!Number.isFinite(smoothing) || smoothing <= 1) errors.push("lowPass smoothing must be greater than 1");
  }
  if (payload.channelMix !== undefined) {
    for (const key of ["leftToLeft", "leftToRight", "rightToLeft", "rightToRight"]) {
      const v = payload.channelMix?.[key];
      if (v === undefined) continue;
      const num = Number(v);
      if (!Number.isFinite(num) || num < 0 || num > 1) {
        errors.push(`channelMix ${key} must be between 0 and 1`);
      }
    }
  }
  return errors;
}

// ── CUSTOM FILTER BUILDER ──
export function describeFilters(filters: AudioFilters): string {
  const parts: string[] = [];
  if (filters.equalizer?.length) {
    const low = filters.equalizer.filter((b) => b.band <= 4);
    const high = filters.equalizer.filter((b) => b.band >= 10);
    const mid = filters.equalizer.filter((b) => b.band > 4 && b.band < 10);
    if (low.length) parts.push("bass EQ");
    if (mid.length) parts.push("mid EQ");
    if (high.length) parts.push("treble EQ");
  }
  if (filters.timescale) {
    parts.push(
      `speed ${filters.timescale.speed ?? 1}x, pitch ${filters.timescale.pitch ?? 1}x, rate ${filters.timescale.rate ?? 1}x`
    );
  }
  if (filters.rotation) parts.push(`${filters.rotation.rotationHz}Hz spin`);
  if (filters.tremolo) parts.push(`tremolo ${filters.tremolo.depth}`);
  if (filters.vibrato) parts.push(`vibrato ${filters.vibrato.depth}`);
  if (filters.karaoke) parts.push("karaoke");
  if (filters.lowPass) parts.push(`low-pass ${filters.lowPass.smoothing}`);
  if (filters.distortion) parts.push("distortion");
  if (filters.channelMix) parts.push("mono mix");
  if (filters.volume !== undefined) parts.push(`volume ${filters.volume}x`);
  return parts.join(" · ") || "empty";
}

export function buildCustomFilter(options: CustomFilterOptions = {}): BuildCustomFilterResult {
  let filters: AudioFilters = {};
  let touched = false;

  if (options.base !== null && options.base !== undefined && String(options.base).trim()) {
    const base = findBuiltin(options.base);
    if (!base) return { error: `unknown base filter: **${String(options.base).slice(0, 40)}**` };
    filters = cloneFilters(base.filters);
    touched = true;
  }

  const num = (key: string): number | null => {
    const value = options[key];
    if (value === null || value === undefined) return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  };

  const bass = num("bass");
  const treble = num("treble");
  if (bass !== null || treble !== null) {
    touched = true;
    const current = new Map<number, number>((filters.equalizer || []).map((b) => [Number(b.band), Number(b.gain)]));
    if (bass !== null) {
      for (let band = 0; band <= 4; band++) current.delete(band);
      for (const b of bassBands(Math.max(0, bass))) current.set(b.band, b.gain);
    }
    if (treble !== null) {
      for (let band = 10; band <= 14; band++) current.delete(band);
      for (const b of trebleBands(Math.max(0, treble))) current.set(b.band, b.gain);
    }
    const eq = [...current.entries()]
      .filter(([, gain]) => Math.abs(gain) > 0.0001)
      .sort((a, b) => a[0] - b[0])
      .map(([band, gain]) => ({ band, gain: round2(Math.max(-0.25, Math.min(1, gain))) }));
    if (eq.length) filters.equalizer = eq;
    else delete filters.equalizer;
  }

  const speed = num("speed");
  const pitch = num("pitch");
  const rate = num("rate");
  if (speed !== null || pitch !== null || rate !== null) {
    touched = true;
    const ts: TimescaleFilter = { speed: 1, pitch: 1, rate: 1, ...(filters.timescale || {}) };
    if (speed !== null) ts.speed = round2(speed);
    if (pitch !== null) ts.pitch = round2(pitch);
    if (rate !== null) ts.rate = round2(rate);
    if (ts.speed === 1 && ts.pitch === 1 && ts.rate === 1) delete filters.timescale;
    else filters.timescale = ts;
  }

  const volume = num("volume");
  if (volume !== null) {
    touched = true;
    if (Math.abs(volume - 1) < 0.001) delete filters.volume;
    else filters.volume = round2(volume);
  }

  const rotation = num("rotation");
  if (rotation !== null) {
    touched = true;
    if (rotation > 0) filters.rotation = { rotationHz: round2(rotation) };
    else delete filters.rotation;
  }

  const tremolo = num("tremolo");
  if (tremolo !== null) {
    touched = true;
    if (tremolo > 0) filters.tremolo = { frequency: 4.0, depth: round2(Math.min(1, tremolo)) };
    else delete filters.tremolo;
  }

  const vibrato = num("vibrato");
  if (vibrato !== null) {
    touched = true;
    if (vibrato > 0) filters.vibrato = { frequency: 5.0, depth: round2(Math.min(1, vibrato)) };
    else delete filters.vibrato;
  }

  const lowpass = num("lowpass");
  if (lowpass !== null) {
    touched = true;
    if (lowpass > 1) filters.lowPass = { smoothing: round2(lowpass) };
    else delete filters.lowPass;
  }

  if (options.karaoke !== null && options.karaoke !== undefined) {
    touched = true;
    if (options.karaoke) filters.karaoke = { ...KARAOKE };
    else delete filters.karaoke;
  }

  if (options.distortion !== null && options.distortion !== undefined) {
    touched = true;
    if (options.distortion) filters.distortion = { ...DISTORTION_MILD };
    else delete filters.distortion;
  }

  if (options.mono !== null && options.mono !== undefined) {
    touched = true;
    if (options.mono) filters.channelMix = { ...MONO_MIX };
    else delete filters.channelMix;
  }

  if (!touched) {
    return { error: "pick a base filter or set at least one effect." };
  }
  if (!Object.keys(filters).length) {
    return { error: "that would remove every effect. set at least one effect or pick a base filter." };
  }
  const errors = validateFilterPayload(filters);
  if (errors.length) return { error: errors[0] };
  return { filters, summary: describeFilters(filters) };
}

// ── STORAGE ──
const filterKey = (userId: string): string => `music_filters_${userId}`;

export function getCustomFilters(client: FilterClient | null | undefined, userId: string): CustomFilterEntry[] {
  const raw = client?.memory?.get?.(filterKey(userId));
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (f): f is CustomFilterEntry => Boolean(f && typeof f.name === "string" && f.filters && typeof f.filters === "object")
  );
}

function saveCustomFilters(client: FilterClient | null | undefined, userId: string, list: CustomFilterEntry[]): void {
  if (!client?.memory) return;
  if (!list.length) client.memory.delete?.(filterKey(userId));
  else client.memory.set?.(filterKey(userId), list);
}

export function validateCustomFilterName(raw: unknown): NameValidation {
  const name = String(raw ?? "").trim().replace(/\s+/g, " ");
  if (name.length < 2) return { error: "filter name needs at least 2 characters." };
  if (name.length > 24) return { error: "filter name must be 24 characters or fewer." };
  if (!/^[A-Za-z0-9][A-Za-z0-9 _-]*$/.test(name)) {
    return { error: "filter name can only use letters, numbers, spaces, - and _." };
  }
  if (normName(name) === "reset") return { error: "**reset** is a built-in action. pick another name." };
  if (findBuiltin(name)) {
    return { error: `**${name}** is already a built-in filter. pick another name.` };
  }
  return { ok: true, name };
}

export function findCustomFilter(
  client: FilterClient | null | undefined,
  userId: string,
  rawName: unknown
): CustomFilterEntry | null {
  let name = String(rawName ?? "").trim();
  if (/^(custom|my):/i.test(name)) name = name.slice(name.indexOf(":") + 1).trim();
  const wanted = normName(name);
  if (!wanted) return null;
  return getCustomFilters(client, userId).find((f) => normName(f.name) === wanted) || null;
}

export function addCustomFilter(
  client: FilterClient | null | undefined,
  userId: string,
  rawName: unknown,
  filters: AudioFilters
): AddCustomFilterResult {
  const checked = validateCustomFilterName(rawName);
  if (!checked.ok) return checked;
  const list = getCustomFilters(client, userId);
  if (list.length >= MAX_CUSTOM_FILTERS) {
    return { error: `you already have **${MAX_CUSTOM_FILTERS}** custom filters. delete one first.` };
  }
  if (list.some((f) => normName(f.name) === normName(checked.name))) {
    return { error: `you already have a custom filter named **${checked.name}**. delete it first to replace it.` };
  }
  const entry: CustomFilterEntry = {
    name: checked.name,
    filters: cloneFilters(filters),
    summary: describeFilters(filters),
    createdAt: Date.now(),
  };
  list.push(entry);
  saveCustomFilters(client, userId, list);
  return { ok: true, entry };
}

export function deleteCustomFilter(
  client: FilterClient | null | undefined,
  userId: string,
  rawName: unknown
): DeleteCustomFilterResult {
  const hit = findCustomFilter(client, userId, rawName);
  if (!hit) return { error: "you do not have a custom filter with that name." };
  const list = getCustomFilters(client, userId).filter((f) => f !== hit);
  saveCustomFilters(client, userId, list);
  return { ok: true, entry: hit };
}

export function resolveFilter(
  client: FilterClient | null | undefined,
  userId: string,
  raw: unknown
): ResolvedFilter | null {
  const value = String(raw ?? "").trim();
  if (!value) return null;
  if (normName(value) === "reset") {
    return {
      key: "reset",
      label: "Reset",
      description: "remove all active filters",
      filters: {},
      reset: true,
      custom: false,
    };
  }
  if (/^(custom|my):/i.test(value)) {
    const hit = findCustomFilter(client, userId, value);
    if (!hit) return null;
    return customEntry(hit);
  }
  const builtin = findBuiltin(value);
  if (builtin) {
    return {
      key: builtin.key,
      label: builtin.label,
      description: builtin.description,
      filters: cloneFilters(builtin.filters),
      custom: false,
    };
  }
  const hit = findCustomFilter(client, userId, value);
  return hit ? customEntry(hit) : null;
}

function customEntry(hit: CustomFilterEntry): ResolvedFilter {
  return {
    key: `custom:${hit.name}`,
    label: hit.name,
    description: hit.summary || describeFilters(hit.filters),
    filters: cloneFilters(hit.filters),
    custom: true,
  };
}

export function filterChoices(
  client: FilterClient | null | undefined,
  userId: string,
  query = "",
  opts: FilterChoiceOptions = {}
): FilterChoice[] {
  const { includeReset = true, builtinsOnly = false, customOnly = false, limit = 25 } = opts;
  const q = normName(query);
  const out: FilterChoice[] = [];
  // Reset and the user's own filters come first so the 25-choice limit never hides them.
  if (includeReset && !customOnly && !builtinsOnly && (!q || "reset".includes(q))) {
    out.push({ name: "Reset — remove all active filters", value: "reset" });
  }
  if (!builtinsOnly) {
    for (const f of getCustomFilters(client, userId)) {
      if (q && !normName(f.name).includes(q)) continue;
      out.push({
        name: `${f.name} (custom) — ${f.summary || describeFilters(f.filters)}`.slice(0, 100),
        value: `custom:${f.name}`.slice(0, 100),
      });
    }
  }
  if (!customOnly) {
    for (const f of BUILTIN_FILTERS) {
      if (q && !normName(f.label).includes(q) && !normName(f.key).includes(q)) continue;
      out.push({ name: `${f.label} — ${f.description}`.slice(0, 100), value: f.key });
    }
  }
  return out.slice(0, limit);
}
