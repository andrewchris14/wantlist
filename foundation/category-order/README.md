# Jason’s category order

The deployed production category query orders active categories by historical status descending and then by insertion order. Its first category is OBC Wantlist. The initialization query uses that same ordering and records it without creating owner history.

The migration creates a single row in a new `category_order` table. Ordered IDs live separately from category records, so the old Worker continues to read and write its existing tables. The candidate filters soft-deleted IDs from the saved order and appends newer categories in insertion order. Renames retain their IDs and positions. Existing historical triggers, membership references, and descriptions stay in use. Moving or undoing a move atomically checks the order revision and active IDs, writes the order, and stores an audit event and idempotency receipt in the same D1 batch. Undo is available for the current reorder while its resulting order is still current.

The public and owner category selectors reuse the existing category response. Public visits use the first category unless the visitor selects one or supplies a `category` query parameter with a valid ID or name. Existing paths and unrelated query parameters are preserved. Staging uses the existing read-only wrapper and disables category controls in the dialog.

## Assemble and rehearse

Use private local paths under `work/`. The source snapshot helper uses only read-only D1 queries.

```sh
python foundation/category-order/fetch-baselines.py work/category-baselines
python foundation/category-order/prepare.py work/category-baselines work/category-candidate
python foundation/list-terminology/read-snapshot.py work/category-before.sqlite
python foundation/category-order/verify.py work/category-before.sqlite work/category-after.sqlite --rehearse
node foundation/category-order/rehearse.mjs work/category-baselines/production work/category-candidate work/category-before.sqlite
node foundation/list-terminology/compare-render.mjs work/category-baselines/production work/category-candidate/production work/category-before.sqlite work/category-after.sqlite
node foundation/list-terminology/rehearse-browser.mjs work/category-baselines/production work/category-candidate work/category-after.sqlite
wrangler deploy --dry-run --config work/category-candidate/production/wrangler.json
wrangler deploy --dry-run --config work/category-candidate/staging/wrangler.json
```

## Shared D1 migration verification

After explicit approval, confirm both Workers still use Jason’s shared D1 and the pinned module hashes still match. Capture a fresh Time Travel bookmark, public category order, schema, and read-only collection snapshot while owner edits are paused. Save the existing Cards/Items manifest with `foundation/list-terminology/migration.py after`. Rehearse against the fresh copy and pass the downloaded categories JSON as `--deployed-categories` to compare the exact live baseline.

Apply both statements in `migration.sql` in one D1 transaction. Capture a new snapshot and read the new table separately with `SELECT id,revision,ids_json FROM category_order`. Compare its ID sequence and initial revision with the rehearsal. Compare the existing 15 table fingerprints, their counts, the complete per-record Cards/Items classification map, and the old Worker’s public default and category response before deploying a candidate to staging. The collection snapshot reader intentionally exports the original collection tables only, so compare the new row separately. If an unexpected difference occurs, stop before deploying and retain the bookmark and both snapshots for reconciliation. A Time Travel restore would affect both Workers and any writes after the bookmark.

The deployed staging candidate should retain the existing shared binding, secret bindings, and write protection. Production release requires a separate decision.
