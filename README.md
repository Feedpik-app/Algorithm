# @feedpik/ranking

The ranking core behind [Feedpik](https://feedpik.com) — the part that decides which article
goes above which. MIT licensed, zero dependencies, pure functions.

Feedpik's claim is that your feed ranking belongs to you: no engagement-maximizing black box,
no hidden promotion, every score explainable. This package is that claim in code. It is not a
reimplementation or a simplified illustration — the Feedpik server imports this exact module.

## What's in here

| Function | What it does |
| --- | --- |
| `scoreArticle` | Scores one article against a policy + profile, returning the score and a full reason trace |
| `applyDiversityRerank` | Re-ranks so one author or source can't monopolize the top |
| `resolveExperiment` | Assigns a reader to a ranking experiment variant by bucket |
| `applyExperimentPolicy` | Derives the policy a variant actually runs with |

Everything is synchronous and side-effect free. No network, no storage, no clock reads you
can't control (`scoreArticle` takes an optional `now`). Feed the same inputs in, get the same
ordering out — on your machine as on ours.

## Install

Not on npm yet. Until it is, install from source — the package has no dependencies, so this is
a clone and a build:

```bash
git clone https://github.com/Feedpik-app/Algorithm.git
cd Algorithm && npm install && npm run build
```

Or add it directly as a git dependency:

```bash
npm install github:Feedpik-app/Algorithm
```

## Use

```ts
import { applyDiversityRerank, scoreArticle } from '@feedpik/ranking';

const policy = {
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

const profile = {
  tags: [{ name: 'rust', weight: 6 }],
  blockedTopics: [{ name: 'crypto', weight: 3 }],
  sourcePreferences: [],
  languagePreferences: ['en'],
};

const feedbackCounts = { savedByFeed: new Map(), likedByFeed: new Map(), negativeByFeed: new Map() };

const scored = articles.map((article) => ({
  ...article,
  ...scoreArticle(article, policy, profile, null, feedbackCounts),
}));

const ranked = applyDiversityRerank(scored, policy);

console.log(ranked[0].reason);
// [ 'recency:24', 'interest:rust:18.0', 'diversity:1.000' ]
```

`reason` is the audit trail: every term that moved the score, in the order it was applied.
Feedpik shows it in the UI, and you can assert on it in your own tests.

## How the score is built

Start at **50**, then:

- **Recency** — `max(0, 30 - log1p(ageHours) * 8) * weights.recency`. Logarithmic, so "a few
  hours old" matters much more than "a few days old", and it never goes negative.
- **Interest tags** — a matched topic adds `clamp(weight, -10, 10) * 3 * weights.interestMatch`.
  Matching is a substring check over title + summary + feed category + folder.
- **Blocked topics** — subtract `max(weight, 1) * 20 * weights.blockedTopicPenalty`. Deliberately
  much heavier than the interest boost: "show me less of this" should be felt immediately.
- **Source preferences** — `clamp(weight, -10, 10) * 2 * weights.sourcePreference`.
- **Language** — an off-preference language costs `10 * weights.languagePreference`.
- **Learned feedback**, per feed — saved `min(n, 5) * 6`, liked `min(n, 5) * 9`, negative
  `min(n, 5) * 8`, each times its weight. Capped at 5 events so a long history can't
  permanently pin a source to the top or bottom.
- **Embedding similarity**, when enabled and above `minSimilarity` — `similarity * 100 * embedding.weight`.

Then `applyDiversityRerank` multiplies each item by
`max(floor, authorDecay^seenFromAuthor * sourceDecay^seenFromSource)` in descending score order,
so a prolific source gets spread down the list rather than removed.

There is no term for ad load, no term for "time spent", no term that rewards outrage, and no
term the reader can't see or turn off. That is the whole scoring surface — read `src/score.ts`,
it's about 100 lines.

## What open source here does and doesn't prove

**It doesn't prove the Feedpik server runs this code.** You can't verify someone else's
deployed binary; nobody can. Publishing the ranking core is not a mathematical proof.

What it does do:

- Makes the claim **checkable**. "We don't optimize for engagement" is now a statement about
  ~250 readable lines, not a marketing sentence. Anyone can read it and say whether it's true
  of this code.
- Makes divergence **expensive**. If the deployed ranking ever stopped matching what's published
  here, that's a discoverable, reputationally costly lie rather than an invisible product decision.
- Makes the ranking **portable**. Export your Feedpik policy and profile, run this package
  locally, and reproduce your own ordering without us.

The honest summary: transparency by accountability, not by cryptographic proof.

## Testing

```bash
npm test
```

## Contributing, and why this repo is read-mostly

**This is a one-way mirror.** The source of truth is `packages/ranking` inside Feedpik's own
repository, replayed here with `git subtree` on every release. That is deliberate: the server
imports the same directory it publishes, so the code you read here cannot quietly drift from the
code ranking your feed. A separately-maintained copy would eventually diverge, and that
divergence is exactly what open-sourcing this was meant to rule out.

The cost lands on contributions. A pull request opened here is not force-pushed away, but it also
cannot be merged in the usual sense — it has to be applied by hand upstream and will arrive back
in the next sync. So:

- **Bugs and questions** — open an issue. That is the fastest path and needs nothing from you but
  the report.
- **Patches** — still welcome, and still worth opening as a PR. Expect it to be credited and
  landed upstream rather than merged here, and expect the merge commit to say so.

## License

MIT
