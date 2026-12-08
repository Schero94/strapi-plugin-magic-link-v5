/**
 * Local semantic-release plugin that writes the release notes: the commit list
 * of `@semantic-release/release-notes-generator` plus the hand-written
 * `## [Unreleased]` section of CHANGELOG.md.
 *
 * It replaces the notes generator in `.releaserc.json` and must be listed after
 * `@semantic-release/changelog` and before `@semantic-release/git`:
 *
 * - `generateNotes` calls the notes generator with the same options, adds the
 *   `[Unreleased]` section and removes `Co-authored-by:` trailers. The result is
 *   `nextRelease.notes`, which `@semantic-release/github` publishes as the
 *   release body and the git plugin uses in the release commit message.
 * - Optional `### Summary` and `### Action` subsections of `[Unreleased]` become
 *   "What's in this release" and "Do I need to do anything?" at the top of the
 *   GitHub release, followed by "Full changelog". Without them the notes are the
 *   commit list followed by the section, as before.
 * - `prepare` runs after `@semantic-release/changelog` has prepended the notes.
 *   It replaces that entry with the CHANGELOG form (version heading first) and
 *   removes the `[Unreleased]` section, so the text appears exactly once.
 *
 * semantic-release regenerates the notes after a prepare plugin creates a
 * commit (`@semantic-release/git`), when `[Unreleased]` is already gone from
 * CHANGELOG.md. The notes are therefore computed once per release and cached,
 * so the GitHub release still gets the full text. Plugins receive a deep copy
 * of the context, so changing `nextRelease.notes` inside a plugin has no
 * effect; all text changes happen in `generateNotes`.
 *
 * Checked against the installed semantic-release 25.0.9
 * (lib/definitions/plugins.js, lib/plugins/normalize.js),
 * @semantic-release/release-notes-generator 14.1.1, @semantic-release/changelog
 * 7.0.0 (lib/prepare.js) and @semantic-release/github 12.0.10
 * (`releaseBodyTemplate` defaults to `<%= nextRelease.notes %>`).
 *
 * @see https://semantic-release.gitbook.io/semantic-release/developer-guide/plugin
 */
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { generateNotes as generateCommitNotes } from '@semantic-release/release-notes-generator';

const HEADING = /^## \[Unreleased\][^\n]*\n?/m;
const NEXT_RELEASE = /^#{1,2} \[\d/m;
const VERSION_HEADING = /^#{1,2} [^\n]*\n?/;
const TRAILER = /^[ \t]*Co-authored-by:[^\n]*(?:\n|$)/gim;
const NEEDS_ACTION = /^###[ \t]+(?:Breaking changes|Migration)\b/im;

export const SUMMARY_TITLE = "What's in this release";
export const ACTION_TITLE = 'Do I need to do anything?';
export const FULL_TITLE = 'Full changelog';
export const NO_ACTION = 'Nothing is required.';
export const MIGRATION_ACTION = 'Yes. Follow the migration steps in the full changelog below.';
const NOTES_NOT_FOUND = 'Kept the CHANGELOG.md entry: the release notes were not found in it';

/** @type {Map<string, { notes: string, changelog: string }>} */
const releases = new Map();

const changelogPath = (cwd) => join(cwd, 'CHANGELOG.md');
const releaseKey = (cwd, nextRelease) => `${cwd}\n${nextRelease?.version ?? ''}`;
const joinBlocks = (blocks) => blocks.filter(Boolean).join('\n\n');

/**
 * Splits a changelog into the Unreleased body and the rest.
 *
 * @param {string} text - CHANGELOG.md content.
 * @returns {{ body: string, rest: string }} Unreleased body ('' when absent) and the changelog without it.
 */
export function splitUnreleased(text) {
  const heading = HEADING.exec(text);
  if (!heading) return { body: '', rest: text };
  const start = heading.index + heading[0].length;
  const next = text.slice(start).search(NEXT_RELEASE);
  const end = next === -1 ? text.length : start + next;
  return {
    body: text.slice(start, end).trim(),
    rest: (text.slice(0, heading.index) + text.slice(end)).replace(/^\s+/, ''),
  };
}

/**
 * Removes `Co-authored-by:` trailer lines and the blank lines they leave.
 *
 * @param {string} notes - Release notes.
 * @returns {string} Notes without co-author trailers.
 */
export function stripCoAuthorTrailers(notes) {
  if (typeof notes !== 'string') return notes;
  return notes
    .replace(TRAILER, '')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/\s+$/, '\n');
}

/**
 * Removes `###` headings that have no content before the next heading, such as
 * an empty `### Fixed` left in the `[Unreleased]` template.
 *
 * @param {string} body - Markdown section body.
 * @returns {string} Body without empty `###` subsections, trimmed.
 */
