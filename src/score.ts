import type { FeedbackCounts, RankingInput, RankingPolicy, RankingProfile, RankingResult } from './types';

/**
 * Score one article. Pure: same inputs → same output, apart from `now`, which
 * is injectable so callers can make scoring fully deterministic in tests.
 *
 * Every contribution is appended to `reason`, so a score can always be
 * explained back to the reader term by term.
 */
export function scoreArticle(
  article: RankingInput,
  policy: RankingPolicy,
  profile: RankingProfile,
  candidateSimilarity: number | null,
  feedbackCounts: FeedbackCounts,
  now: number = Date.now(),
): RankingResult {
  const reason: string[] = [];
  let score = 50;

  // Recency: decays logarithmically, so "hours old" matters far more than
  // "days old" — and never goes negative.
  const publishedAt = article.publishedAt ?? article.createdAt;
  const ageHours = Math.max((now - publishedAt.getTime()) / 36e5, 0);
  const recencyScore = Math.max(0, 30 - Math.log1p(ageHours) * 8) * policy.weights.recency;
  score += recencyScore;
  reason.push(`recency:${Math.round(recencyScore)}`);

  const text = `${article.title} ${article.summary ?? ''} ${article.feedCategory ?? ''} ${article.folder ?? ''}`.toLowerCase();

  // Topics the reader asked for more of. Weight is clamped so one entry can
  // never dominate the ranking.
  for (const tag of profile.tags ?? []) {
    if (text.includes(tag.name.toLowerCase())) {
      const boost = Math.max(Math.min(tag.weight, 10), -10) * 3 * policy.weights.interestMatch;
      score += boost;
      reason.push(`interest:${tag.name}:${boost.toFixed(1)}`);
    }
  }

  // Topics the reader asked for less of — a much heavier lever than interests,
  // so "less of X" is felt immediately.
  for (const blockedTopic of profile.blockedTopics ?? []) {
    if (text.includes(blockedTopic.name.toLowerCase())) {
      const penalty = Math.max(blockedTopic.weight, 1) * 20 * policy.weights.blockedTopicPenalty;
      score -= penalty;
      reason.push(`blocked:${blockedTopic.name}:-${penalty.toFixed(1)}`);
    }
  }

  // A source entry is matched three ways because it is written two ways: the
  // feedback loop stores a feed id, while anything a person or an agent types
  // is a name or a URL fragment. Without the id comparison the learned half
  // never matches anything at all — an id never appears inside a title or a
  // URL — so every preference the reader earned by saving and liking was
  // silently inert.
  for (const sourcePreference of profile.sourcePreferences ?? []) {
    const key = sourcePreference.source;
    const matches =
      article.feedId === key || article.feedUrl.includes(key) || article.feedTitle.toLowerCase().includes(key.toLowerCase());

    if (matches) {
      const boost = Math.max(Math.min(sourcePreference.weight, 10), -10) * 2 * policy.weights.sourcePreference;
      score += boost;
      reason.push(`source:${sourcePreference.source}:${boost.toFixed(1)}`);
    }
  }

  // Byline preference. Matched on the exact author string rather than a
  // substring: bylines are short and collide badly ("Tom" would hit "Thomson"),
  // and unlike a topic there is no partial-credit reading of a name.
  const articleAuthor = article.author?.trim().toLowerCase() ?? '';
  if (articleAuthor) {
    for (const authorPreference of profile.authorPreferences ?? []) {
      if (articleAuthor === authorPreference.author.trim().toLowerCase()) {
        // Weighted above a source: picking a writer is a narrower statement
        // than picking a publication, so it should survive being outvoted by
        // one.
        const boost = Math.max(Math.min(authorPreference.weight, 10), -10) * 3 * policy.weights.sourcePreference;
        score += boost;
        reason.push(`author:${authorPreference.author}:${boost.toFixed(1)}`);
      }
    }
  }

  if (profile.languagePreferences?.length && article.language && !profile.languagePreferences.includes(article.language)) {
    const penalty = 10 * policy.weights.languagePreference;
    score -= penalty;
    reason.push(`language:${article.language}:-${penalty.toFixed(1)}`);
  }

  // Learned feedback, per feed. Capped at 5 events so a long history cannot
  // lock a source permanently at the top (or bottom).
  //
  // Saving outranks liking here, which is the opposite of the usual social
  // ordering. In a reader they mean different things: a like is a reaction, a
  // save is "I intend to come back to this" — an actual claim on the reader's
  // future attention, and the better predictor of what they want more of.
  const savedCount = feedbackCounts.savedByFeed.get(article.feedId) ?? 0;
  if (savedCount > 0) {
    const boost = Math.min(savedCount, 5) * 9 * policy.weights.savedBoost;
    score += boost;
    reason.push(`saved_feedback:+${boost.toFixed(1)}`);
  }

  const likedCount = feedbackCounts.likedByFeed.get(article.feedId) ?? 0;
  if (likedCount > 0) {
    const boost = Math.min(likedCount, 5) * 6 * policy.weights.savedBoost;
    score += boost;
    reason.push(`liked_feedback:+${boost.toFixed(1)}`);
  }

  // Time actually spent reading. Ranked below an explicit save and above a
  // like: staying with an article is a costlier signal than tapping a heart,
  // but it is inferred rather than stated, so it should not outrank the reader
  // saying so outright.
  const engagedCount = feedbackCounts.engagedByFeed?.get(article.feedId) ?? 0;
  if (engagedCount > 0) {
    const boost = Math.min(engagedCount, 5) * 7 * policy.weights.savedBoost;
    score += boost;
    reason.push(`dwell_feedback:+${boost.toFixed(1)}`);
  }

  const negativeCount = feedbackCounts.negativeByFeed.get(article.feedId) ?? 0;
  if (negativeCount > 0) {
    const penalty = Math.min(negativeCount, 5) * 8 * policy.weights.negativeFeedbackPenalty;
    score -= penalty;
    reason.push(`negative_feedback:-${penalty.toFixed(1)}`);
  }

  // Semantic similarity to the reader's interest vector, when the caller
  // supplies one. Below the threshold it is reported but not applied.
  let embeddingSimilarity: number | null = null;
  if (policy.embedding.enabled && candidateSimilarity !== null) {
    const similarity = candidateSimilarity;
    embeddingSimilarity = Math.round(similarity * 1000) / 1000;
    if (similarity >= policy.embedding.minSimilarity) {
      const boost = similarity * 100 * policy.embedding.weight;
      score += boost;
      reason.push(`embedding:${embeddingSimilarity.toFixed(3)}:+${boost.toFixed(1)}`);
    } else {
      reason.push(`embedding:${embeddingSimilarity.toFixed(3)}`);
    }
  }

  return {
    score: Math.round(score * 100) / 100,
    baseScore: Math.round((50 + recencyScore + (profile.tags?.length ?? 0)) * 100) / 100,
    embeddingSimilarity,
    diversityFactor: 1,
    feedbackBoost:
      Math.round(
        ((savedCount * 1.5 + likedCount + engagedCount * 1.2) * policy.weights.savedBoost - negativeCount * policy.weights.negativeFeedbackPenalty) * 100,
      ) / 100,
    reason,
  };
}
