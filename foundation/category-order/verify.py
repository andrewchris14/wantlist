"""Compare the category-order migration and the complete preserved collection."""

import argparse
import json
from pathlib import Path
import sqlite3
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / 'list-terminology'))
from migration import capture, verify

LEGACY_ORDER = "SELECT id,name FROM categories WHERE deleted_at IS NULL ORDER BY historical DESC,rowid"
SAVED_ORDER = """SELECT c.id,c.name FROM categories c CROSS JOIN category_order o
LEFT JOIN json_each(o.ids_json) p ON p.value=c.id
WHERE o.id=1 AND c.deleted_at IS NULL ORDER BY p.key IS NULL,p.key,c.historical DESC,c.rowid"""


def read_order(db, query):
    return [(row['id'], row['name']) for row in db.execute(query)]


def initialized(before, after):
    before.row_factory = after.row_factory = sqlite3.Row
    original = capture(before, migrated=True)
    verify(original, capture(after, migrated=True))
    old, new = read_order(before, LEGACY_ORDER), read_order(after, SAVED_ORDER)
    if old != new:
        raise ValueError("Category order changed during initialization")
    revision, encoded = after.execute('SELECT revision,ids_json FROM category_order WHERE id=1').fetchone()
    if revision != 1 or json.loads(encoded) != [id for id, _ in old]:
        raise ValueError("Unexpected initialization state")
    return old, {table: info["rows"] for table, info in original["tables"].items()}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('migrated', type=Path)
    parser.add_argument('--rehearse', action='store_true')
    parser.add_argument('--deployed-categories', type=Path)
    args = parser.parse_args()
    if args.rehearse and args.migrated.exists():
        parser.error('Use a fresh disposable local file')
    with sqlite3.connect(args.source.resolve().as_uri() + '?mode=ro', uri=True) as before:
        mode = '?mode=rwc' if args.rehearse else '?mode=ro'
        with sqlite3.connect(args.migrated.resolve().as_uri() + mode, uri=True) as after:
            if args.rehearse:
                before.backup(after)
                with after:
                    after.executescript('BEGIN;\n' + (HERE / 'migration.sql').read_text() + '\nCOMMIT;')
            order, counts = initialized(before, after)
            if args.deployed_categories:
                deployed = json.loads(args.deployed_categories.read_text())['categories']
                if [(row['id'], row['name']) for row in deployed] != order:
                    raise ValueError('D1 order does not match the live public category endpoint')
            print(json.dumps({'order':order,'default':order[0][1],'matching_fingerprints':len(counts),'row_counts':counts},indent=2))
