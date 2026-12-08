/**
 * Release notes contract for scripts/release-unreleased.mjs: the hand-written
 * [Unreleased] section of CHANGELOG.md reaches the GitHub release body and the
 * CHANGELOG entry exactly once, with the optional Summary and Action
 * subsections on top. The last test runs the real semantic-release pipeline
 * (commit analyzer, changelog, this plugin, git) against a local bare
 * repository and records the notes a publish plugin receives, which is what
 * @semantic-release/github uses as the release body.
 *
 * This file is identical in every plugin repository of the workbench.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const pluginPath = join(root, 'scripts', 'release-unreleased.mjs');
const plugin = await import('../scripts/release-unreleased.mjs');
const silent = { log() {}, warn() {}, error() {}, success() {} };

const count = (text, part) => text.split(part).length - 1;

const TRAILER = 'Co-authored-by: Someone <someone@example.test>';
const OLD_ENTRY = '## [1.0.0](x) (2026-01-01)\n\n* old\n';
const COMPARE = 'https://github.com/example/plugin/compare/v1.0.0...v1.0.1';
const GENERATED = [
  '## [1.0.1](https://example.test/compare/v1.0.0...v1.0.1) (2026-12-08)\n\n',
  '\n### Bug Fixes\n\n',
  '* **api:** keep the session ([abc1234](https://example.test/commit/abc1234))\n\n',
  `${TRAILER}\n\n\n\n`,
].join('');

const STRUCTURED = `### Summary

Sessions now survive a restart.

### Action

Rebuild the admin panel.

### Fixed

* Sessions are kept after a restart.

### Security
`;

test('.releaserc.json lets this plugin generate the notes and fold the CHANGELOG after the changelog plugin', () => {
  const config = JSON.parse(readFileSync(join(root, '.releaserc.json'), 'utf8'));
  const names = config.plugins.map((entry) => (Array.isArray(entry) ? entry[0] : entry));
  assert.ok(
    !names.includes('@semantic-release/release-notes-generator'),
    'the plugin calls the notes generator itself; listing it too would print the commits twice'
  );
  const own = names.indexOf('./scripts/release-unreleased.mjs');
  const changelog = names.indexOf('@semantic-release/changelog');
  assert.ok(own > changelog, 'must run after the changelog plugin');
  assert.ok(changelog > -1);
  assert.ok(own < names.indexOf('@semantic-release/git'), 'must run before the release commit');
  assert.ok(own < names.indexOf('@semantic-release/github'));
});

test('without Summary and Action the notes are the commit list followed by the section', () => {
  const { notes, changelog } = plugin.composeRelease({
    commitNotes: GENERATED,
    unreleased: '### Fixed\n\n* Detail.\n\n### Changed\n',
  });
  assert.equal(notes, changelog);
  assert.ok(notes.startsWith('## [1.0.1]'));
  assert.ok(notes.endsWith('### Fixed\n\n* Detail.\n'));
  assert.doesNotMatch(notes, /co-authored-by/i);
  assert.doesNotMatch(notes, /### Changed/, 'empty subsections are dropped');
  assert.doesNotMatch(notes, new RegExp(plugin.SUMMARY_TITLE));
});

test('without an [Unreleased] section the notes are the generated commit list', () => {
  const { notes } = plugin.composeRelease({ commitNotes: GENERATED });
  assert.ok(notes.startsWith('## [1.0.1]'));
  assert.ok(notes.trimEnd().endsWith('([abc1234](https://example.test/commit/abc1234))'));
});

test('Summary and Action become the two top sections of the release and stay out of the details', () => {
  const { notes, changelog } = plugin.composeRelease({
    commitNotes: GENERATED,
    unreleased: STRUCTURED,
  });
  assert.equal(
    notes,
    [
      "## What's in this release",
      'Sessions now survive a restart.',
      '## Do I need to do anything?',
      'Rebuild the admin panel.',
      '## Full changelog',
      '### Bug Fixes',
      '* **api:** keep the session ([abc1234](https://example.test/commit/abc1234))',
      '### Fixed',
      '* Sessions are kept after a restart.',
    ].join('\n\n') + '\n'
  );
  assert.ok(changelog.startsWith('## [1.0.1](https://example.test/compare/v1.0.0...v1.0.1)'));
  assert.match(changelog, /### What's in this release\n\nSessions now survive a restart\./);
  assert.match(changelog, /### Do I need to do anything\?\n\nRebuild the admin panel\./);
  for (const text of [notes, changelog]) {
    assert.equal(count(text, 'Sessions are kept after a restart.'), 1);
    assert.doesNotMatch(text, /### (Summary|Action|Security)/);
  }
});

test('a missing Action says nothing is required, unless the release breaks or migrates', () => {
  const summaryOnly = '### Summary\n\nFaster lists.\n\n### Changed\n\n* Faster.';
  const { notes } = plugin.composeRelease({ commitNotes: GENERATED, unreleased: summaryOnly });
  assert.match(notes, /## Do I need to do anything\?\n\nNothing is required\.\n/);

  const migrate = new RegExp(`\\n\\n${plugin.MIGRATION_ACTION.replace(/\./g, '\\.')}\\n`);
  for (const [unreleased, releaseType] of [
    [`${summaryOnly}\n\n### Migration\n\n1. Send a boolean.`, 'major'],
    [`${summaryOnly}\n\n### Breaking changes\n\n* Removed a route.`, 'minor'],
    [summaryOnly, 'major'],
  ]) {
    const result = plugin.composeRelease({ commitNotes: GENERATED, unreleased, releaseType });
    assert.match(result.notes, migrate);
  }
});

test('an Action without a Summary renders only the action and the full changelog', () => {
  const { notes } = plugin.composeRelease({
    commitNotes: GENERATED,
    unreleased: '### Action\n\nRun the migration.',
  });
  const top = '## Do I need to do anything?\n\nRun the migration.\n\n## Full changelog';
  assert.ok(notes.startsWith(top));
});

test('splitUnreleased finds the section above or below a release entry', () => {
  const release = '# [2.0.0](y) (2026-01-01)\n\n* old\n';
  const sample = `# Changelog\n\n## [Unreleased]\n\n### Fixed\n\n* x\n\n${release}`;
  assert.deepEqual(plugin.splitUnreleased(sample), {
    body: '### Fixed\n\n* x',
    rest: `# Changelog\n\n${release}`,
  });
  assert.deepEqual(plugin.splitUnreleased('## [1.0.0]\n'), { body: '', rest: '## [1.0.0]\n' });
});

/**
 * Runs generateNotes and the changelog plugin's prepare, then this plugin's
 * prepare, the way semantic-release does, including the regeneration after the
 * release commit.
 */
