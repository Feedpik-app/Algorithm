import assert from 'node:assert/strict';
import test from 'node:test';

import { applyDiversityRerank, applyExperimentPolicy, containsTerm, normalizeExperimentVariant, resolveExperiment, scoreArticle, splitByDiversityCaps } from '../src/index';
import type { FeedbackCounts, RankedItem, RankingInput, RankingPolicy, RankingProfile } from '../src/index';

const NOW = Date.UTC(2026, 0, 1, 12, 0, 0);

function makePolicy(overrides: Partial<RankingPolicy> = {}): RankingPolicy {
  return {
    weights: {
      recency: 1,
      interestMatch: 1,
      blockedTopicPenalty: 1,
      sourcePreference: 1,
      languagePreference: 1,
      negativeFeedbackPenalty: 1,
      savedBoost: 1,
    },
    diversity: { enabled: false, authorDecay: 0.85, sourceDecay: 0.8, floor: 0.35, maxPerAuthor: 3, maxPerSource: 4 },
    embedding: { enabled: false, weight: 0.5, minSimilarity: 0.2, topK: 50 },
    experiments: { enabled: false, controlShare: 100, diversityShare: 0, embeddingShare: 0, hybridShare: 0 },
    ...overrides,
  };
}

function makeProfile(overrides: Partial<RankingProfile> = {}): RankingProfile {
  return { tags: [], blockedTopics: [], sourcePreferences: [], languagePreferences: [], ...overrides };
}

function makeArticle(overrides: Partial<RankingInput> = {}): RankingInput {
  return {
    id: 'a1',
    feedId: 'f1',
    feedTitle: 'Example Feed',
    feedUrl: 'https://example.com/feed.xml',
    title: 'A quiet post about nothing',
    summary: null,
    language: 'en',
    publishedAt: new Date(NOW),
    createdAt: new Date(NOW),
    feedCategory: null,
    folder: null,
    ...overrides,
  };
}

const NO_FEEDBACK: FeedbackCounts = { savedByFeed: new Map(), likedByFeed: new Map(), negativeByFeed: new Map() };

test('a brand-new article gets the full recency bonus', () => {
  const result = scoreArticle(makeArticle(), makePolicy(), makeProfile(), null, NO_FEEDBACK, NOW);
  assert.equal(result.score, 80);
  assert.deepEqual(result.reason, ['recency:30']);
});

test('recency decays logarithmically and never goes negative', () => {
  const day = scoreArticle(makeArticle({ publishedAt: new Date(NOW - 24 * 36e5) }), makePolicy(), makeProfile(), null, NO_FEEDBACK, NOW);
  const year = scoreArticle(makeArticle({ publishedAt: new Date(NOW - 8760 * 36e5) }), makePolicy(), makeProfile(), null, NO_FEEDBACK, NOW);

  assert.ok(day.score < 80 && day.score > 50, `expected decay, got ${day.score}`);
  assert.equal(year.score, 50, 'a year-old article keeps the base score, never less');
});

test('a blocked topic outweighs an equal-weight interest', () => {
  const article = makeArticle({ title: 'Rust tooling meets crypto trading' });
  const profile = makeProfile({
    tags: [{ name: 'rust', weight: 5 }],
    blockedTopics: [{ name: 'crypto', weight: 5 }],
  });

  const result = scoreArticle(article, makePolicy(), profile, null, NO_FEEDBACK, NOW);

  assert.equal(result.score, 80 + 15 - 100);
  assert.deepEqual(result.reason, ['recency:30', 'interest:rust:15.0', 'blocked:crypto:-100.0']);
});

test('interest weight is clamped so one tag cannot dominate', () => {
  const profile = makeProfile({ tags: [{ name: 'rust', weight: 9999 }] });
  const result = scoreArticle(makeArticle({ title: 'Rust everywhere' }), makePolicy(), profile, null, NO_FEEDBACK, NOW);

  assert.equal(result.score, 80 + 30, 'clamped to weight 10 → 30 points');
});

