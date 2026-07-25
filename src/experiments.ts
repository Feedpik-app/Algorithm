import type { ExperimentState, ExperimentVariant, RankingPolicy } from './types';

export function normalizeExperimentVariant(value?: string | null): ExperimentVariant | null {
  const normalized = value?.trim().toLowerCase();
  if (normalized === 'control' || normalized === 'diversity' || normalized === 'embedding' || normalized === 'hybrid') {
    return normalized;
  }
  return null;
}

export type ResolveExperimentOptions = {
  /**
   * A stable 0-99 bucket for this reader. How it is derived is the caller's
   * business — keep it deterministic per user so assignment doesn't flip
   * between requests.
   */
  bucket: number;
  /** Force a variant (debugging, support). Ignored when it isn't a known variant. */
  override?: string | null;
  /** Bucket to report when `override` applies. Defaults to `bucket`. */
  overrideBucket?: number;
};

/**
 * Assign the reader to a ranking experiment by bucket, walking the configured
 * shares in order. Shares summing to under 100 leave the remainder on control.
 */
export function resolveExperiment(policy: RankingPolicy, options: ResolveExperimentOptions): ExperimentState {
  if (!policy.experiments.enabled) {
    return { enabled: false, variant: 'control', bucket: 0, label: 'disabled' };
  }

  const explicit = normalizeExperimentVariant(options.override);
  if (explicit) {
    return { enabled: true, variant: explicit, bucket: options.overrideBucket ?? options.bucket, label: `override:${explicit}` };
  }

  const bucket = options.bucket;
  const shares = [
    { variant: 'control' as const, size: policy.experiments.controlShare },
    { variant: 'diversity' as const, size: policy.experiments.diversityShare },
    { variant: 'embedding' as const, size: policy.experiments.embeddingShare },
    { variant: 'hybrid' as const, size: policy.experiments.hybridShare },
  ];

  let cursor = 0;
  for (const share of shares) {
    cursor += share.size;
    if (bucket < cursor) {
      return { enabled: true, variant: share.variant, bucket, label: share.variant };
    }
  }

  return { enabled: true, variant: 'control', bucket, label: 'fallback:control' };
}

/**
 * Derive the policy a variant actually runs with. Returns a copy — the caller's
 * saved policy is never mutated, so the reader's own settings survive the test.
 */
export function applyExperimentPolicy<T extends RankingPolicy>(policy: T, variant: ExperimentVariant): T {
  const next: T = {
    ...policy,
    weights: { ...policy.weights },
    diversity: { ...policy.diversity },
    embedding: { ...policy.embedding },
    experiments: { ...policy.experiments },
  };

  if (variant === 'diversity' || variant === 'hybrid') {
    next.diversity = {
      ...next.diversity,
      enabled: true,
      authorDecay: Math.max(0.55, next.diversity.authorDecay - 0.08),
      sourceDecay: Math.max(0.5, next.diversity.sourceDecay - 0.08),
      floor: Math.min(next.diversity.floor, 0.4),
    };
  }

  if (variant === 'embedding' || variant === 'hybrid') {
    next.embedding = {
      ...next.embedding,
      enabled: true,
      weight: next.embedding.weight * 1.15,
      minSimilarity: next.embedding.minSimilarity * 0.9,
    };
  }

  return next;
}
