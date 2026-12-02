"""Read the pinned production and staging Workers and create local dry-run configs."""

import argparse
from email import message_from_bytes
import json
import os
from pathlib import Path
from urllib.request import Request, urlopen

from prepare import PRODUCTION_VERSION

WORKERS = (
    ("production", "jschris-wantlist", "production-entry.mjs", PRODUCTION_VERSION),
    ("staging", "wantlist-staging", "staging-read-only.mjs", "6d3411ca-9f91-4298-885c-3b0417ca7881"),
)


def get(worker, suffix=""):
    account = os.environ["CLOUDFLARE_ACCOUNT_ID"]
    token = os.environ["CLOUDFLARE_API_TOKEN"]
    request = Request(
        f"https://api.cloudflare.com/client/v4/accounts/{account}/workers/scripts/{worker}{suffix}",
        headers={"Authorization": "Bearer " + token},
    )
    with urlopen(request, timeout=30) as response:
        return response.headers["Content-Type"], response.read()


def current(worker):
    deployments = json.loads(get(worker, "/deployments")[1])["result"]["deployments"]
    return deployments[0]["versions"]


def fetch(root):
    root.mkdir(mode=0o700)
    for target, worker, entry, version in WORKERS:
        expected = [{"version_id": version, "percentage": 100}]
        if current(worker) != expected:
            raise ValueError(f"{worker} no longer serves the tested version")
        content_type, raw = get(worker)
        settings = json.loads(get(worker, "/settings")[1])["result"]
        if current(worker) != expected:
            raise ValueError(f"{worker} changed during the read")
        multipart = message_from_bytes(f"Content-Type: {content_type}\r\n\r\n".encode() + raw)
        directory = root / target
        directory.mkdir()
        for part in multipart.walk():
            name = part.get_param("name", header="Content-Disposition")
            if name:
                if name != Path(name).name:
                    raise ValueError(f"Unexpected module path in {worker}")
                (directory / name).write_bytes(part.get_payload(decode=True))
        if not (directory / entry).is_file():
            raise ValueError(f"Missing Worker entry module in {worker}")
        database = next(binding for binding in settings["bindings"]
                        if binding["name"] == "DB" and binding["type"] == "d1")
        dry_run = {
            "name": worker, "main": entry,
            "compatibility_date": settings["compatibility_date"],
            "compatibility_flags": settings.get("compatibility_flags", []),
            "d1_databases": [{"binding": "DB", "database_name": "jason-collection", "database_id": database["id"]}],
            "vars": {binding["name"]: binding["text"] for binding in settings["bindings"]
                     if binding["type"] == "plain_text"},
        }
        (directory / "wrangler.json").write_text(json.dumps(dry_run, indent=2) + "\n")
        print(f"{target} {version}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    fetch(parser.parse_args().output)