async function simulateRelease(cwd, changelogText, version) {
  await writeFile(join(cwd, 'CHANGELOG.md'), changelogText);
  const { prepare: changelogPrepare } = await import('@semantic-release/changelog');
  const nextRelease = { version, gitTag: `v${version}`, gitHead: 'b'.repeat(40), type: 'patch' };
  const context = {
    cwd,
    env: {},
    logger: silent,
    options: { repositoryUrl: 'https://github.com/example/plugin.git' },
    lastRelease: { version: '1.0.0', gitTag: 'v1.0.0', gitHead: 'a'.repeat(40) },
    commits: [
      {
        hash: 'c'.repeat(40),
        message: `fix(api): keep the session\n\n${TRAILER}`,
      },
    ],
    nextRelease,
  };
  const notes = await plugin.generateNotes({}, context);
  const withNotes = { ...context, nextRelease: { ...nextRelease, notes } };
  await changelogPrepare({ changelogTitle: '# Changelog' }, withNotes);
  await plugin.prepare({}, withNotes);
  const again = { ...withNotes, nextRelease: { ...withNotes.nextRelease } };
  const regenerated = await plugin.generateNotes({}, again);
  await plugin.prepare({}, withNotes);
  return { notes, regenerated, changelog: await readFile(join(cwd, 'CHANGELOG.md'), 'utf8') };
}