test('matching looks at summary, feed category, and folder too', () => {
  const profile = makeProfile({ tags: [{ name: 'databases', weight: 1 }] });
  const viaFolder = scoreArticle(makeArticle({ folder: 'Databases' }), makePolicy(), profile, null, NO_FEEDBACK, NOW);
  const viaSummary = scoreArticle(makeArticle({ summary: 'On DATABASES and locking' }), makePolicy(), profile, null, NO_FEEDBACK, NOW);

  assert.equal(viaFolder.score, 83);
  assert.equal(viaSummary.score, 83);
});

test('off-preference language is penalized, preferred language is not', () => {
  const profile = makeProfile({ languagePreferences: ['en'] });
  const english = scoreArticle(makeArticle({ language: 'en' }), makePolicy(), profile, null, NO_FEEDBACK, NOW);
  const german = scoreArticle(makeArticle({ language: 'de' }), makePolicy(), profile, null, NO_FEEDBACK, NOW);

  assert.equal(english.score, 80);
  assert.equal(german.score, 70);
});

test('feedback boosts are capped at five events per feed', () => {
  const five: FeedbackCounts = { savedByFeed: new Map([['f1', 5]]), likedByFeed: new Map(), negativeByFeed: new Map() };
  const fifty: FeedbackCounts = { savedByFeed: new Map([['f1', 50]]), likedByFeed: new Map(), negativeByFeed: new Map() };

  const a = scoreArticle(makeArticle(), makePolicy(), makeProfile(), null, five, NOW);
  const b = scoreArticle(makeArticle(), makePolicy(), makeProfile(), null, fifty, NOW);

  assert.equal(a.score, b.score);
  assert.equal(a.score, 80 + 45);
});

test('saving a feed counts for more than liking it', () => {
  const saved: FeedbackCounts = { savedByFeed: new Map([['f1', 1]]), likedByFeed: new Map(), negativeByFeed: new Map() };
  const liked: FeedbackCounts = { savedByFeed: new Map(), likedByFeed: new Map([['f1', 1]]), negativeByFeed: new Map() };

  const bySave = scoreArticle(makeArticle(), makePolicy(), makeProfile(), null, saved, NOW);
  const byLike = scoreArticle(makeArticle(), makePolicy(), makeProfile(), null, liked, NOW);

  assert.ok(bySave.score > byLike.score, 'a save is a claim on future attention; a like is a reaction');
});

test('dwell counts as engagement, between a like and a save', () => {
  const dwelt: FeedbackCounts = { savedByFeed: new Map(), likedByFeed: new Map(), negativeByFeed: new Map(), engagedByFeed: new Map([['f1', 1]]) };
  const saved: FeedbackCounts = { savedByFeed: new Map([['f1', 1]]), likedByFeed: new Map(), negativeByFeed: new Map() };
  const liked: FeedbackCounts = { savedByFeed: new Map(), likedByFeed: new Map([['f1', 1]]), negativeByFeed: new Map() };

  const byDwell = scoreArticle(makeArticle(), makePolicy(), makeProfile(), null, dwelt, NOW);
  const bySave = scoreArticle(makeArticle(), makePolicy(), makeProfile(), null, saved, NOW);
  const byLike = scoreArticle(makeArticle(), makePolicy(), makeProfile(), null, liked, NOW);

  assert.ok(byDwell.score > byLike.score);
  assert.ok(byDwell.score < bySave.score);
  assert.ok(byDwell.reason.some((r) => r.startsWith('dwell_feedback:')));
});

test('a caller with no dwell instrumentation is unaffected', () => {
  const withoutField: FeedbackCounts = { savedByFeed: new Map(), likedByFeed: new Map(), negativeByFeed: new Map() };

  const result = scoreArticle(makeArticle(), makePolicy(), makeProfile(), null, withoutField, NOW);

  assert.equal(result.score, 80);
  assert.ok(!result.reason.some((r) => r.startsWith('dwell_feedback:')));
});

