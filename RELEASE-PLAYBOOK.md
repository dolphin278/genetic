# Release playbook

Agent-executable guide for releasing `genetic` to npm. Publishing happens in
CI (`.github/workflows/publish.yml`) when a `v*` tag is pushed, through an npm
Trusted Publisher (OIDC): no npm token exists, and every release carries
provenance.

**A human approves every publish.** Prepare the release PR and the tag
command, then stop and ask the maintainer. Do not push a tag on your own:
only admins can create `v*` tags, and the `publish` job waits for the
maintainer's approval in the `npm-publish` environment.

Releases are cut from `master`. The 1.0 line lives on `v1-rewrite` until PR
#12 merges it into `master`; no release is tagged before that merge.

## Prerequisites

- `gh auth status` succeeds and you can push to `origin`
  (`github.com/dolphin278/genetic`).
- The repository is **public**: `npm publish --provenance` rejects a private
  source repository with `422 Unsupported ... visibility: "private"`.
- The Trusted Publisher is configured on npmjs.com (see
  [One-time setup](#one-time-setup)).
- `npm ci` succeeds; Node 22.12 or later; Bun as in `.bun-version`.

## Step 1 — Gather changes since the last release

```sh
git fetch --tags origin
# The first release has no earlier tag: fall back to the root commit.
LAST_TAG=$(git describe --tags --abbrev=0 --match 'v*' 2>/dev/null || git rev-list --max-parents=0 HEAD | tail -n 1)
echo "Last release: $LAST_TAG"
git log "${LAST_TAG}..HEAD" --format="%H %s%n%b" --no-merges
```

Read every subject and body. For 1.0.0 there is no earlier tag
(`git ls-remote --tags origin` printed nothing on 2026-12-04), so `LAST_TAG`
is the root commit and the log is the whole history: read the PRs merged
into `master` through #12 instead.

## Step 2 — Pick the version bump

Apply in priority order:

| signal                                                                    | bump           |
| ------------------------------------------------------------------------- | -------------- |
| a commit body has `BREAKING CHANGE:` or a subject ends in `!`             | major          |
| an export removed or renamed (`git diff "${LAST_TAG}..HEAD" -- src/*.ts`) | major          |
| a **trajectory change** (CHANGELOG section of that name)                  | at least minor |
| any `feat` commit                                                         | minor          |
| only `fix`, `docs`, `chore`, `refactor`, `perf`, `test`                   | patch          |

A trajectory change is any change in what a seeded run computes. Check for one
even if no commit says so:

```sh
git diff --stat "${LAST_TAG}..HEAD" -- 'examples/*.out'
```

Any changed `.out` file means a trajectory change, which must be listed in
`CHANGELOG.md`.

## Step 3 — Prepare the release PR

On a branch from `master`:

1. Set the version: `npm version <major|minor|patch> --no-git-tag-version`
   (or an explicit version such as `1.0.0`).
2. Move the `[Unreleased]` entries in `CHANGELOG.md` under the new version
   with today's date. Keep the sections: Breaking changes, Added, Fixed,
   Trajectory changes.
3. Run the gate locally and keep the output for the PR description:

   ```sh
   npm ci
   npm run verify
   npm run test:fuzz
   npm run test:stat
   scripts/smoke/run.sh all
   scripts/smoke/consumer.sh
   npm run pack-check
   ```

4. Open the PR, wait for CI green, and ask the maintainer to approve it and
   the publish. Merge only after that approval.

## Step 4 — Tag with the release notes

After the PR is merged and the maintainer has approved publishing:

```sh
git checkout master && git pull --ff-only
VERSION=$(node -p "require('./package.json').version")
# --cleanup=verbatim keeps the notes' `#` headings; plain -F strips them as comments.
git tag -a --cleanup=verbatim "v${VERSION}" -F <(sed -n "/^## \[${VERSION}\]/,/^## \[/p" CHANGELOG.md | sed '$d')
git show "v${VERSION}" --stat | head -40   # read the notes before pushing
```

## Step 5 — Push the tag (this publishes)

```sh
git push origin "v${VERSION}"
gh run watch "$(gh run list --workflow publish.yml --event push --branch "v${VERSION}" --limit 1 --json databaseId -q '.[0].databaseId')"
```

`publish.yml` has two jobs. `build` (no OIDC token) checks the tag is
`v` + the package.json version and is on `master`, then runs `npm ci`,
`npm run verify`, the golden smoke on node, bun and scriptc,
`scripts/smoke/consumer.sh` and `npm pack`, and uploads the tarball.
`publish` waits for the maintainer's approval in the `npm-publish`
environment, then publishes that tarball with `npm publish --provenance
--access public --ignore-scripts --tag <latest|next>`: `next` when the
version contains `-`, else `latest`.

## Step 6 — GitHub release

```sh
gh release create "v${VERSION}" --notes-from-tag --title "v${VERSION}"
```

## Step 7 — Verify

```sh
npm view genetic@"${VERSION}" version dist.attestations.url
npm view genetic dist-tags
TMP=$(mktemp -d) && cd "$TMP" && npm init -y >/dev/null && npm install "genetic@${VERSION}" && npm audit signatures
node --input-type=module -e 'import * as GA from "genetic/GA"; console.log(typeof GA.run)'
```

Done means: the version is on npm with an attestation, `npm audit signatures`
passes, and the import prints `function`.

## The 1.0.0 release (one-time)

- `0.3.1` stays the npm `latest` until 1.0.0 publishes. Pre-releases go out
  with `--tag next`, never `latest`. npm 11 refuses to publish a pre-release
  without an explicit `--tag` (it no longer makes it `latest`), so the
  `npm publish` line in `.github/workflows/publish.yml` must pass
  `--tag next` for a version containing `-`; check it before tagging any
  `-alpha`/`-rc` version.
- Before tagging 1.0.0, remove the "not on npm yet" notices from README.md
  and docs/examples.md and point "Try it" back at `npm install genetic`
  (`npm run pack-check` fails until both match the version). PR #12 must
  be merged first, so `master` (the default branch the gallery's
  `git clone` gets) holds 1.0.
  After publishing, run the README quickstart in an empty folder against
  `npm install genetic` (not a tarball): it must print `target 36 100`.
- After 1.0.0: close issues #8 and #10 and PR #7 with a link to the release
  and MIGRATION.md.
- Deprecating 0.x on npm needs the maintainer's explicit decision; see
  [Deprecate 0.x](#deprecate-0x).

## One-time setup

On npmjs.com, package `genetic` → Settings → Trusted Publisher → GitHub
Actions: owner `dolphin278`, repository `genetic`, workflow `publish.yml`,
environment `npm-publish`. The maintainer does this in the browser; an agent
cannot.

After the first OIDC publish succeeds and Step 7 passes, the maintainer sets
package `genetic` → Settings → Publishing access → "Require two-factor
authentication and disallow tokens". Trusted publishing keeps working;
token publishes stop.

## Deprecate 0.x

Only after 1.0.0 is `latest` and Step 7 passed for it. The maintainer runs
this with his own npm login and 2FA; an agent prepares the command and
stops:

```sh
npm deprecate genetic@"<1.0.0" "0.x is unmaintained; 1.0 is a rewrite: see https://github.com/dolphin278/genetic/blob/master/MIGRATION.md"
npm view genetic@0.3.1 deprecated   # prints the message
```

Undo: `npm deprecate genetic@"<1.0.0" ""`.

## A bad release

An npm version cannot be republished. Fix forward: release a patch with the
fix through the normal steps, then the maintainer deprecates the bad
version, pointing at the patch:

```sh
npm deprecate genetic@"<bad version>" "broken: use <patch version>"
```

If the bad version is `latest`, the patch replaces it. `npm unpublish
genetic@<bad version>` is only for the first 72 hours (npm's limit, and only
while no other package depends on it), and only for a release that must not
be installed at all, such as one that leaked a secret.

## Troubleshooting

| symptom                         | cause                                                                  | fix                                                                                         |
| ------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `422 ... visibility: "private"` | repository is private                                                  | make it public, re-run the workflow                                                         |
| `404` or `ENEEDAUTH` on publish | Trusted Publisher missing, or its workflow or environment name differs | check One-time setup                                                                        |
| `golden` fails only on scriptc  | trajectory or compiler difference                                      | read `scripts/smoke/out/scriptc/`; never edit a `.out` to match without the CHANGELOG entry |
| tag pushed, wrong notes         | tag message                                                            | delete the GitHub release, fix the CHANGELOG in a PR; an npm version cannot be republished  |
