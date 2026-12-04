# Release playbook

Agent-executable guide for releasing `genetic` to npm. Publishing happens in
CI (`.github/workflows/publish.yml`) when a `v*` tag is pushed, through an npm
Trusted Publisher (OIDC): no npm token exists, and every release carries
provenance.

**A human approves every publish.** Prepare the release PR and the tag
command, then stop and ask the maintainer. Do not push a tag on your own.

## Prerequisites

- `gh auth status` succeeds and you can push to `origin`
  (`github.com/dolphin278/genetic`).
- The repository is **public**: `npm publish --provenance` rejects a private
  source repository with `422 Unsupported ... visibility: "private"`.
- The Trusted Publisher is configured on npmjs.com (see
  [One-time setup](#one-time-setup)).
- `npm ci` succeeds; Node 22 or later; Bun as in `.bun-version`.

## Step 1 — Gather changes since the last release

```sh
git fetch --tags origin
LAST_TAG=$(git describe --tags --abbrev=0)
echo "Last release: $LAST_TAG"
git log "${LAST_TAG}..HEAD" --format="%H %s%n%b" --no-merges
```

Read every subject and body. For 1.0.0 there is no earlier tag
(`git ls-remote --tags origin` printed nothing on 2026-12-04), so `git
describe` fails: list the PRs merged into `v1-rewrite` instead.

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
git tag -a "v${VERSION}" -F <(sed -n "/^## \[${VERSION}\]/,/^## \[/p" CHANGELOG.md | sed '$d')
git show "v${VERSION}" --stat | head -40   # read the notes before pushing
```

## Step 5 — Push the tag (this publishes)

```sh
git push origin "v${VERSION}"
gh run watch "$(gh run list --workflow publish.yml --limit 1 --json databaseId -q '.[0].databaseId')"
```

`publish.yml` runs `npm ci`, `npm run build`, `npm run verify`, the golden
smoke on node, bun and scriptc, then `npx npm@^11 publish --provenance
--access public`.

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
  with `--tag next`, never `latest`. Before tagging any `-alpha`/`-rc`
  version, check that the `npm publish` line in
  `.github/workflows/publish.yml` adds `--tag next` for a version containing
  `-`. If it does not, stop and add it first: without it the pre-release
  becomes `latest` and `npm install genetic` serves it.
- Before tagging 1.0.0, remove the "not on npm yet" notices from README.md
  and docs/examples.md and point "Try it" back at `npm install genetic`
  (`npm run pack-check` fails until both match the version), and make the
  v1 branch the repository's default so the gallery's `git clone` gets it.
  After publishing, run the README quickstart in an empty folder against
  `npm install genetic` (not a tarball): it must print `target 36 100`.
- After 1.0.0: close issues #8 and #10 and PR #7 with a link to the release
  and MIGRATION.md.
- Deprecating 0.3.x on npm needs the maintainer's explicit decision.

## One-time setup

On npmjs.com, package `genetic` → Settings → Trusted Publisher → GitHub
Actions: owner `dolphin278`, repository `genetic`, workflow `publish.yml`,
no environment. The maintainer does this in the browser; an agent cannot.

## Troubleshooting

| symptom                         | cause                                              | fix                                                                                         |
| ------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `422 ... visibility: "private"` | repository is private                              | make it public, re-run the workflow                                                         |
| `404` or `ENEEDAUTH` on publish | Trusted Publisher missing or workflow name differs | check One-time setup                                                                        |
| `golden` fails only on scriptc  | trajectory or compiler difference                  | read `scripts/smoke/out/scriptc/`; never edit a `.out` to match without the CHANGELOG entry |
| tag pushed, wrong notes         | tag message                                        | delete the GitHub release, fix the CHANGELOG in a PR; an npm version cannot be republished  |
