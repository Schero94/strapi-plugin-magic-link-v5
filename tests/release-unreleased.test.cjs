'use strict';

/**
 * Release pipeline contract: the local semantic-release plugin
 * scripts/release-unreleased.mjs generates the release notes and runs after
 * @semantic-release/changelog. Its behaviour, including a real semantic-release
 * run, is covered by tests/release-notes.test.mjs.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const root = join(__dirname, '..');
const readText = (file) => readFileSync(join(root, file), 'utf8');

test('semantic-release generates the notes with the local plugin after the changelog plugin', () => {
  const config = JSON.parse(readText('.releaserc.json'));
  assert.deepEqual(config.branches, ['main']);
  // No tagFormat: the default v${version} matches the existing tags.
  assert.equal(config.tagFormat, undefined);
  const names = config.plugins.map((plugin) => (Array.isArray(plugin) ? plugin[0] : plugin));
  assert.deepEqual(names, [
    '@semantic-release/commit-analyzer',
    '@semantic-release/changelog',
    './scripts/release-unreleased.mjs',
    '@semantic-release/npm',
    '@semantic-release/github',
    '@semantic-release/git',
  ]);
});

test('CHANGELOG.md has at most one [Unreleased] section and it sits above every release', () => {
  const text = readText('CHANGELOG.md');
  const headings = text.match(/^## \[Unreleased\]/gm) || [];
  assert.ok(headings.length <= 1);
  if (headings.length === 1) {
    assert.ok(text.indexOf('## [Unreleased]') < text.search(/^#{1,2} \[\d/m));
  }
});
