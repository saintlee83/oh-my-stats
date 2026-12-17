import type { Coverage, Scope } from './types.ts';

/** The JSON contract for GitHub metrics, produced by the Rust agent and rendered here. */
export interface BucketRow {
  key: 'morning' | 'daytime' | 'evening' | 'night';
  label: string;
  emoji: string;
  range: string;
  count: number;
  share: number;
}

/** Lines you added, per source. `bytes` is the repo footprint credited to you, for reference. */
export interface LanguageRow {
  name: string;
  lines: number;
  bytes: number;
  share: number;
  personal: number;
  org: number;
  external: number;
  gist: number;
}

export interface ChurnRow {
  name: string;
  add: number;
  del: number;
  net: number;
}

export interface CoauthorMetricRow {
  label: string;
  kind: 'ai' | 'bot' | 'person' | 'private';
  commits: number;
  share: number;
}

export interface ModelUsage {
  tool: string;
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  messages: number;
  total: number;
  cost: number | null;
}

export interface TokenToolRow {
  tool: string;
  total: number;
  fresh: number;
  cost: number;
  /** Tokens the tool reports but no model can be named for, because no local log covers them. */
  unattributed: number;
  scope: 'machine' | 'account' | 'logs';
  asOf: string | null;
  /** How many machines report this tool. */
  machines: number;
  activity: {
    last7: number;
    previous7: number;
    activeDays30: number;
    responses30: number;
    /** Both numerator and denominator come from logged responses. */
    tokensPerResponse30: number | null;
  };
}

/** One month of logged responses, each model's most used first. */
export interface LoggedMonth {
  month: string;
  models: {
    model: string;
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    responses: number;
    /** At list price, or null for a model without a known price. */
    cost: number | null;
  }[];
}

/**
 * One calendar year of dated usage. The total follows each tool's own daily figures where it
 * has them. Models, responses and cost come from logged responses, so they can fall short of it.
 */
export interface TokenYear {
  year: number;
  total: number;
  activeDays: number;
  /** The longest run of days in a row with usage, within the year. */
  bestStreak: number;
  peak: { date: string; total: number } | null;
  byTool: Record<string, number>;
  messages: number;
  /** Most used first. */
  models: { tool: string; model: string; total: number }[];
  /** At list price, for logged usage of models with a known price. A minimum. */
  cost: number;
}

/**
 * One day of usage. `byTool` adds up to `total`. `byModel` is what logged responses name a
 * model for, a model reached through two tools counted once, so it can fall short of the total
 * on a day a tool counted itself, and has nothing for a day with no logs.
 */
export interface TokenDay {
  date: string;
  total: number;
  byTool: Record<string, number>;
  byModel: Record<string, number>;
}

export interface Breakdown {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  messages: number;
  cost: number;
  priced: number;
}

/** Where a profile stands among public profiles, by lifetime tokens. */
export interface RankMetrics {
  rank: number | null;
  participants: number;
}

export interface TokenMetrics {
  total: number;
  /** Non-cache input and output. Only covers tokens with a known breakdown. */
  fresh: number;
  cacheRead: number;
  input: number;
  output: number;
  cacheWrite: number;
  /** Model responses found in local logs. */
  messages: number;
  /** A minimum: tokens without a known model or price are left out. */
  cost: number;
  unpricedModels: string[];
  unattributed: number;
  models: ModelUsage[];
  tools: TokenToolRow[];
  /** Tokens per machine, for its owner, with each month's dated tokens. Never rendered publicly. */
  machines: { id: string; total: number; last7: number; last30: number; daily: Record<string, number>; monthly: { month: string; total: number }[] }[];
  /** Account totals exceeding attributable device usage, reconciled separately for each provider. */
  unassigned: { total: number; last7: number; last30: number };
  /** Trailing 60 days, oldest first. */
  daily: TokenDay[];
  /** Every day with usage, oldest first, however long ago: what a year's calendar is drawn from. */
  dated: TokenDay[];
  /**
   * Days with no usage of their own whose logs still name models, oldest first: a tool's own
   * daily figures put those tokens on a neighbouring day. A period counts their models, so a
   * logged response inside it is never left out, and nothing else reads them.
   */
  modelOnly: { date: string; byModel: Record<string, number> }[];
  /** Calendar years with dated usage, newest first. */
  years: TokenYear[];
  monthly: { month: string; total: number; byTool: Record<string, number> }[];
  /**
   * Logged responses month by month, oldest first. Only logs name a model, so a month's models
   * can cover less than its total.
   */
  logged: LoggedMonth[];
  /** Logged counts by date, independent of a provider's reconciled daily total. */
  breakdowns: Record<string, Breakdown>;
  /** Lifetime tokens from before a tool's daily records begin. */
  undated: number;
  last30: { total: number; fresh: number; perCommit: number | null };
  firstDay: string | null;
  activeDays: number;
  peak: { date: string; total: number } | null;
  cacheShare: number;
}

