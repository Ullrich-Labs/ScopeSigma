# Public source snapshot

The private repository retains its history and operating records. Publication starts
from a reviewed, clean commit and creates a separate repository with one commit:

```bash
mkdir /tmp/scopesigma-public
# The release tag's own commit time in UTC, so GitHub shows a real date.
COMMIT_DATE=$(TZ=UTC git log -1 --date=format-local:%Y-%m-%dT%H:%M:%SZ --format=%cd <release-tag>)
SCOPESIGMA_SNAPSHOT_PRIVATE=/private/snapshot-identifiers.json \
node scripts/release/build-public-snapshot.mjs --rev <release-tag> \
  --out /tmp/scopesigma-public --public-repo Ullrich-Labs/ScopeSigma \
  --commit-date "$COMMIT_DATE"
```

Keep the private input JSON outside Git and outside the snapshot, with mode 600.
Set `SCOPESIGMA_SNAPSHOT_PRIVATE` to its path. It holds a random `salt` (at least 16
characters) and maps the ids `host-prefix`, `device-label`, `old-repository` and
`former-handle` to their private values. Only categories, actions and keyed hashes (HMAC-SHA256 with that salt of
the lower-cased value) are committed in `config/public-snapshot/private-identifiers.json`;
without the private salt they reveal nothing, even for guessable values. The builder
refuses without the variable or a readable file outside the source and output directories,
or when the salt or an id is missing or a hash does not match. Errors name ids and never
print values. After host substitution, the `former-handle` value (action `refuse`) must not
occur, in any letter case, in any retained path name, text or binary file, `src/**` and
`tests/**` included; replace such literals with neutral values. Keep one copy of the file with the site's private records; a new salt
requires recomputing the committed hashes.

Run from a clean source checkout with Node.js, Git, tar and cp. The output directory
must already exist and be empty. The default public repository is
`Ullrich-Labs/ScopeSigma` (the owner-approved public target). Pass the release
tag's commit time as the commit date, as above: GitHub shows the snapshot commit's
date on every file, and the builder's default of `2000-01-01T00:00:00Z` appears as
"27 years ago" (snapshots up to v0.4.1 used it). The date is derived from the tag,
so the build stays reproducible: identical source revision, policy, public
repository and date produce identical tree and commit hashes.

The committed exclusion policy omits private logs, installation records, the former-names
policy, historical acceptance packs, private demo records and images without confirmed provenance. A
short public handoff replaces the private handoff, and a short stub replaces ADR-054
(below); no other file is replaced whole. Keyed passages that cite censored source-workbook
values are reworded in the snapshot only (below). These public replacement inputs remain available so
the policy and test suite can run in the published repository too. The
launch checklist retains reusable operator procedures; its dated installation evidence
is kept in the private site record instead.

