#!/usr/bin/env python3
"""Drizzle hashes UTF-8 SQL text, before splitting statement breakpoints."""
import hashlib
import json
import pathlib
import sys


def migration_hashes(root):
    root = pathlib.Path(root)
    entries = json.loads((root / "meta/_journal.json").read_text())["entries"]
    return [dict(tag=e["tag"], hash=hashlib.sha256(
        (root / (e["tag"] + ".sql")).read_bytes().decode("utf-8").encode("utf-8")
    ).hexdigest()) for e in entries]


if __name__ == "__main__":
    print(json.dumps(migration_hashes(sys.argv[1])))
