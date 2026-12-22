"""SQLite storage layer.

Exposes a tiny query API (select / insert / upsert / update / delete with simple
filters) so the rest of the app never builds SQL strings by hand.
"""
from __future__ import annotations

import json
import re
import sqlite3
import threading
from typing import Any, Iterable

from . import config

SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    password TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'member',
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    last_login_at TEXT
);
CREATE TABLE IF NOT EXISTS system_data (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS court_status (month_id TEXT PRIMARY KEY, content TEXT);
CREATE TABLE IF NOT EXISTS court_status_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    month_id TEXT NOT NULL,
    content TEXT NOT NULL,
    source TEXT DEFAULT 'system',
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS lottery_bids (month_id TEXT PRIMARY KEY, content TEXT);
CREATE TABLE IF NOT EXISTS lottery_bids_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    month_id TEXT NOT NULL,
    content TEXT NOT NULL,
    source TEXT DEFAULT 'manual',
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS video_sections (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    notes_content TEXT DEFAULT '[]',
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS videos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    url TEXT NOT NULL,
    title TEXT,
    section_id INTEGER,
    added_date TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS menu_drills (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    focuses TEXT NOT NULL DEFAULT '[]',
    people_count INTEGER NOT NULL DEFAULT 0,
    court_modes TEXT NOT NULL DEFAULT '[]',
    complexities TEXT NOT NULL DEFAULT '[]',
    fatigue_levels TEXT NOT NULL DEFAULT '[]',
    difficulty_levels TEXT NOT NULL DEFAULT '[]',
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS gallery (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    filename TEXT NOT NULL,
    uploaded_by TEXT,
    uploaded_date TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS matches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL DEFAULT '',
    opponent TEXT NOT NULL DEFAULT '',
    match_date TEXT,
    status TEXT NOT NULL DEFAULT 'live',
    content TEXT NOT NULL DEFAULT '{}',
    created_by TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS job_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job TEXT NOT NULL,
    status TEXT NOT NULL,
    message TEXT,
    started_at TEXT DEFAULT CURRENT_TIMESTAMP,
    finished_at TEXT
);
CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT,
    action TEXT NOT NULL,
    detail TEXT,
    ip TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
-- Free-form attendance: active members record leave ranges, retired members record attend ranges.
-- Times are minutes after midnight, so 18:30 -> 1110.
CREATE TABLE IF NOT EXISTS attendance_ranges (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL,
    date TEXT NOT NULL,
    start_min INTEGER NOT NULL,
    end_min INTEGER NOT NULL,
    status TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    private INTEGER NOT NULL DEFAULT 0,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_attendance_ranges_date ON attendance_ranges(date, username);
CREATE TABLE IF NOT EXISTS drive_sync (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    ref TEXT NOT NULL,
    folder_path TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL DEFAULT '',
    mime TEXT NOT NULL DEFAULT '',
    drive_file_id TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    attempts INTEGER NOT NULL DEFAULT 0,
    error TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS posts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    category TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    event_date TEXT NOT NULL,
    end_date TEXT,
    visibility TEXT NOT NULL DEFAULT 'members',
    author TEXT,
    auto INTEGER NOT NULL DEFAULT 0,
    meta TEXT NOT NULL DEFAULT '{}',
    videos TEXT NOT NULL DEFAULT '[]',
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS post_photos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    post_id INTEGER NOT NULL,
    filename TEXT NOT NULL UNIQUE,
    caption TEXT NOT NULL DEFAULT '',
    uploaded_by TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_drive_sync_status ON drive_sync(status, id);
CREATE INDEX IF NOT EXISTS idx_posts_cat_date ON posts(category, event_date);
CREATE TABLE IF NOT EXISTS practice_days (
    date TEXT PRIMARY KEY,
    practice INTEGER NOT NULL DEFAULT 1,
    start_min INTEGER NOT NULL,
    end_min INTEGER NOT NULL,
    updated_by TEXT,
    updated_at TEXT
);
CREATE TABLE IF NOT EXISTS cup_matches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date TEXT NOT NULL,
    time TEXT NOT NULL DEFAULT '',
    cup TEXT NOT NULL,
    opponent TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    post_id INTEGER,
    created_by TEXT,
    created_at TEXT,
    updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_cup_matches_date ON cup_matches(date);
CREATE TABLE IF NOT EXISTS post_comments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    post_id INTEGER NOT NULL,
    username TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_post_photos_post ON post_photos(post_id);
CREATE INDEX IF NOT EXISTS idx_post_comments_post ON post_comments(post_id, id);
-- notifications: who follows a post (author follows by default unless enabled = 0)
CREATE TABLE IF NOT EXISTS post_follows (
    post_id INTEGER NOT NULL,
    username TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (post_id, username)
);
CREATE TABLE IF NOT EXISTS notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL,
    kind TEXT NOT NULL,
    post_id INTEGER NOT NULL,
    comment_id INTEGER,
    actor TEXT NOT NULL,
    snippet TEXT NOT NULL DEFAULT '',
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    read_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(username, id);
-- lineup board (排隊形): name + JSON {court, players, frames}
CREATE TABLE IF NOT EXISTS lineups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    data TEXT NOT NULL,
    created_by TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_videos_section ON videos(section_id);
CREATE INDEX IF NOT EXISTS idx_job_runs_job ON job_runs(job, id);
CREATE TABLE IF NOT EXISTS member_profiles (
    username TEXT PRIMARY KEY,
    nickname TEXT NOT NULL DEFAULT '',
    motto TEXT NOT NULL DEFAULT '',
    intro TEXT NOT NULL DEFAULT '',
    dept_year TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL DEFAULT '',
    positions TEXT NOT NULL DEFAULT '[]',
    show_presence INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT
);
CREATE TABLE IF NOT EXISTS member_avatars (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    filename TEXT NOT NULL UNIQUE,
    drive_file_id TEXT,
    drive_thumb_id TEXT,
    created_at TEXT
);
CREATE TABLE IF NOT EXISTS presence (
    username TEXT PRIMARY KEY,
    seen_at REAL NOT NULL,
    active_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS game_scores (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL,
    mode TEXT NOT NULL,
    level TEXT NOT NULL,
    score INTEGER NOT NULL,
    detail TEXT,
    created_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_game_scores_mode ON game_scores(mode, score);
"""

# Columns added after the first schema version: (table, column, ddl)
MIGRATIONS = [
    ("users", "created_at", "TEXT"),
    ("users", "last_login_at", "TEXT"),
    ("users", "member_type", "TEXT NOT NULL DEFAULT 'active'"),
    ("users", "temp_password", "INTEGER NOT NULL DEFAULT 0"),  # set by a captain's reset until they pick their own
    ("videos", "yt_video_id", "TEXT"),
    ("gallery", "drive_file_id", "TEXT"),
    ("gallery", "drive_thumb_id", "TEXT"),
    ("post_photos", "drive_file_id", "TEXT"),
    ("post_photos", "drive_thumb_id", "TEXT"),
    ("videos", "source", "TEXT"),
    ("post_comments", "attendance_id", "INTEGER"),
    ("post_comments", "parent_id", "INTEGER"),
    ("post_comments", "reply_to", "TEXT"),
    ("cup_matches", "friendly", "INTEGER NOT NULL DEFAULT 0"),
    ("cup_matches", "end_time", "TEXT NOT NULL DEFAULT ''"),
]

_IDENT = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
_local = threading.local()
_init_lock = threading.Lock()
_initialized = False


def _ident(name: str) -> str:
    name = name.strip()
    if not _IDENT.match(name):
        raise ValueError(f"Invalid identifier: {name!r}")
    return name


def _columns(columns: str) -> str:
    if columns.strip() == "*":
        return "*"
    return ", ".join(_ident(col) for col in columns.split(","))


def connect() -> sqlite3.Connection:
    conn = getattr(_local, "conn", None)
    if conn is None:
        conn = sqlite3.connect(str(config.DB_PATH), timeout=30, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA foreign_keys=ON")
        conn.execute("PRAGMA busy_timeout=30000")
        _local.conn = conn
    return conn


def init_schema() -> None:
    global _initialized
    with _init_lock:
        if _initialized:
            return
        conn = connect()
        conn.executescript(SCHEMA)
        for table, column, ddl in MIGRATIONS:
            existing = {row["name"] for row in conn.execute(f"PRAGMA table_info({table})")}
            if column not in existing:
                conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {ddl}")
        conn.commit()
        _initialized = True


def _where(filters: Iterable[tuple] | None) -> tuple[str, list]:
    clauses, params = [], []
    for operator, column, value in filters or []:
        column = _ident(column)
        if operator == "eq":
            clauses.append(f"{column} = ?")
            params.append(value)
        elif operator == "neq":
            clauses.append(f"({column} IS NULL OR {column} != ?)")
            params.append(value)
        elif operator == "is":
            if value in (None, "null"):
                clauses.append(f"{column} IS NULL")
            else:
                clauses.append(f"{column} IS ?")
                params.append(value)
        elif operator == "in":
            values = list(value or [])
            if not values:
                clauses.append("0")
            else:
                clauses.append(f"{column} IN ({', '.join('?' for _ in values)})")
                params.extend(values)
        elif operator in {"gt", "gte", "lt", "lte"}:
            symbol = {"gt": ">", "gte": ">=", "lt": "<", "lte": "<="}[operator]
            clauses.append(f"{column} {symbol} ?")
            params.append(value)
        else:
            raise ValueError(f"Unsupported filter operator: {operator}")
    return (" WHERE " + " AND ".join(clauses)) if clauses else "", params


def _rows(cursor) -> list[dict]:
    return [dict(row) for row in cursor.fetchall()]


def select(table, columns="*", filters=None, order_by=None, desc=False, limit=None) -> list[dict]:
    sql = f"SELECT {_columns(columns)} FROM {_ident(table)}"
    where, params = _where(filters)
    sql += where
    if order_by:
        sql += f" ORDER BY {_ident(order_by)} {'DESC' if desc else 'ASC'}"
    if limit is not None:
        sql += " LIMIT ?"
        params.append(int(limit))
    return _rows(connect().execute(sql, params))


def select_one(table, columns="*", filters=None, order_by=None, desc=False) -> dict | None:
    rows = select(table, columns, filters, order_by, desc, limit=1)
    return rows[0] if rows else None


def insert(table, payload) -> list[dict]:
    items = payload if isinstance(payload, list) else [payload]
    conn = connect()
    inserted = []
    with conn:
        for item in items:
            cols = [_ident(col) for col in item.keys()]
            sql = f"INSERT INTO {_ident(table)} ({', '.join(cols)}) VALUES ({', '.join('?' for _ in cols)})"
            cursor = conn.execute(sql, list(item.values()))
            row = conn.execute(f"SELECT * FROM {_ident(table)} WHERE rowid = ?", (cursor.lastrowid,)).fetchone()
            inserted.append(dict(row) if row else dict(item))
    return inserted


def upsert(table, payload, on_conflict) -> list[dict]:
    items = payload if isinstance(payload, list) else [payload]
    conflict = _ident(on_conflict)
    conn = connect()
    with conn:
        for item in items:
            cols = [_ident(col) for col in item.keys()]
            updates = ", ".join(f"{col}=excluded.{col}" for col in cols if col != conflict)
            sql = (
                f"INSERT INTO {_ident(table)} ({', '.join(cols)}) VALUES ({', '.join('?' for _ in cols)}) "
                f"ON CONFLICT({conflict}) DO " + (f"UPDATE SET {updates}" if updates else "NOTHING")
            )
            conn.execute(sql, list(item.values()))
    return items


def update(table, values: dict, filters=None) -> list[dict]:
    where, params = _where(filters)
    conn = connect()
    with conn:
        matched = _rows(conn.execute(f"SELECT rowid AS _rid FROM {_ident(table)}{where}", params))
        if not matched:
            return []
        sets = ", ".join(f"{_ident(col)} = ?" for col in values)
        conn.execute(f"UPDATE {_ident(table)} SET {sets}{where}", list(values.values()) + params)
        ids = [row["_rid"] for row in matched]
        placeholders = ", ".join("?" for _ in ids)
        return _rows(conn.execute(f"SELECT * FROM {_ident(table)} WHERE rowid IN ({placeholders})", ids))


def delete(table, filters=None) -> list[dict]:
    where, params = _where(filters)
    conn = connect()
    with conn:
        rows = _rows(conn.execute(f"SELECT * FROM {_ident(table)}{where}", params))
        if rows:
            conn.execute(f"DELETE FROM {_ident(table)}{where}", params)
    return rows


# ---------------------------------------------------------------------------
# system_data JSON helpers
# ---------------------------------------------------------------------------

def get_json(key: str, default: Any) -> Any:
    row = select_one("system_data", "value", [("eq", "key", key)])
    if not row or row.get("value") in (None, ""):
        return default
    try:
        return json.loads(row["value"])
    except (TypeError, json.JSONDecodeError):
        return default


def set_json(key: str, value: Any) -> None:
    upsert("system_data", {"key": key, "value": json.dumps(value, ensure_ascii=False)}, on_conflict="key")


def delete_key(key: str) -> None:
    delete("system_data", [("eq", "key", key)])


def audit(username: str | None, action: str, detail: str = "", ip: str = "") -> None:
    try:
        insert("audit_log", {"username": username, "action": action, "detail": detail[:2000], "ip": ip})
    except sqlite3.Error:
        pass
