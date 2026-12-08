# Contributing

Use [Conventional Commits](https://www.conventionalcommits.org/) with the angular preset: `fix:` makes a patch release, `feat:` a minor one, and a `BREAKING CHANGE:` footer in the commit body a major one (`!` alone does not). `docs:`, `test:`, `ci:` and `chore:` do not release. Before you push, run `npm run lint`, `npm run format:check` and `npm test`.

## Release notes

semantic-release publishes from `main`. `scripts/release-unreleased.mjs` builds the GitHub release and the new CHANGELOG entry from two sources: the commit list (Conventional Commits) and the hand-written `## [Unreleased]` section at the top of `CHANGELOG.md`. Write that section in the pull request that makes the change:

```markdown
## [Unreleased]

### Summary

One or two plain-language paragraphs: what changes for someone who uses the plugin.

### Action

What users must do after updating, or "Nothing is required."

### Added

### Changed

### Fixed

### Security
```

- `### Summary` and `### Action` are optional. When either is present, the GitHub release starts with "What's in this release" and "Do I need to do anything?", followed by "Full changelog": the commit list and the rest of the section. Without them, the release shows the commit list followed by the section.
- A Summary without an Action renders "Nothing is required.", or a pointer to the migration steps when the release is major or the section has `### Breaking changes` or `### Migration`. Write the Action yourself whenever users must do something.
- Empty headings are dropped and `Co-authored-by:` trailers are removed.
- The release removes `[Unreleased]` from `CHANGELOG.md` and writes the text once, into the new version entry: version heading first, then the summary and the action as `###` sections. Keep exactly one `## [Unreleased]`, above the newest release.
- The plugin order in `.releaserc.json` matters. The script calls `@semantic-release/release-notes-generator` itself, so that plugin is not listed, and it runs after `@semantic-release/changelog`. `tests/release-notes.test.mjs` checks this and runs a real semantic-release release against a local repository.
- Commits that change only release tooling use `ci:` or `chore(release):`, which do not trigger a release.
