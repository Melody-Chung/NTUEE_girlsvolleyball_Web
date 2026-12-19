"""One-off migration: copy every table and uploaded photo from Supabase into the
local SQLite database + uploads folder used by the self-hosted version.

Usage (needs SUPABASE_URL / SUPABASE_KEY in .env or the environment):

    pip install supabase
    python scripts/migrate_from_supabase.py            # tables only
    python scripts/migrate_from_supabase.py --files    # tables + gallery/showcase photos

Existing local rows with the same primary key are overwritten; nothing is
deleted on the Supabase side.
"""
from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from vbt import config, db  # noqa: E402

TABLES = {
    # table: (primary/conflict key, columns kept locally)
    "users": ("id", ["id", "username", "password", "role", "status"]),
    "system_data": ("key", ["key", "value"]),
    "court_status": ("month_id", ["month_id", "content"]),
    "court_status_history": ("id", ["id", "month_id", "content", "source", "created_at"]),
    "lottery_bids": ("month_id", ["month_id", "content"]),
    "lottery_bids_history": ("id", ["id", "month_id", "content", "source", "created_at"]),
    "video_sections": ("id", ["id", "title", "notes_content", "created_at"]),
    "videos": ("id", ["id", "url", "title", "section_id"]),
    "menu_drills": ("id", ["id", "name", "focuses", "people_count", "court_modes", "complexities",
                           "fatigue_levels", "difficulty_levels", "created_at", "updated_at"]),
    "gallery": ("id", ["id", "filename", "uploaded_by", "uploaded_date"]),
}


def fetch_all(client, table):
    rows, start, page = [], 0, 1000
    while True:
        batch = client.table(table).select("*").range(start, start + page - 1).execute().data or []
        rows.extend(batch)
        if len(batch) < page:
            return rows
        start += page


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--files", action="store_true", help="also download gallery/showcase files")
    args = parser.parse_args()

    from supabase import create_client

    url, key = os.getenv("SUPABASE_URL", "").strip(), os.getenv("SUPABASE_KEY", "").strip()
    if not url or not key:
        sys.exit("SUPABASE_URL and SUPABASE_KEY must be set.")
    client = create_client(url, key)
    db.init_schema()

    for table, (conflict, columns) in TABLES.items():
        try:
            rows = fetch_all(client, table)
        except Exception as error:  # table may not exist in older projects
            print(f"skip {table}: {error}")
            continue
        payload = [{col: row.get(col) for col in columns if col in row} for row in rows]
        if payload:
            db.upsert(table, payload, on_conflict=conflict)
        print(f"{table}: {len(payload)} rows")

    if args.files:
        for bucket_env, default, folder in (
            ("SUPABASE_GALLERY_BUCKET", "gallery", "gallery"),
            ("SUPABASE_SHOWCASE_BUCKET", "showcase", "showcase"),
        ):
            bucket = os.getenv(bucket_env, default) or default
            target = config.UPLOAD_DIR / folder
            target.mkdir(parents=True, exist_ok=True)
            try:
                items = client.storage.from_(bucket).list("", {"limit": 10000})
            except Exception as error:
                print(f"skip bucket {bucket}: {error}")
                continue
            count = 0
            for item in items:
                name = item.get("name")
                if not name or (target / name).exists():
                    continue
                (target / name).write_bytes(client.storage.from_(bucket).download(name))
                count += 1
            print(f"bucket {bucket}: downloaded {count} files")


if __name__ == "__main__":
    main()
