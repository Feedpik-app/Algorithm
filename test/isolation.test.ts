import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

// Why this file exists.
//
// This package is the half of Feedpik a local-first desktop client has to run on
// its own machine, and what makes that possible is a negative promise: it
// depends on nothing. That promise is not hard to keep on any given day. It is
// hard to keep across a year of edits by someone who has not read docs/20 §11.4
// — including a future me. A sentence in a design document does not fail a
// build. This does.
//
// The drift it exists to catch is gradual and always locally reasonable: one
// `import { db }` to read a weight that already sits in a table, one
// `process.env` to gate an experiment, one small helper borrowed from the app.
// None of those is worth arguing about alone, and after four of them "we can
// extract this later" has quietly stopped being true, with no single commit to
// blame for it.
//
// It also guards a public artefact. packages/ranking is mirrored one-way to
// github.com/Feedpik-app/Algorithm, so this test travels with it and keeps the
// "Zero dependencies" line in package.json honest for readers who have no way to
// verify it themselves.
//
// If one of these fails, the fix is nearly always to pass the value in as an
// argument rather than reach for it. The one legitimate way past is to decide
// deliberately that this package no longer has to run off-server, and that
// decision belongs in docs/20 before it belongs here.

const HERE = dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = join(HERE, '..');
const SRC_ROOT = join(PACKAGE_ROOT, 'src');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return entry.name.endsWith('.ts') ? [full] : [];
  });
}

const FILES = sourceFiles(SRC_ROOT);

test('src is not empty, so the checks below are actually checking something', () => {
  assert.ok(FILES.length > 0, 'found no .ts files under src/ — the guard would pass vacuously');
});

test('package.json declares no runtime dependencies', () => {
  const manifest = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8')) as Record<string, unknown>;

  // devDependencies are fine: they build and test the package, and never reach
  // anyone importing it. The other three all end up installed alongside it.
  for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
    const value = manifest[field] as Record<string, unknown> | undefined;
    assert.ok(
      value === undefined || Object.keys(value).length === 0,
      `package.json gained "${field}" (${Object.keys(value ?? {}).join(', ')}). This package is published as ` +
        'Feedpik\'s open algorithm and vendored into clients that cannot install a tree; pass the value in instead.',
    );
  }
});

test('every import stays inside the package', () => {
  // Deliberately stricter than "no third-party packages": node: builtins are
  // barred too. Not because they are a dependency — they are not — but because
  // the point of this package is that the same code runs on a server, in a
  // desktop client, and potentially in a browser. `node:crypto` is the one that
  // actually comes up (hashBucket in the app uses it for experiment buckets), and
  // if that logic ever moves in here it should arrive as a pure-JS hash rather
  // than quietly ruling out half the targets.
  const specifier = /(?:from|import)\s*\(?\s*['"]([^'"]+)['"]|require\(\s*['"]([^'"]+)['"]\s*\)/g;

  for (const file of FILES) {
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(specifier)) {
      const target = match[1] ?? match[2];
      if (!target) continue;
      assert.ok(
        target.startsWith('./') || target.startsWith('../'),
        `${relative(PACKAGE_ROOT, file)} imports "${target}". Only relative imports within this package are ` +
          'allowed — see the note at the top of this file.',
      );
    }
  }
});

test('no server-side entanglement', () => {
  // A blunt substring scan, and blunt is the point: these three are the specific
  // shapes the drift takes here. Configuration must arrive as an argument
  // (RankingPolicy already exists for exactly that), scoring must never know
  // which tenant it is running for, and the database is the app's business.
  //
  // Nothing in src/ mentions any of these today, comments included, so a hit is
  // a real change rather than prose. If a comment ever legitimately needs to
  // discuss one, reword it — a guard that gets exceptions carved into it is a
  // guard that stops being read.
  const forbidden: Array<[string, string]> = [
    ['process.env', 'read configuration from the RankingPolicy argument instead'],
    ['tenantId', 'scoring is tenant-agnostic on purpose; the caller filters candidates'],
    ['drizzle', 'the database belongs to the app, not to the ranking core'],
  ];

  for (const file of FILES) {
    const source = readFileSync(file, 'utf8');
    for (const [needle, why] of forbidden) {
      assert.ok(!source.includes(needle), `${relative(PACKAGE_ROOT, file)} references "${needle}" — ${why}.`);
    }
  }
});

test('every test file is actually wired into the test script', () => {
  // Found the hard way while adding this file. `--test test/` discovers nothing
  // under Node 20 (its default pattern does not match .ts), so the package's own
  // test script had been passing vacuously — 0 tests, exit 0 — and CI only
  // worked because it named ranking.test.ts explicitly. Both now list their
  // files, which is deterministic and needs no shell globbing on Windows, and
  // this check is what stops the next file from being silently skipped the same
  // way.
  //
  // It can only cover package.json. A new test file has to be added in THREE
  // places -- here, .github/workflows/ci.yml, and scripts/sync-algorithm.mjs --
  // and the other two live outside this package, which is mirrored on its own to
  // github.com/Feedpik-app/Algorithm. Reaching for them would make this test fail
  // in the public repo, where those paths do not exist. So the list stays a
  // comment; treat it as the signpost this assertion cannot be.
  const manifest = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8')) as { scripts?: Record<string, string> };
  const script = manifest.scripts?.test ?? '';

  for (const name of readdirSync(HERE).filter((entry) => entry.endsWith('.test.ts'))) {
    assert.ok(
      script.includes(name),
      `test/${name} exists but the "test" script does not run it. Add it there and to the ` +
        'test:ranking step in .github/workflows/ci.yml.',
    );
  }
});