ADR-054 described the retired workbook importer's contract, which ADR-089 requires the
snapshot to omit (#181). The snapshot therefore carries only its committed stub
(`config/public-snapshot/replace/docs/adr/`): title, status "Superseded by ADR-089", one
sentence that the importer was retired, and a link to ADR-089. The path stays, so links to
ADR-054 still resolve; the private repository keeps the full ADR. The builder refuses when
the source holds ADR-054 but the stub is missing, longer than 1 KiB or lacks the ADR-089
link. It derives the contract's workbook values from the private original at build time
(abbreviated hashes, shared-formula indices, cell ranges, three-digit row references and
package sizes) and refuses when any retained file, stub and binary assets included, still
contains one; errors name the category and file, never the value. Sheet, table and adapter
names are not refused: ADR-089 keeps stored import provenance readable, so those names stay
in historical records and provenance fixtures.

Historical records outside ADR-054 also quoted values from the censored source workbook
(#186): source row numbers with their hours, cell ranges and source item counts. A one-time
read-only sweep of every retained file classified each such value as remove or keep (keep
only with a reason: synthetic or model values, product limits, and the stored provenance names
ADR-089 keeps). The sweep list is private evidence in the owner's evidence archive
(`186-snapshot-full-sweep/SWEEP-LIST.tsv`), never in Git, because it quotes the values.
Each remove entry is a redaction in `config/public-snapshot/source-values.json`: the file,
an id, a category, a line count and the HMAC-SHA256 of the exact original lines, keyed with
the private input's salt, plus the neutral replacement text. The builder replaces the one
passage whose lines match that key and refuses when none or more than one matches, so a
change to the source passage stops the build until it is swept and re-keyed; errors name the
id and file, never the passage. The committed policy holds no source value, and the
repository records stay unchanged. To key a new passage, compute
`createHmac("sha256", salt).update(lines.join("\n"))` over the exact lines.

Two further values never enter the snapshot (#203): the former name of the second demo
person, and the full SHA-256 provenance digests of the verified source workbook in ADR-020.
The demo data, manual capture seed and poster now use the clearly invented name "Kim Example",
and the poster PDF and PNG are regenerated. Two promotion README record lines that name the
former demo person, and the two ADR-020 passages that quote the digests, are keyed redactions
of the kind above (categories `demo-name` and `digest`). The private repository keeps the full
digests. The same file lists `refusedTokens`: each holds an id, a category, a shape and the
HMAC-SHA256 of the value, keyed with the private salt. Shape `name-initial` matches a word,
whitespace, a single letter and a full stop, also when the full stop starts a file extension. Shape `sha256` matches 64 hexadecimal digits. The
builder NFKC-normalizes each form before shape matching, then lower-cases every candidate
and collapses whitespace to single spaces before keying and comparing it. It checks the raw text and also two rendered
forms: tags removed or replaced by a space, Markdown backslash escapes before ASCII punctuation,
emphasis and code delimiters removed, HTML/XML character references decoded (numeric with any leading zeroes, and the
named space aliases such as `&nbsp;`) and invisible characters such as zero-width spaces dropped. This covers sources, tests, configuration, binary assets
(as Latin-1 and UTF-8) and path names. The build is refused when any candidate matches. Errors
name the category, the id and the file, never the value. A token entry with an unknown shape or
category, a non-hash value or any extra field is refused. To add a token, compute
`createHmac("sha256", salt).update(value)` over its normalized form. Compressed PDF text streams are not
visible to this check, so the pre-publication artifact review extracts PDF text separately.

After redaction the builder also refuses, by pattern, source-workbook values in every
retained Markdown and text record outside `src/`, `tests/`, `scripts/`, `config/` and
`drizzle/`: cell ranges (any case), upper-case cell or row references of one to three letters and
three or more digits, a row number after "source", "workbook", "authoritative", "sheet",
"spreadsheet" or "Excel", and an item, work-package, group, row, formula, lookup, defined-name
or sheet count later in the same sentence and paragraph as "source", "workbook" or "sheet"
at any distance (soft line wraps included; a blank line, a full stop, question or exclamation
mark before whitespace, or a table cell boundary ends the sentence). A retained record that is not plain UTF-8 text is refused rather
than skipped. Errors name the category and file. Legitimate matches are listed in the same
file under `allowed`, each with the exact file, the literal and a one-line reason; an allowance
is an error when its literal is not one the guard would refuse, when its file is not a guarded
record, or when it covers no actual match in the file's final snapshot text. Tests plant one value per
category and cover drift, duplicates, near misses and the allowances.

The builder requires logs and the private site record to be excluded. The private
handoff must be excluded or replaced; missing protection is an error. It also checks
retained source, tests, scripts and configuration for literal paths to omitted files,
so a public test cannot silently depend on a removed document. Specific intentional
references must be listed with reasons in the committed publication allowlist.

Repository routes are handled by an explicit tested table for GitHub web/API URLs,
raw-file URLs, Shields badges, SSH/HTTPS clone URLs and bare owner/name examples:

| Route | Snapshot behavior |
|---|---|
| Repository root and clone URLs (including `.git`) | Point at the public repository |
| `/issues`, `/issues/new…`, `/releases`, `/releases/latest` | Point at the public repository |
| `/blob/main/<path>`, `/tree/main/<path>` and raw `main` files | Point at the public repository only when the path is retained |
| Numbered issues/PRs, issue comments, commits, comparisons, tagged releases, non-main refs and Actions routes | Become plain labels in Markdown/HTML links, or neutral private-development references in bare text |

Historical numbers, tags and private commit IDs are not a mapping to the fresh public
tracker. A public `releases/latest` link (and release badge) resolves only after the
owner publishes a release in the public repository; check it at publication.
Owner profile links stay as profiles. Every `src/**`, `tests/**`, `*.test.*` and
`*.spec.*` file is preserved without repository rewriting. Outside those files, a
case-insensitive private-slug substring check fails unless the exact literal is in
the committed allowlist with a reason (for example a live-checkout safety guard).
Binary assets containing a private repository reference are refused and must be
regenerated. The public target is never contacted or added as a remote. Source data
is cleaned before committing. The builder substitutes exactly one deployment identifier:
the hyphenated live Compose project prefix of the owner's site is matched
case-insensitively and replaced with lowercase `scopesigma-site` in every retained
text file, sources and tests included, so the live-project guards and
their tests stay consistent (#104, security review L7). The site-specific restart alert
folder is excluded. The builder refuses the build when such an identifier remains in any
retained file, binary assets included. The device label is refused only in its
alert-label form: `device` followed by `=` or `:`, optional whitespace around the separator,
quoted or unquoted and in any letter case, in any retained file including binary assets. The
bare label is not refused, because it is also the hardware brand word in prose and in image
tags; test fixtures use a neutral label instead. It performs no other identifier substitution.

The builder refuses dirty/unknown source revisions, symlinks, submodules and nonempty
outputs. It verifies one commit, one branch, clean files, no remotes or inherited hooks,
the approved no-reply identity, exclusions and document links. It prints a manifest
and saves it as `.git/public-snapshot-manifest.json`: the private source commit SHA,
file count, tree and commit hashes, and SHA-256 of the sorted NUL-delimited file list
(including a final NUL). The manifest is local Git metadata, outside the committed
public tree; do not include it in a public filesystem archive or copy of `.git`.
A normal source push publishes neither this manifest nor the private source SHA.

Before publication, independently review the exact artifact, visually review retained
images/PDFs, run the private content patterns and secret scanners without credential
verification, and check public links anonymously. These checks remain separate from
builder validation. Only the owner publishes the verified repository; this command
creates no remote and performs no network request.
