"""Copy Jason's collection tables to a new local SQLite file using only D1 SELECTs."""

import argparse
import concurrent.futures
import json
import os
from pathlib import Path
import sqlite3
import tempfile
from urllib.request import Request, urlopen

from migration import COLLECTION_TABLES

API = "https://api.cloudflare.com/client/v4"
PRODUCTION = "jschris-wantlist"
STAGING = "wantlist-staging"


def make_reader():
    account = os.environ["CLOUDFLARE_ACCOUNT_ID"]
    token = os.environ["CLOUDFLARE_API_TOKEN"]

    def api(path, body=None):
        request = Request(
            f"{API}/accounts/{account}/{path}",
            data=json.dumps(body).encode() if body is not None else None,
            headers={"Authorization": "Bearer " + token, "Content-Type": "application/json"},
        )
        with urlopen(request, timeout=45) as response:
            result = json.load(response)
        if not result["success"]:
            raise RuntimeError("Cloudflare rejected a snapshot read")
        return result["result"]

    def find_database(worker):
        settings = api(f"workers/scripts/{worker}/settings")
        return next(binding["id"] for binding in settings["bindings"]
                    if binding["name"] == "DB" and binding["type"] == "d1")

    database = find_database(PRODUCTION)
    if find_database(STAGING) != database:
        raise ValueError("Production and staging database bindings differ")

    def select(sql, params=()):
        if sql.split(maxsplit=1)[0] != "SELECT":
            raise ValueError("The snapshot reader only accepts SELECT")
        return api(f"d1/database/{database}/query", {"sql": sql, "params": params})[0]["results"]

    return select


def snapshot(destination):
    select = make_reader()

    def head():
        return select("""SELECT
            (SELECT count(*) FROM change_history) AS record_events,
            (SELECT count(*) FROM category_history) AS category_events,
            (SELECT max(created_at) FROM change_history) AS latest_record_event,
            (SELECT max(created_at) FROM category_history) AS latest_category_event""")

    start = head()
    schema = select("SELECT type, name, sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY type,name")
    with tempfile.TemporaryDirectory(dir=destination.parent) as temporary:
        root = Path(temporary)

        def read_table(table):
            expected = select(f'SELECT count(*) AS n FROM "{table}"')[0]["n"]
            count = 0
            with (root / table).open("w") as file:
                cursor = None
                while True:
                    where = "" if cursor is None else "WHERE rowid > ?"
                    rows = select(f'SELECT rowid AS snapshot_rowid,* FROM "{table}" {where} ORDER BY rowid LIMIT 500',
                                  () if cursor is None else (cursor,))
                    if not rows:
                        break
                    cursor = rows[-1]["snapshot_rowid"]
                    for row in rows:
                        del row["snapshot_rowid"]
                        print(json.dumps(row, ensure_ascii=False), file=file)
                    count += len(rows)
            if count != expected:
                raise RuntimeError(f"Row count changed during the read of {table}")
            print(f"{table} {count}", flush=True)

        with concurrent.futures.ThreadPoolExecutor(max_workers=5) as pool:
            list(pool.map(read_table, COLLECTION_TABLES))
        if head() != start:
            raise RuntimeError("Collection writes overlapped this snapshot. Repeat the read.")

        copy = root / "snapshot.sqlite"
        with sqlite3.connect(copy) as local:
            for entry in schema:
                if entry["type"] == "table" and not entry["name"].startswith("_cf_"):
                    local.execute(entry["sql"])
            for table in COLLECTION_TABLES:
                with (root / table).open() as rows:
                    for line in rows:
                        row = json.loads(line)
                        columns = ", ".join(f'"{name}"' for name in row)
                        params = ", ".join("?" for _ in row)
                        local.execute(f'INSERT INTO "{table}" ({columns}) VALUES ({params})', list(row.values()))
            for entry in schema:
                if entry["type"] != "table":
                    local.execute(entry["sql"])
        copy.chmod(0o600)
        # A hard link fails if the destination was independently created.
        os.link(copy, destination)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    if args.destination.exists():
        parser.error("Choose an unused local SQLite path")
    snapshot(args.destination.resolve())
