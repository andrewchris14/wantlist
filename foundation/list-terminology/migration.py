"""Build the metadata backfill and verify it on a disposable SQLite snapshot."""

import argparse
import hashlib
import json
from pathlib import Path
import sqlite3

from prepare import ITEM_CATEGORIES, STAGING

MAP = json.loads((STAGING / "historical-map.json").read_text())
FIELD = "non_card_items"
COLLECTION_TABLES = (
    "records", "record_groups", "items", "private_details", "provenance",
    "public_records", "change_history", "categories", "category_descriptions",
    "category_history", "import_batches", "foundation_meta", "staging_import_state",
    "mutation_receipts", "category_receipts",
)


def literal(value):
    return "'" + value.replace("'", "''") + "'"


def legacy_setting(record_id, content):
    return (
        content.get("display_category")
        or MAP["mapping"].get(record_id)
        or next((name for name in MAP["categories"]
                 if record_id == "display-" + name.lower().replace(" ", "-")), None)
    ) in ITEM_CATEGORIES


def setting_sql(id_column, json_column):
    categories = ", ".join(map(literal, ITEM_CATEGORIES))
    mapped = MAP["mapping"]
    items = {
        record_id for record_id, category in mapped.items() if category in ITEM_CATEGORIES
    }
    items.update(
        record_id for category in ITEM_CATEGORIES
        if (record_id := "display-" + category.lower().replace(" ", "-")) not in mapped
    )
    ids = ", ".join(map(literal, sorted(items)))
    category = f"json_extract({json_column}, '$.display_category')"
    return (
        f"json(CASE WHEN CASE WHEN {category} IS NOT NULL AND {category} <> ''\n"
        f"    THEN {category} IN ({categories})\n"
        f"    ELSE {id_column} IN ({ids}) END THEN 'true' ELSE 'false' END)"
    )


def statements():
    return (
        f"""UPDATE records
SET content_json = json_insert(content_json, '$.{FIELD}', json(COALESCE(
  (SELECT json_type(public_json, '$.{FIELD}') FROM public_records WHERE record_id = records.id),
  {setting_sql('id', "COALESCE((SELECT public_json FROM public_records WHERE record_id = records.id), content_json)")}
)))
WHERE json_type(content_json, '$.{FIELD}') IS NULL""",
        f"""UPDATE public_records
SET public_json = json_insert(public_json, '$.{FIELD}', {setting_sql('record_id', 'public_json')})
WHERE json_type(public_json, '$.{FIELD}') IS NULL""",
    )


def canonical(row):
    return json.dumps(row, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()


def table_fingerprint(database, table):
    """Read-only digest over every column in primary-key order."""
    keys = [r["name"] for r in sorted(database.execute(f'PRAGMA table_info("{table}")'),
                                     key=lambda r: r["pk"]) if r["pk"]]
    if not keys:
        raise ValueError(f"Table lacks a primary key: {table}")
    order = ", ".join(f'"{key}"' for key in keys)
    digest = hashlib.sha256()
    count = 0
    for data in database.execute(f'SELECT * FROM "{table}" ORDER BY {order}'):
        row = dict(data)
        column = {"records": "content_json", "public_records": "public_json"}.get(table)
        if column:
            row[column] = json.loads(row[column])
            row[column].pop(FIELD, None)
        digest.update(canonical(row) + b"\n")
        count += 1
    return {"rows": count, "sha256": digest.hexdigest()}


def classification_map(database, migrated=False):
    groups = {}
    for g in database.execute("SELECT id, record_id FROM record_groups ORDER BY id"):
        groups.setdefault(g["record_id"], []).append(g["id"])
    mapping = {}
    for row in database.execute("""SELECT r.id, r.content_json, p.public_json
                                  FROM records r LEFT JOIN public_records p ON p.record_id=r.id
                                  ORDER BY r.id"""):
        source = json.loads(row["content_json"])
        public = json.loads(row["public_json"]) if row["public_json"] else source
        if migrated:
            chosen = public.get(FIELD)
            if type(chosen) is not bool or source.get(FIELD) is not chosen:
                raise ValueError(f"Missing or inconsistent setting: {row['id']}")
        else:
            chosen = legacy_setting(row["id"], public)
        mapping[row["id"]] = {
            "terminology": "Items" if chosen else "Cards",
            "groups": groups.get(row["id"], []),
        }
    return mapping


def capture(database, migrated=False):
    database.row_factory = sqlite3.Row
    return {
        "tables": {table: table_fingerprint(database, table) for table in COLLECTION_TABLES},
        "classification": classification_map(database, migrated),
    }


def verify(before, after):
    if before["tables"] != after["tables"]:
        raise ValueError("Collection fingerprint mismatch: " + ", ".join(
            key for key in before["tables"] if before["tables"][key] != after["tables"].get(key)
        ))
    if before["classification"] != after["classification"]:
        ids = sorted(set(before["classification"]) | set(after["classification"]))
        mismatches = [key for key in ids if before["classification"].get(key) != after["classification"].get(key)]
        raise ValueError("Classification mismatch: " + ", ".join(mismatches[:20]))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=("sql", "before", "after", "compare", "rehearse"))
    parser.add_argument("paths", type=Path, nargs="*")
    args = parser.parse_args()
    if args.command == "sql":
        print(";\n\n".join(statements()) + ";")
    elif args.command == "compare":
        before, after = map(lambda p: json.loads(p.read_text()), args.paths)
        verify(before, after)
        print(f"Matched {len(before['classification'])} records and {len(before['tables'])} table fingerprints")
    else:
        with sqlite3.connect(args.paths[0].resolve().as_uri() + "?mode=ro", uri=True) as origin:
            if args.command == "rehearse":
                if args.paths[1].exists():
                    raise ValueError("Choose a new local database file for rehearsal")
                with sqlite3.connect(args.paths[1]) as local:
                    origin.backup(local)
                    before = capture(local)
                    for sql in statements():
                        local.execute(sql)
                    after = capture(local, migrated=True)
                    verify(before, after)
                    for sql in statements():
                        if local.execute(sql).rowcount:
                            raise ValueError("Backfill updated already-initialized rows")
                    print(f"Matched {len(before['classification'])} records and {len(before['tables'])} table fingerprints")
            else:
                print(json.dumps(capture(origin, migrated=args.command == "after"), indent=2))