test('a source preference matches by feed id, title, or url', () => {
  const article = makeArticle({ feedId: 'feed-uuid-1', feedTitle: 'Example Feed', feedUrl: 'https://example.com/feed.xml' });

  // How the feedback loop stores it — this is the case that was silently inert.
  const byId = scoreArticle(article, makePolicy(), makeProfile({ sourcePreferences: [{ source: 'feed-uuid-1', weight: 4 }] }), null, NO_FEEDBACK, NOW);
  // How a person or an agent writes it.
  const byTitle = scoreArticle(article, makePolicy(), makeProfile({ sourcePreferences: [{ source: 'Example' }] .map((s) => ({ ...s, weight: 4 })) }), null, NO_FEEDBACK, NOW);
  const byUrl = scoreArticle(article, makePolicy(), makeProfile({ sourcePreferences: [{ source: 'example.com', weight: 4 }] }), null, NO_FEEDBACK, NOW);
  const unrelated = scoreArticle(article, makePolicy(), makeProfile({ sourcePreferences: [{ source: 'other-uuid', weight: 4 }] }), null, NO_FEEDBACK, NOW);

  assert.equal(byId.score, 80 + 8, 'weight 4 x 2');
  assert.equal(byTitle.score, 80 + 8);
  assert.equal(byUrl.score, 80 + 8);
  assert.equal(unrelated.score, 80);
});

test('author preference matches the exact byline, not a substring of it', () => {
  const profile = makeProfile({ authorPreferences: [{ author: 'Tom', weight: 4 }] });

  const exact = scoreArticle(makeArticle({ author: 'Tom' }), makePolicy(), profile, null, NO_FEEDBACK, NOW);
  const collides = scoreArticle(makeArticle({ author: 'Tomson Reuters' }), makePolicy(), profile, null, NO_FEEDBACK, NOW);
  const absent = scoreArticle(makeArticle({ author: null }), makePolicy(), profile, null, NO_FEEDBACK, NOW);

  assert.equal(exact.score, 80 + 12, 'weight 4 x 3');
  assert.ok(exact.reason.some((r) => r.startsWith('author:Tom:')));
  assert.equal(collides.score, 80, 'a longer name containing it is a different person');
  assert.equal(absent.score, 80);
});

test('author preference outweighs a source preference of the same weight', () => {
  const byAuthor = scoreArticle(
    makeArticle({ author: 'Ann' }),
    makePolicy(),
    makeProfile({ authorPreferences: [{ author: 'Ann', weight: 3 }] }),
    null,
    NO_FEEDBACK,
    NOW,
  );
  const bySource = scoreArticle(
    makeArticle({ author: 'Ann' }),
    makePolicy(),
    makeProfile({ sourcePreferences: [{ source: 'Example Feed', weight: 3 }] }),
    null,
    NO_FEEDBACK,
    NOW,
  );

  assert.ok(byAuthor.score > bySource.score, 'picking a writer is a narrower statement than picking a publication');
});

test('embedding similarity below the threshold is reported but not applied', () => {
  const policy = makePolicy({ embedding: { enabled: true, weight: 0.5, minSimilarity: 0.4, topK: 50 } });

  const below = scoreArticle(makeArticle(), policy, makeProfile(), 0.3, NO_FEEDBACK, NOW);
  const above = scoreArticle(makeArticle(), policy, makeProfile(), 0.5, NO_FEEDBACK, NOW);

  assert.equal(below.score, 80);
  assert.deepEqual(below.reason, ['recency:30', 'embedding:0.300']);
  assert.equal(above.score, 80 + 25);
});

test('embedding is ignored entirely when disabled', () => {
  const result = scoreArticle(makeArticle(), makePolicy(), makeProfile(), 0.99, NO_FEEDBACK, NOW);
  assert.equal(result.score, 80);
  assert.equal(result.embeddingSimilarity, null);
});

test('scoring is pure: same inputs, same output, inputs untouched', () => {
  const article = makeArticle({ title: 'Rust' });
  const policy = makePolicy();
  const profile = makeProfile({ tags: [{ name: 'rust', weight: 3 }] });
  const before = JSON.stringify({ article, policy, profile });

  const first = scoreArticle(article, policy, profile, null, NO_FEEDBACK, NOW);
  const second = scoreArticle(article, policy, profile, null, NO_FEEDBACK, NOW);

  assert.deepEqual(first, second);
  assert.equal(JSON.stringify({ article, policy, profile }), before);
});

