# Jason’s list terminology

The public bundle in production version `cbd61141-9ffc-4cb9-88df-c5745e38b702` computes one label for all sections of a set. It uses the projection’s explicit display category, then the shipped historical record map, then its generated display-record IDs. The effective categories Eau Claire Players, Milwaukee 8x10 List and Brewers Bobblehead Wantlist yield Items. All other effective categories yield Cards. The renderer applies the result to WANT and HAVE sections regardless of entry format. COMPLETE, pending and notes have their existing labels.

The feature stores a boolean `non_card_items` in the set metadata and its public projection. Creation defaults to false. The editor saves changes through the existing authenticated edit transaction, including history and Undo. The existing records and their groups remain intact. The production renderer applied the same classification to all groups of every set, including the sets with multiple rendered sections. Existing punctuation still follows the deployed formatting rule. Older records without a setting use the deployed terminology rule until their metadata is initialized.

## Assemble the release candidate

The repository and deployed browser bundle have different histories. This release applies the feature to the verified production and staging modules and retains their existing entrypoints and site-specific presentation. Three backend modules and the embedded asset module carry the change. The local config files describe the existing database binding and public vars for dry runs. Use the deployed settings and inherited secrets for a future authorized deployment.

From the repository root, use a private local work directory and the existing Cloudflare access to run these read-only and local operations.

```sh
mkdir -p work
python foundation/list-terminology/fetch-baselines.py work/terminology-baselines
python foundation/list-terminology/prepare.py work/terminology-baselines/production work/terminology-baselines/staging work/terminology-candidate
python foundation/list-terminology/read-snapshot.py work/terminology-before.sqlite
python foundation/list-terminology/migration.py rehearse work/terminology-before.sqlite work/terminology-rehearsal.sqlite
node foundation/list-terminology/compare-render.mjs work/terminology-baselines/production work/terminology-candidate/production work/terminology-before.sqlite work/terminology-rehearsal.sqlite
node foundation/list-terminology/rehearse-browser.mjs work/terminology-baselines/production work/terminology-candidate work/terminology-rehearsal.sqlite
node foundation/list-terminology/rehearse-backfilled-undo.mjs work/terminology-baselines/production work/terminology-candidate/production work/terminology-rehearsal.sqlite
wrangler deploy --dry-run --config work/terminology-candidate/production/wrangler.json --outdir work/terminology-dry-run-production
wrangler deploy --dry-run --config work/terminology-candidate/staging/wrangler.json --outdir work/terminology-dry-run-staging
```

The browser rehearsal uses Chromium at `/usr/bin/chromium` by default. Set `CHROMIUM_PATH` for a different installed executable. It makes a disposable copy and uses a synthetic owner PIN. Keep the SQLite snapshots and verification output private because they include collection and history data.

## Shared database verification

The database backfill requires explicit approval before any remote execution or staging deployment. It adds the boolean to existing JSON objects in `records` and `public_records`. It needs no DDL and leaves the revisions, timestamps, stored entries and history intact. Apply the two statements as one transaction using a supported D1 mechanism. The Workers share the same database. Plan for a pause in owner edits during the before and after captures so fingerprints can be compared directly. If using D1’s SQL file import path, allow for a brief database availability interruption.

1. Confirm the live versions, module hashes and shared binding. Take a fresh read-only snapshot immediately before the approved migration and run the local rehearsal on it.
2. Capture the pre-migration classification and preservation manifest with `migration.py before SNAPSHOT`. It contains every record’s expected label and group IDs plus table counts and SHA-256 digests. The digests hash primary-key-ordered, canonical JSON rows across all columns, omitting only the new field from the two augmented JSON documents.
3. Apply the reviewed `backfill.sql` to the shared database once, saving the D1 result and timing. Re-running the local rehearsal confirms the backfill skips initialized rows.
4. Take a fresh read-only snapshot. Run `migration.py after SNAPSHOT` and `migration.py compare BEFORE_MANIFEST AFTER_MANIFEST`. Run `compare-render.mjs` against both snapshots to compare rendered headings and entries for every public projection. Investigate any differing key or fingerprint before staging.
5. After verification, deploy the staging candidate with the existing read-only wrapper and bindings. Check public labels and the signed-in editor against staging. Confirm staging rejects writes server-side. Production deployment is outside this task.

The original Worker remains active during this process. A legacy write that creates a set between capture and cutover will lack the field and retain its live classification through the compatibility fallback. Take the immediately pre-cutover comparison again if additional owner writes occurred while the old production Worker was serving traffic.