test('the CHANGELOG gets the section exactly once, also when prepare and notes run twice', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'release-notes-'));
  try {
    const { notes, regenerated, changelog } = await simulateRelease(
      cwd,
      `# Changelog\n\n## [Unreleased]\n\n${STRUCTURED}\n${OLD_ENTRY}`,
      '1.0.1'
    );
    assert.equal(regenerated, notes, 'regenerated notes after the release commit keep the section');
    assert.ok(notes.startsWith("## What's in this release"));
    assert.doesNotMatch(notes, /co-authored-by/i);
    assert.doesNotMatch(changelog, /\[Unreleased\]/);
    assert.ok(changelog.startsWith(`# Changelog\n\n## [1.0.1](${COMPARE})`));
    assert.equal(count(changelog, 'Sessions are kept after a restart.'), 1);
    assert.equal(count(changelog, 'Sessions now survive a restart.'), 1);
    assert.match(changelog, /^### What's in this release$/m);
    // The CHANGELOG uses the entry form with ### headings.
    assert.doesNotMatch(changelog, /^## What's in this release$/m);
    assert.equal(count(changelog, '* old'), 1);
    assert.ok(changelog.indexOf('## [1.0.1]') < changelog.indexOf('## [1.0.0]'));
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test('a CHANGELOG without [Unreleased] is left with only the generated entry', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'release-notes-'));
  try {
    const { notes, changelog } = await simulateRelease(cwd, `# Changelog\n\n${OLD_ENTRY}`, '1.0.2');
    assert.ok(notes.startsWith('## [1.0.2]'));
    assert.ok(changelog.startsWith(`# Changelog\n\n${notes.trim()}\n\n## [1.0.0]`));
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test('a real semantic-release run publishes the full section and commits it once to the CHANGELOG', async (t) => {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
  } catch {
    t.skip('git is not installed');
    return;
  }
  const dir = await mkdtemp(join(tmpdir(), 'release-notes-e2e-'));
  const remote = join(dir, 'remote.git');
  const cwd = join(dir, 'work');
  const env = {
    PATH: process.env.PATH,
    HOME: dir,
    GIT_CONFIG_GLOBAL: join(dir, 'gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Release Test',
    GIT_AUTHOR_EMAIL: 'release@example.test',
    GIT_COMMITTER_NAME: 'Release Test',
    GIT_COMMITTER_EMAIL: 'release@example.test',
  };
  const git = (...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
  try {
    const gitconfig = '[commit]\n\tgpgsign = false\n[tag]\n\tgpgsign = false\n';
    await writeFile(env.GIT_CONFIG_GLOBAL, gitconfig);
    execFileSync('git', ['init', '--quiet', '--bare', '--initial-branch=main', remote], { env });
    execFileSync('git', ['init', '--quiet', '--initial-branch=main', cwd], { env });
    const pkg = { name: 'fixture', version: '1.0.0', private: true };
    await writeFile(join(cwd, 'package.json'), `${JSON.stringify(pkg)}\n`);
    await writeFile(join(cwd, 'CHANGELOG.md'), `# Changelog\n\n${OLD_ENTRY}`);
    git('add', '.');
    git('commit', '--quiet', '-m', 'chore: initial commit');
    git('tag', 'v1.0.0');
    const pending = `# Changelog\n\n## [Unreleased]\n\n${STRUCTURED}\n${OLD_ENTRY}`;
    await writeFile(join(cwd, 'CHANGELOG.md'), pending);
    git('add', '.');
    git('commit', '--quiet', '-m', `fix(api): keep the session\n\n${TRAILER}`);
    git('remote', 'add', 'origin', remote);
    git('push', '--quiet', '--follow-tags', 'origin', 'main');

    const publishPlugin = join(dir, 'capture-publish.mjs');
    await writeFile(
      publishPlugin,
      `import { writeFile } from 'node:fs/promises';\nexport async function publish(_config, { nextRelease }) {\n  await writeFile(${JSON.stringify(join(dir, 'release-body.md'))}, nextRelease.notes);\n}\n`
    );
    const sink = new Writable({ write: (_chunk, _encoding, done) => done() });
    const { default: semanticRelease } = await import('semantic-release');
    const result = await semanticRelease(
      {
        ci: false,
        branches: ['main'],
        // The notes generator parses the repository URL, so use a file:// URL.
        repositoryUrl: pathToFileURL(remote).href,
        plugins: [
          '@semantic-release/commit-analyzer',
          ['@semantic-release/changelog', { changelogTitle: '# Changelog' }],
          pluginPath,
          publishPlugin,
          [
            '@semantic-release/git',
            {
              assets: ['CHANGELOG.md'],
              message: 'chore(release): ${nextRelease.version} [skip ci]\n\n${nextRelease.notes}',
            },
          ],
        ],
      },
      { cwd, env, stdout: sink, stderr: sink }
    );

    assert.equal(result.nextRelease.version, '1.0.1');
    const body = await readFile(join(dir, 'release-body.md'), 'utf8');
    assert.ok(body.startsWith("## What's in this release\n\nSessions now survive a restart."));
    assert.match(body, /## Do I need to do anything\?\n\nRebuild the admin panel\./);
    assert.match(body, /## Full changelog\n\n### Bug Fixes\n\n\* \*\*api:\*\* keep the session/);
    assert.equal(count(body, 'Sessions are kept after a restart.'), 1);
    assert.doesNotMatch(body, /co-authored-by/i);

    const committed = git('show', 'v1.0.1:CHANGELOG.md');
    assert.doesNotMatch(committed, /\[Unreleased\]/);
    assert.match(committed, /^# Changelog\n\n## \[?1\.0\.1/);
    assert.equal(count(committed, 'Sessions are kept after a restart.'), 1);
    assert.equal(count(committed, 'Sessions now survive a restart.'), 1);
    assert.equal(count(committed, '* old'), 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