test('diversity rerank pushes down repeats from the same source', () => {
  const policy = makePolicy({ diversity: { enabled: true, authorDecay: 0.85, sourceDecay: 0.8, floor: 0.35, maxPerAuthor: 3, maxPerSource: 4 } });
  const items: RankedItem[] = [
    { feedId: 'loud', author: 'Ann', score: 100, diversityFactor: 1, reason: [] },
    { feedId: 'loud', author: 'Ann', score: 98, diversityFactor: 1, reason: [] },
    { feedId: 'quiet', author: 'Bo', score: 90, diversityFactor: 1, reason: [] },
  ];

  const ranked = applyDiversityRerank(items, policy);

  assert.deepEqual(
    ranked.map((item) => item.feedId),
    ['loud', 'quiet', 'loud'],
    'the second post from the loud feed falls below the quiet one',
  );
  assert.equal(ranked[0].diversityFactor, 1);
  assert.ok(ranked[2].reason.includes('diversity:0.680'));
});

test('the diversity floor stops decay from zeroing a source out', () => {
  const policy = makePolicy({ diversity: { enabled: true, authorDecay: 0.5, sourceDecay: 0.5, floor: 0.4, maxPerAuthor: 3, maxPerSource: 4 } });
  const items: RankedItem[] = Array.from({ length: 6 }, (_unused, index) => ({
    feedId: 'loud',
    author: 'Ann',
    score: 100 - index,
    diversityFactor: 1,
    reason: [],
  }));

  const ranked = applyDiversityRerank(items, policy);

  assert.ok(ranked.every((item) => item.diversityFactor >= 0.4));
});

test('source caps stop a few prolific feeds from filling the whole page', () => {
  const policy = makePolicy({ diversity: { enabled: true, authorDecay: 0.85, sourceDecay: 0.8, floor: 0.35, maxPerAuthor: 10, maxPerSource: 3 } });
  // Three busy feeds, 20 articles each — the shape of a reader who follows a
  // handful of high-volume sources. Decay alone would still hand them the page.
  const items: RankedItem[] = ['a', 'b', 'c'].flatMap((feedId, feedIndex) =>
    Array.from({ length: 20 }, (_unused, index) => ({
      feedId,
      author: null,
      score: 100 - feedIndex - index * 0.1,
      diversityFactor: 1,
      reason: [],
    })),
  );

  const { kept, overflow } = splitByDiversityCaps(items, policy);

  assert.equal(kept.length, 9, 'three sources at three slots each');
  assert.equal(overflow.length, 51, 'the rest spills over rather than disappearing');
  assert.equal(kept.length + overflow.length, items.length, 'nothing is dropped');
  for (const feedId of ['a', 'b', 'c']) {
    assert.equal(kept.filter((item) => item.feedId === feedId).length, 3);
  }
});

test('a null author counts as one voice, so maxPerAuthor also caps an anonymous feed', () => {
  const policy = makePolicy({ diversity: { enabled: true, authorDecay: 0.85, sourceDecay: 0.8, floor: 0.35, maxPerAuthor: 2, maxPerSource: 5 } });
  const items: RankedItem[] = Array.from({ length: 6 }, (_unused, index) => ({
    feedId: 'anon',
    author: null,
    score: 100 - index,
    diversityFactor: 1,
    reason: [],
  }));

  const { kept } = splitByDiversityCaps(items, policy);

  assert.equal(kept.length, 2, 'the tighter author cap wins for a feed without bylines');
});