export function dropEmptySubsections(body) {
  return body
    .split(/(?=^#{2,3}[ \t])/m)
    .filter((part) => !/^###[ \t][^\n]*\s*$/.test(part))
    .join('')
    .trim();
}

/**
 * Takes a `### <name>` subsection (case-insensitive) out of a section body.
 *
 * @param {string} body - `[Unreleased]` body.
 * @param {string} name - Subsection title, for example `Summary`.
 * @returns {{ text: string, rest: string }} Subsection text ('' when absent) and the body without it.
 */
export function takeSubsection(body, name) {
  const heading = new RegExp(`^###[ \\t]+${name}[ \\t]*$`, 'im').exec(body);
  if (!heading) return { text: '', rest: body };
  const start = heading.index + heading[0].length;
  const next = body.slice(start).search(/^#{2,3}[ \t]/m);
  const end = next === -1 ? body.length : start + next;
  return {
    text: body.slice(start, end).trim(),
    rest: (body.slice(0, heading.index) + body.slice(end)).trim(),
  };
}

/**
 * Builds the release notes and the CHANGELOG entry.
 *
 * @param {object} input - Parts of the release.
 * @param {string} input.commitNotes - Output of the notes generator (version heading and commit list).
 * @param {string} [input.unreleased] - Body of the `[Unreleased]` section.
 * @param {string} [input.releaseType] - `major`, `minor` or `patch`.
 * @returns {{ notes: string, changelog: string }} GitHub release notes and the CHANGELOG entry.
 */
export function composeRelease({ commitNotes, unreleased = '', releaseType }) {
  const generated = stripCoAuthorTrailers(commitNotes || '').trim();
  const summary = takeSubsection(unreleased, 'Summary');
  const action = takeSubsection(summary.rest, 'Action');
  const details = dropEmptySubsections(action.rest);

  if (!summary.text && !action.text) {
    const notes = `${joinBlocks([generated, details])}\n`;
    return { notes, changelog: notes };
  }

  const heading = VERSION_HEADING.exec(generated);
  const versionHeading = heading ? heading[0].trim() : '';
  const commits = heading ? generated.slice(heading[0].length).trim() : generated;
  const needsAction = releaseType === 'major' || NEEDS_ACTION.test(details);
  const actionText = action.text || (needsAction ? MIGRATION_ACTION : NO_ACTION);

  const notes = joinBlocks([
    summary.text && `## ${SUMMARY_TITLE}\n\n${summary.text}`,
    `## ${ACTION_TITLE}\n\n${actionText}`,
    `## ${FULL_TITLE}`,
    commits,
    details,
  ]);
  const changelog = joinBlocks([
    versionHeading,
    summary.text && `### ${SUMMARY_TITLE}\n\n${summary.text}`,
    `### ${ACTION_TITLE}\n\n${actionText}`,
    commits,
    details,
  ]);
  return { notes: `${notes}\n`, changelog: `${changelog}\n` };
}

/**
 * semantic-release `generateNotes` step.
 *
 * @param {object} pluginConfig - Plugin options, passed on to the notes generator.
 * @param {{ cwd: string, nextRelease: { version: string, type?: string } }} context - semantic-release context.
 * @returns {Promise<string>} Release notes.
 * @throws {Error} When the notes generator fails or CHANGELOG.md cannot be read for a reason other than a missing file.
 * @sideeffect Reads CHANGELOG.md and caches the result for the release in this process.
 */
export async function generateNotes(pluginConfig, context) {
  const key = releaseKey(context.cwd, context.nextRelease);
  const cached = releases.get(key);
  if (cached) return cached.notes;

  const commitNotes = await generateCommitNotes(pluginConfig, context);
  let unreleased = '';
  try {
    unreleased = splitUnreleased(await readFile(changelogPath(context.cwd), 'utf8')).body;
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  const release = composeRelease({
    commitNotes,
    unreleased,
    releaseType: context.nextRelease?.type,
  });
  releases.set(key, release);
  return release.notes;
}

/**
 * semantic-release `prepare` step. Must run after `@semantic-release/changelog`.
 *
 * @param {object} _pluginConfig - Plugin options (unused).
 * @param {{ cwd: string, logger: { log: Function, warn?: Function }, nextRelease?: { version?: string, notes?: string } }} context - semantic-release context.
 * @returns {Promise<void>}
 * @throws {Error} When CHANGELOG.md cannot be read or written.
 * @sideeffect Rewrites CHANGELOG.md.
 */
export async function prepare(_pluginConfig, { cwd, logger, nextRelease }) {
  const file = changelogPath(cwd);
  const text = await readFile(file, 'utf8');
  let next = splitUnreleased(text).rest;

  const release = releases.get(releaseKey(cwd, nextRelease));
  const written = nextRelease?.notes?.trim();
  if (release && written && release.changelog.trim() !== written) {
    const at = next.indexOf(written);
    if (release.notes.trim() === written && at !== -1) {
      next = next.slice(0, at) + release.changelog.trim() + next.slice(at + written.length);
    } else {
      (logger.warn ?? logger.log)(NOTES_NOT_FOUND);
    }
  }

  if (next === text) return;
  await writeFile(file, next);
  logger.log('Folded the [Unreleased] section of CHANGELOG.md into the release');
}