/**
 * The public GitHub profile, as the agent read it. Unlike the rest of the metrics it's free
 * text, but it's what anyone can already see on GitHub. Agents before it don't send it.
 */
export interface GitHubProfile {
  name: string | null;
  bio: string | null;
  company: string | null;
  location: string | null;
  hireable: boolean;
  status: { emoji: string | null; message: string | null; busy: boolean } | null;
}

export interface ProfileStatus {
  label: string;
  emoji: string | null;
  tone: 'open' | 'hiring' | 'freelance' | 'busy' | 'neutral';
}

/** The profile header: what the owner wrote on the website, and their GitHub profile for the rest. */
export interface ProfileMetrics {
  login: string;
  name: string | null;
  title: string | null;
  company: string | null;
  location: string | null;
  bio: string | null;
  status: ProfileStatus | null;
  /** A data: URL, because an SVG inside an <img> can't load images from elsewhere. Only set for drawing. */
  avatar: string | null;
}

export interface GitHubMetrics {
  login: string;
  memberSince: string;
  /** Added after the original snapshot. Never infer a year's languages or hours from lifetime rows. */
  activity?: {
    through: string;
    timezone: string;
    weekly: number;
    previous7: number;
    years: { year: number; languages: { name: string; count: number }[]; hours: number[]; bestStreak: number }[];
  };
  profile?: GitHubProfile;
  counts: {
    commits: number;
    pulls: number;
    merged: number;
    issues: number;
    reviews: number;
    comments: number;
    calendar: number;
    attributed: number;
  };
  /** `calendar` is the year's total on the GitHub graph, including what can't be itemized. */
  thisYear: { year: number; commits: number; pulls: number; issues: number; reviews: number; calendar: number };
  commitsLast30: number;
  months: string[];
  monthly: { commits: number[]; pulls: number[]; issues: number[]; reviews: number[] };
  years: { year: number; commits: number; pulls: number; issues: number; reviews: number; calendar: number; hidden: number }[];
  /** year -> 12 monthly commit-and-PR-and-review counts; drives the long-range grid. */
  yearGrid: { year: number; months: number[] }[];
  scopes: Record<Scope, { commits: number; pulls: number; issues: number; reviews: number }>;
  rhythm: {
    buckets: BucketRow[];
    punch: number[][];
    weekdays: number[];
    peak: { weekday: number; hour: number; count: number } | null;
    persona: string;
    total: number;
  };
  coauthors: {
    rows: CoauthorMetricRow[];
    coauthored: number;
    solo: number;
    soloShare: number;
    privatePeople: number;
    byKind: { ai: number; bot: number; person: number };
  };
  languages: LanguageRow[];
  languageTotals: Record<'personal' | 'org' | 'external' | 'gist', number>;
  churn: {
    rows: ChurnRow[];
    add: number;
    del: number;
    docs: { add: number; del: number };
    skipped: number;
    bulk: { commits: number; lines: number };
    monthly: { month: string; add: number; del: number }[];
  };
  pulse: {
    streak: number;
    bestStreak: number;
    activeDaysYear: number;
    busiest: { date: string; count: number } | null;
    aiCommits: number;
    aiShare: number;
    aiAgents: { name: string; count: number }[];
    aiShareRecent: number;
    mergeRate: number;
    mergeHours: number | null;
    reviewHours: number | null;
    kinds: { name: string; count: number }[];
    avgCommitSize: number | null;
    stars: number;
    followers: number;
    organizations: number;
  };
  coverage: Coverage;
}

export interface Metrics {
  generatedDate: string;
  timezone: string;
  profile: ProfileMetrics;
  github: GitHubMetrics | null;
  tokens: TokenMetrics | null;
  /** The place on the public board, for the images that show it. Left out where nothing ranks the profile. */
  rank?: RankMetrics | null;
}