test('disabled diversity leaves the caps off entirely', () => {
  const policy = makePolicy({ diversity: { enabled: false, authorDecay: 0.85, sourceDecay: 0.8, floor: 0.35, maxPerAuthor: 1, maxPerSource: 1 } });
  const items: RankedItem[] = Array.from({ length: 4 }, (_unused, index) => ({
    feedId: 'same',
    author: 'Ann',
    score: 100 - index,
    diversityFactor: 1,
    reason: [],
  }));

  const { kept, overflow } = splitByDiversityCaps(items, policy);

  assert.equal(kept.length, 4);
  assert.equal(overflow.length, 0);
});

test('disabled diversity is a plain score sort that does not mutate the input', () => {
  const items: RankedItem[] = [
    { feedId: 'a', author: null, score: 10, diversityFactor: 1, reason: [] },
    { feedId: 'b', author: null, score: 30, diversityFactor: 1, reason: [] },
  ];

  const ranked = applyDiversityRerank(items, makePolicy());

  assert.deepEqual(ranked.map((item) => item.score), [30, 10]);
  assert.deepEqual(items.map((item) => item.score), [10, 30]);
});

test('experiment assignment walks the shares in order', () => {
  const policy = makePolicy({
    experiments: { enabled: true, controlShare: 40, diversityShare: 30, embeddingShare: 20, hybridShare: 10 },
  });

  assert.equal(resolveExperiment(policy, { bucket: 0 }).variant, 'control');
  assert.equal(resolveExperiment(policy, { bucket: 39 }).variant, 'control');
  assert.equal(resolveExperiment(policy, { bucket: 40 }).variant, 'diversity');
  assert.equal(resolveExperiment(policy, { bucket: 69 }).variant, 'diversity');
  assert.equal(resolveExperiment(policy, { bucket: 70 }).variant, 'embedding');
  assert.equal(resolveExperiment(policy, { bucket: 90 }).variant, 'hybrid');
});

test('shares that leave a remainder fall back to control', () => {
  const policy = makePolicy({ experiments: { enabled: true, controlShare: 10, diversityShare: 10, embeddingShare: 0, hybridShare: 0 } });
  const state = resolveExperiment(policy, { bucket: 95 });

  assert.equal(state.variant, 'control');
  assert.equal(state.label, 'fallback:control');
});

test('experiments disabled means control, regardless of bucket or override', () => {
  const state = resolveExperiment(makePolicy(), { bucket: 99, override: 'hybrid' });
  assert.deepEqual(state, { enabled: false, variant: 'control', bucket: 0, label: 'disabled' });
});

test('a valid override wins; an invalid one is ignored', () => {
  const policy = makePolicy({ experiments: { enabled: true, controlShare: 100, diversityShare: 0, embeddingShare: 0, hybridShare: 0 } });

  assert.equal(resolveExperiment(policy, { bucket: 5, override: ' Hybrid ' }).variant, 'hybrid');
  assert.equal(resolveExperiment(policy, { bucket: 5, override: 'nonsense' }).variant, 'control');
  assert.equal(normalizeExperimentVariant('nonsense'), null);
});

test('experiment policies are derived without mutating the saved policy', () => {
  const policy = makePolicy();
  const hybrid = applyExperimentPolicy(policy, 'hybrid');

  assert.equal(hybrid.diversity.enabled, true);
  assert.equal(hybrid.embedding.enabled, true);
  assert.equal(hybrid.embedding.weight, 0.5 * 1.15);
  assert.equal(policy.diversity.enabled, false, 'the reader keeps their own settings');
  assert.equal(policy.embedding.weight, 0.5);
});

test('applyExperimentPolicy preserves fields it does not know about', () => {
  const policy = { ...makePolicy(), llmPrompt: 'keep me', filters: { minScore: 12 } };
  const next = applyExperimentPolicy(policy, 'diversity');

  assert.equal(next.llmPrompt, 'keep me');
  assert.equal(next.filters.minScore, 12);
});

test('the control variant changes nothing about the policy', () => {
  const policy = makePolicy();
  assert.deepEqual(applyExperimentPolicy(policy, 'control'), policy);
});

