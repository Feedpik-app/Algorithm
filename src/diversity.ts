import type { RankedItem, RankingPolicy } from './types';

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
