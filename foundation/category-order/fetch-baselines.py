"""Fetch the exact Cards/Items Worker versions serving Jason's sites."""

import argparse
from pathlib import Path
import runpy
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / 'list-terminology'))
helpers = runpy.run_path(str(HERE.parent / 'list-terminology' / 'fetch-baselines.py'))
fetch = helpers['fetch']
fetch.__globals__['WORKERS'] = (
    ('production', 'jschris-wantlist', 'production-entry.mjs', '669f094b-4695-433c-9eab-41fe41439633'),
    ('staging', 'wantlist-staging', 'staging-read-only.mjs', 'cfd18276-367b-415f-ac4d-927714ba11d6'),
)

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    fetch(parser.parse_args().output)
