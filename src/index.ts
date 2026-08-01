/**
 * @feedpik/ranking — the ranking core Feedpik runs in production.
 *
 * Pure functions only: no I/O, no network, no database, no dependencies.
 * Everything the ranking reads is passed in as an argument, and every score
 * carries a `reason` trace explaining how it was reached.
 */

export { scoreArticle, containsTerm } from './score';
export { applyDiversityRerank, splitByDiversityCaps } from './diversity';
export { applyExperimentPolicy, normalizeExperimentVariant, resolveExperiment } from './experiments';
export type { ResolveExperimentOptions } from './experiments';
export type {
  ExperimentState,
  ExperimentVariant,
  FeedbackCounts,
  RankedItem,
  RankingDiversity,
  RankingEmbedding,
  RankingExperiments,
  RankingInput,
  RankingPolicy,
  RankingProfile,
  RankingResult,
  RankingWeights,
} from './types';
