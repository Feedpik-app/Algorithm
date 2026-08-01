// Shapes the ranking core reads. Deliberately structural: the Feedpik server
// passes its own richer policy/profile objects, which satisfy these types.

export type RankingWeights = {
  recency: number;
  interestMatch: number;
  blockedTopicPenalty: number;
  sourcePreference: number;
  languagePreference: number;
  negativeFeedbackPenalty: number;
  savedBoost: number;
};

export type RankingDiversity = {
  enabled: boolean;
  authorDecay: number;
  sourceDecay: number;
  floor: number;
  maxPerAuthor: number;
  maxPerSource: number;
};

export type RankingEmbedding = {
  enabled: boolean;
  weight: number;
  minSimilarity: number;
  topK: number;
};

export type RankingExperiments = {
  enabled: boolean;
  controlShare: number;
  diversityShare: number;
  embeddingShare: number;
  hybridShare: number;
};

/** The subset of a recommendation policy that affects ordering. */
export type RankingPolicy = {
  weights: RankingWeights;
  diversity: RankingDiversity;
  embedding: RankingEmbedding;
  experiments: RankingExperiments;
};

/** Explicit, user-visible preferences. No behavioral history lives here. */
export type RankingProfile = {
  tags: Array<{ name: string; weight: number; source?: string }>;
  blockedTopics: Array<{ name: string; weight: number; source?: string }>;
  sourcePreferences: Array<{ source: string; weight: number; reason?: string }>;
  /**
   * Per-byline preference, which a feed-level one cannot express: a reader
   * following a multi-author publication usually wants two or three of its
   * writers, not the masthead.
   */
  authorPreferences?: Array<{ author: string; weight: number; reason?: string }>;
  languagePreferences: string[];
};

/** Per-feed engagement tallies the caller derives from its own store. */
export type FeedbackCounts = {
  savedByFeed: Map<string, number>;
  likedByFeed: Map<string, number>;
  negativeByFeed: Map<string, number>;
  /**
   * Articles from this feed the reader actually stayed on, by whatever dwell
   * threshold the caller considers "read rather than glanced at". Optional so
   * a caller with no dwell instrumentation keeps working unchanged.
   *
   * This is the one strong signal that costs the reader nothing to produce —
   * opening something and staying four minutes says more than a like, and far
   * more than the binary read flag it is derived from.
   */
  engagedByFeed?: Map<string, number>;
};

/** The article fields scoring actually looks at. */
export type RankingInput = {
  id: string;
  feedId: string;
  feedTitle: string;
  feedUrl: string;
  title: string;
  summary: string | null;
  /** Byline, when the feed supplies one. Matched against authorPreferences. */
  author?: string | null;
  language: string | null;
  publishedAt: Date | null;
  createdAt: Date;
  feedCategory: string | null;
  folder: string | null;
};

/** Scoring output: the number plus a full trace of how it was reached. */
export type RankingResult = {
  score: number;
  baseScore: number;
  embeddingSimilarity: number | null;
  diversityFactor: number;
  feedbackBoost: number;
  /** Human-readable trace, e.g. ["recency:18", "interest:ai:6.0", "blocked:crypto:-20.0"]. */
  reason: string[];
};

/** Minimum shape diversity reranking needs from an already-scored item. */
export type RankedItem = {
  feedId: string;
  author: string | null;
  score: number;
  diversityFactor: number;
  reason: string[];
};

export type ExperimentVariant = 'control' | 'diversity' | 'embedding' | 'hybrid';

export type ExperimentState = {
  enabled: boolean;
  variant: ExperimentVariant;
  bucket: number;
  label: string;
};