test('interest terms match whole words, not fragments of other words', () => {
  const profile = makeProfile({ tags: [{ name: 'ai', weight: 5 }] });
  const policy = makePolicy();

  const real = scoreArticle(makeArticle({ title: 'The AI boom continues' }), policy, profile, null, NO_FEEDBACK, NOW);
  // Every one of these scored a full interest boost before word boundaries.
  const said = scoreArticle(makeArticle({ title: 'He said nothing' }), policy, profile, null, NO_FEEDBACK, NOW);
  const detail = scoreArticle(makeArticle({ title: 'A detail emerges' }), policy, profile, null, NO_FEEDBACK, NOW);
  const chain = scoreArticle(makeArticle({ title: 'Supply chain report' }), policy, profile, null, NO_FEEDBACK, NOW);

  assert.equal(real.score, 80 + 15, 'weight 5 x 3');
  assert.equal(said.score, 80);
  assert.equal(detail.score, 80);
  assert.equal(chain.score, 80);
});

test('containsTerm handles punctuation, multi-word terms, and non-Latin scripts', () => {
  assert.equal(containsTerm('the ai, explained', 'ai'), true, 'comma is a boundary');
  assert.equal(containsTerm('"ai"', 'ai'), true, 'quotes are boundaries');
  assert.equal(containsTerm('ai', 'ai'), true, 'whole string');
  assert.equal(containsTerm('openai releases', 'ai'), false, 'not a suffix of another word');
  assert.equal(containsTerm('ai-native tools', 'ai'), true, 'hyphen is a boundary');
  assert.equal(containsTerm('artificial intelligence research', 'artificial intelligence'), true);
  assert.equal(containsTerm('人工智能的进展', '人工智能'), true, 'CJK keeps substring semantics');
  assert.equal(containsTerm('anything', ''), false);
});

test('base score is the article on its own, without anything about the reader', () => {
  const many = makeProfile({ tags: Array.from({ length: 7 }, (_u, i) => ({ name: `topic-${i}`, weight: 1 })) });

  const withTags = scoreArticle(makeArticle(), makePolicy(), many, null, NO_FEEDBACK, NOW);
  const without = scoreArticle(makeArticle(), makePolicy(), makeProfile(), null, NO_FEEDBACK, NOW);

  assert.equal(withTags.baseScore, without.baseScore, 'the NUMBER of interests is not a property of the article');
  assert.equal(withTags.baseScore, 80);
});

test('language preference matches on the subtag, not the exact tag', () => {
  // Feeds report the same language a dozen ways; the reader types one of them.
  const wantsChinese = makeProfile({ languagePreferences: ['zh-CN'] });
  const policy = makePolicy();

  const zhCn = scoreArticle(makeArticle({ language: 'zh-cn' }), policy, wantsChinese, null, NO_FEEDBACK, NOW);
  const zhHans = scoreArticle(makeArticle({ language: 'zh-hans' }), policy, wantsChinese, null, NO_FEEDBACK, NOW);
  const zhUnderscore = scoreArticle(makeArticle({ language: 'zh_CN' }), policy, wantsChinese, null, NO_FEEDBACK, NOW);
  const english = scoreArticle(makeArticle({ language: 'en-US' }), policy, wantsChinese, null, NO_FEEDBACK, NOW);

  assert.equal(zhCn.score, 80, 'zh-cn is what the reader asked for');
  assert.equal(zhHans.score, 80);
  assert.equal(zhUnderscore.score, 80);
  assert.equal(english.score, 70, 'and English is the one that should be penalised');
});

test('an English reader is not penalised by regional variants', () => {
  const wantsEnglish = makeProfile({ languagePreferences: ['en'] });
  const policy = makePolicy();

  for (const tag of ['en', 'en-US', 'en-us', 'en-GB', 'en_gb']) {
    const result = scoreArticle(makeArticle({ language: tag }), policy, wantsEnglish, null, NO_FEEDBACK, NOW);
    assert.equal(result.score, 80, `${tag} should count as English`);
  }

  const chinese = scoreArticle(makeArticle({ language: 'zh-CN' }), policy, wantsEnglish, null, NO_FEEDBACK, NOW);
  assert.equal(chinese.score, 70);
});
