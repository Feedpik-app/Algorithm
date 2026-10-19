# @feedpik/ranking

The customizable article-ranking core behind [Feedpik](https://feedpik.com): preference-based
scoring, source and author diversity controls, and inspectable scoring traces. TypeScript,
MIT licensed, zero runtime dependencies.

The Feedpik server imports the source in `packages/ranking` from its application repository.
This public repository is a one-way mirror of that directory, not a separate reimplementation.

## What's in here

| Function | What it does |
| --- | --- |
| `scoreArticle` | Scores one article using a policy, profile, feedback counts, and optional similarity |
| `splitByDiversityCaps` | Separates a score-sorted set into items within source/author caps and overflow |
| `applyDiversityRerank` | Applies score decay to repeated authors and sources, then sorts by adjusted score |
| `resolveExperiment` | Assigns a reader to a ranking experiment variant by bucket |
| `applyExperimentPolicy` | Derives the policy a variant actually runs with |

`containsTerm` and `normalizeExperimentVariant` are also exported as helpers.

All functions are synchronous and perform no network or storage I/O. For reproducible scoring,
pass a fixed `now` to `scoreArticle`; if omitted, it reads `Date.now()`. The same package version
and complete inputs, including time and candidate order, produce the same results.

## Install

Build from source with Node.js 20 or later. TypeScript and the test runner are development
dependencies; the built package has no runtime dependencies.

```bash
git clone https://github.com/Feedpik-app/Algorithm.git
cd Algorithm
npm install
npm run build
```

To use it in another project, create a package archive after building:

```bash
npm pack
```

Then run `npm install /path/to/feedpik-ranking-0.1.0.tgz` in the consuming project, using the
archive path printed by `npm pack`. A Git checkout does not contain `dist/`; a direct Git
dependency install currently has no `prepare` script to build it automatically.

## Use

```ts
import {
  applyDiversityRerank,
  scoreArticle,
  splitByDiversityCaps,
  type FeedbackCounts,
  type RankingInput,
  type RankingPolicy,
  type RankingProfile,
} from '@feedpik/ranking';

const policy: RankingPolicy = {
  weights: {
    recency: 1,
    interestMatch: 1,
    blockedTopicPenalty: 1,
    sourcePreference: 1,
    languagePreference: 1,
    negativeFeedbackPenalty: 1,
    savedBoost: 1,
  },
  diversity: { enabled: true, authorDecay: 0.85, sourceDecay: 0.8, floor: 0.35, maxPerAuthor: 3, maxPerSource: 4 },
  embedding: { enabled: false, weight: 0.5, minSimilarity: 0.2, topK: 50 },
  experiments: { enabled: false, controlShare: 100, diversityShare: 0, embeddingShare: 0, hybridShare: 0 },
};

const profile: RankingProfile = {
  tags: [{ name: 'rust', weight: 6 }],
  blockedTopics: [{ name: 'crypto', weight: 3 }],
  sourcePreferences: [],
  languagePreferences: ['en'],
};

const feedbackCounts: FeedbackCounts = {
  savedByFeed: new Map(),
  likedByFeed: new Map(),
  negativeByFeed: new Map(),
  // Optional: per-feed counts of articles that met your reading-time threshold.
  engagedByFeed: new Map(),
};

const articles: RankingInput[] = [{
  id: 'article-1',
  feedId: 'feed-1',
  feedTitle: 'Example feed',
  feedUrl: 'https://example.com/feed',
  title: 'Getting started with Rust',
  summary: null,
  author: null,
  language: 'en',
  publishedAt: new Date('2026-10-19T08:00:00Z'),
  createdAt: new Date('2026-10-19T08:00:00Z'),
  feedCategory: null,
  folder: null,
}];

const now = Date.parse('2026-10-19T09:00:00Z');

const scored = articles.map((article) => ({
  ...article,
  author: article.author ?? null,
  ...scoreArticle(article, policy, profile, null, feedbackCounts, now),
}));

const { kept, overflow } = splitByDiversityCaps(scored, policy);
const ranked = [
  ...applyDiversityRerank(kept, policy),
  ...applyDiversityRerank(overflow, policy),
];

console.log(ranked[0].reason);
// [ 'recency:24', 'interest:rust:18.0', 'diversity:1.000' ]
```

`reason` contains signal labels and rounded contributions for inspection and testing. It is
returned to callers; the Feedpik reader does not currently display it on each article. Use the
returned numeric score rather than reconstructing an exact score from these rounded labels.

The example keeps items within the diversity caps ahead of overflow, without dropping overflow.
These caps apply to the `kept` group, not to every page of the combined list. Do not re-sort the
combined list globally if you want to preserve that grouping.

## How the score is built

Start at **50**, then:

- **Recency** — `max(0, 30 - log1p(ageHours) * 8) * weights.recency`. Logarithmic, so "a few
  hours old" matters much more than "a few days old", and it never goes negative.
- **Interest tags** — a matched topic adds `clamp(weight, -10, 10) * 3 * weights.interestMatch`.
  Matching uses title + summary + feed category + folder. ASCII terms check word boundaries
  using Latin letters and digits; non-ASCII terms use substring matching.
- **Blocked topics** — subtract `max(weight, 1) * 20 * weights.blockedTopicPenalty`. Deliberately
  much heavier than the interest boost: "show me less of this" should be felt immediately.
- **Source preferences** — `clamp(weight, -10, 10) * 2 * weights.sourcePreference`.
- **Author preferences** — an exact, case-insensitive author match adds
  `clamp(weight, -10, 10) * 3 * weights.sourcePreference`.
- **Language** — an off-preference language costs `10 * weights.languagePreference`.
  Regional variants are compared by primary language subtag; missing article language has
  no penalty.
- **Feedback counts**, per feed — saved adds `min(n, 5) * 9`, liked adds `min(n, 5) * 6`,
  and engaged reading adds `min(n, 5) * 7`, all multiplied by `weights.savedBoost`. Negative
  feedback subtracts `min(n, 5) * 8 * weights.negativeFeedbackPenalty`. Each count's scoring
  contribution is capped at 5 events. The caller supplies these counts; this package does
  not collect reading events or learn a profile itself.
- **Embedding similarity**, when enabled and above `minSimilarity` — `similarity * 100 * embedding.weight`.

For diversity controls, `splitByDiversityCaps` first separates items using `maxPerAuthor` and
`maxPerSource` when diversity is enabled. A non-positive cap means no limit for that dimension.
Overflow is returned separately for the caller to retain or handle as needed.

`applyDiversityRerank` then multiplies each item by
`max(floor, authorDecay^seenFromAuthor * sourceDecay^seenFromSource)` in descending score order,
and sorts by the adjusted scores. This decay alone does not enforce the caps or guarantee
that a dominant source cannot occupy the top positions. Items without an author use their
feed ID as the author key.

Reading time is used indirectly when the caller supplies `engagedByFeed`: it counts articles
that met the caller's reading-time threshold, rather than adding points for every extra second.
The core applies the supplied preference weights and feedback counts; it has no advertising
inputs or training objective that maximizes session length. Scoring rules are in
[`src/score.ts`](src/score.ts), and diversity rules are in [`src/diversity.ts`](src/diversity.ts).

## Scope and reproducibility

This package exposes the scoring, diversity, and experiment rules. It does not include feed
fetching, candidate selection and filtering, embedding generation or similarity calculation,
feedback aggregation, profile learning, or the application's blending of subscriptions and
discovery items. Those surrounding steps also affect what appears in a Feedpik feed.

You can reproduce this core's results locally with the same package version, ordered candidate
articles, effective policy, profile, feedback counts, similarities, and fixed `now`. If using
experiments, supply the same experiment options and apply the resulting variant's policy.
Exporting only a policy and profile is not enough to reproduce a live Feedpik feed.

The public source makes these rules inspectable and reusable. It does not independently
attest to which version is deployed on Feedpik's servers.

## Testing

```bash
npm test
```

## Contributing, and why this repo is read-mostly

**This is a one-way mirror.** The source of truth is `packages/ranking` inside Feedpik's
application repository. Updates are published from its main branch using `git subtree`.
The server imports that directory's source, so fixes are made upstream and then synced here.

Patches opened here are applied upstream before being synced back to this repository:

- **Bugs and questions** — open an issue. That is the fastest path and needs nothing from you but
  the report.
- **Patches** — still welcome, and still worth opening as a PR. Expect it to be credited and
  applied upstream, with a reference to the PR when it is synced back here.

## License

MIT
