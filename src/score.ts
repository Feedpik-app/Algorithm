import type { FeedbackCounts, RankingInput, RankingPolicy, RankingProfile, RankingResult } from './types';

/** Latin letters and digits — the characters that continue a word. */
function isWordCharacter(character: string): boolean {
  if (!character) return false;
  const code = character.charCodeAt(0);
  return (code >= 97 && code <= 122) || (code >= 48 && code <= 57);
}

const ASCII_ONLY = /^[\x00-\x7F]*$/;

/**
 * Whether `haystack` contains `needle` as a whole word.
 *
 * A plain substring test is what this replaced, and it made short terms
 * actively harmful: "ai" fires on "said", "detail" and "chain", so the term a
 * reader is most likely to type is the one that works least. Scoring is
 * per-candidate and per-term, so this walks the string instead of building a
 * regex — thousands of candidates times dozens of terms is not the place to
 * compile patterns.
 *
 * Scripts without word separators (CJK) keep substring semantics: there are no
 * boundaries to find, and requiring them would break matching entirely.
 * Multi-word terms work either way — only the two outer edges are checked.
 */
export function containsTerm(haystack: string, needle: string): boolean {
  const term = needle.trim().toLowerCase();
  if (!term) return false;
  if (!ASCII_ONLY.test(term)) return haystack.includes(term);

  let from = 0;
  for (;;) {
    const at = haystack.indexOf(term, from);
    if (at === -1) return false;

    const before = at === 0 ? '' : haystack[at - 1];
    const after = at + term.length >= haystack.length ? '' : haystack[at + term.length];
    if (!isWordCharacter(before) && !isWordCharacter(after)) return true;

    from = at + 1;
  }
}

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
    if (containsTerm(text, tag.name)) {
      const boost = Math.max(Math.min(tag.weight, 10), -10) * 3 * policy.weights.interestMatch;
      score += boost;
      reason.push(`interest:${tag.name}:${boost.toFixed(1)}`);
    }
  }

  // Topics the reader asked for less of — a much heavier lever than interests,
  // so "less of X" is felt immediately.
  for (const blockedTopic of profile.blockedTopics ?? []) {
    if (containsTerm(text, blockedTopic.name)) {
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

  // Compared on the primary subtag, lowercased. Feeds report the same language
  // as en-US, en-us, en-GB, zh-cn, zh-CN, zh_cn and zh-hans, so an exact string
  // match fails for almost everything: a reader asking for "zh-CN" was
  // penalising the Chinese articles they wanted, along with everything else,
  // leaving items with no language at all as the only unpenalised ones.
  if (profile.languagePreferences?.length && article.language) {
    const primary = (tag: string) => tag.trim().toLowerCase().split(/[-_]/)[0];
    const preferred = profile.languagePreferences.map(primary).filter(Boolean);
    const actual = primary(article.language);

    if (actual && preferred.length > 0 && !preferred.includes(actual)) {
      const penalty = 10 * policy.weights.languagePreference;
      score -= penalty;
      reason.push(`language:${article.language}:-${penalty.toFixed(1)}`);
    }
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
    // Base score is recency on top of the flat 50 — what the article scores
    // before anything about this particular reader is applied.
    baseScore: Math.round((50 + recencyScore) * 100) / 100,
    embeddingSimilarity,
    diversityFactor: 1,
    feedbackBoost:
      Math.round(
        ((savedCount * 1.5 + likedCount + engagedCount * 1.2) * policy.weights.savedBoost - negativeCount * policy.weights.negativeFeedbackPenalty) * 100,
      ) / 100,
    reason,
  };
}
