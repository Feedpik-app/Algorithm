import type { RankedItem, RankingPolicy } from './types';

/**
 * Split candidates into the ones that fit under the per-source / per-author
 * caps and the ones that spill over.
 *
 * `applyDiversityRerank` only *decays* a repeat source's score. That spreads a
 * dominant feed out, but it cannot stop it: with a floor of 0.45 a prolific
 * source still outscores whatever it is competing against, so a reader who
 * follows three busy feeds sees nothing else. These caps are the hard limit —
 * `maxPerSource`/`maxPerAuthor` have always been in the policy, and this is
 * what finally enforces them.
 *
 * Overflow is returned rather than dropped, so callers can append it below the
 * capped head and keep every item reachable further down the list.
 */
export function splitByDiversityCaps<T extends RankedItem>(candidates: T[], policy: RankingPolicy): { kept: T[]; overflow: T[] } {
  const maxPerSource = policy.diversity.maxPerSource;
  const maxPerAuthor = policy.diversity.maxPerAuthor;

  if (!policy.diversity.enabled || (maxPerSource <= 0 && maxPerAuthor <= 0)) {
    return { kept: [...candidates], overflow: [] };
  }

  const sourceCounts = new Map<string, number>();
  const authorCounts = new Map<string, number>();
  const kept: T[] = [];
  const overflow: T[] = [];

  for (const candidate of [...candidates].sort((left, right) => right.score - left.score)) {
    const sourceKey = candidate.feedId;
    // Same rule as the rerank: a feed without bylines counts as one voice.
    const authorKey = candidate.author?.trim().toLowerCase() || candidate.feedId;
    const sourceCount = sourceCounts.get(sourceKey) ?? 0;
    const authorCount = authorCounts.get(authorKey) ?? 0;

    if ((maxPerSource > 0 && sourceCount >= maxPerSource) || (maxPerAuthor > 0 && authorCount >= maxPerAuthor)) {
      overflow.push(candidate);
      continue;
    }

    kept.push(candidate);
    sourceCounts.set(sourceKey, sourceCount + 1);
    authorCounts.set(authorKey, authorCount + 1);
  }

  return { kept, overflow };
}

/**
 * Re-rank so one author or source cannot monopolise the top of the feed.
 *
 * Each repeat from the same author/source multiplies that item's score by a
 * decay factor, bounded below by `floor` — so a dominant source is spread out
 * rather than deleted. With diversity disabled this is a plain score sort.
 *
 * Returns new objects; the input array is not mutated.
 */
export function applyDiversityRerank<T extends RankedItem>(candidates: T[], policy: RankingPolicy): T[] {
  if (!policy.diversity.enabled || candidates.length === 0) {
    return [...candidates].sort((left, right) => right.score - left.score);
  }

  const authorCounts = new Map<string, number>();
  const sourceCounts = new Map<string, number>();

  const reranked = [...candidates]
    .sort((left, right) => right.score - left.score)
    .map((candidate) => {
      // Anonymous items fall back to their feed, so a feed without bylines is
      // still capped as one voice.
      const authorKey = candidate.author?.trim().toLowerCase() || candidate.feedId;
      const sourceKey = candidate.feedId;
      const authorCount = authorCounts.get(authorKey) ?? 0;
      const sourceCount = sourceCounts.get(sourceKey) ?? 0;

      const authorFactor = Math.pow(policy.diversity.authorDecay, authorCount);
      const sourceFactor = Math.pow(policy.diversity.sourceDecay, sourceCount);
      const diversityFactor = Math.max(policy.diversity.floor, authorFactor * sourceFactor);
      const score = Math.round(candidate.score * diversityFactor * 100) / 100;

      authorCounts.set(authorKey, authorCount + 1);
      sourceCounts.set(sourceKey, sourceCount + 1);

      return {
        ...candidate,
        score,
        diversityFactor: Math.round(diversityFactor * 1000) / 1000,
        reason: [...candidate.reason, `diversity:${diversityFactor.toFixed(3)}`],
      };
    });

  return reranked.sort((left, right) => right.score - left.score);
}
