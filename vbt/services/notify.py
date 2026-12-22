"""In-site notifications: replies to your comments, new comments on posts you follow, and sign-ups.

A post's author follows it unless they turned it off; anyone else can turn it on (post_follows)."""
from __future__ import annotations

from .. import db

SNIPPET = 80
KEEP = 200  # newest notifications kept per user


def is_following(post: dict, username: str) -> bool:
    row = db.select_one("post_follows", "enabled", [("eq", "post_id", post["id"]), ("eq", "username", username)])
    if row:
        return bool(row["enabled"])
    return bool(username) and post.get("author") == username


def following_map(posts: list[dict], username: str) -> dict[int, bool]:
    if not username or not posts:
        return {}
    rows = db.select("post_follows", "post_id, enabled",
                     [("in", "post_id", [p["id"] for p in posts]), ("eq", "username", username)])
    explicit = {r["post_id"]: bool(r["enabled"]) for r in rows}
    return {p["id"]: explicit.get(p["id"], p.get("author") == username) for p in posts}


def set_following(post_id: int, username: str, enabled: bool) -> None:
    filters = [("eq", "post_id", post_id), ("eq", "username", username)]
    if db.select_one("post_follows", "post_id", filters):
        db.update("post_follows", {"enabled": int(enabled)}, filters)
    else:
        db.insert("post_follows", {"post_id": post_id, "username": username, "enabled": int(enabled)})


def followers(post: dict) -> set[str]:
    rows = db.select("post_follows", "username, enabled", [("eq", "post_id", post["id"])])
    out = {r["username"] for r in rows if r["enabled"]}
    off = {r["username"] for r in rows if not r["enabled"]}
    if post.get("author") and post["author"] not in off:
        out.add(post["author"])
    return out


def on_comment(post: dict, comment: dict, now: str) -> None:
    """Called after a member comments: the person replied to, then the post's followers."""
    actor = comment["username"]
    snippet = " ".join(str(comment.get("body") or "").split())[:SNIPPET]
    targets: dict[str, str] = {}
    if comment.get("parent_id"):
        parent = db.select_one("post_comments", "username", [("eq", "id", comment["parent_id"])])
        for name in {comment.get("reply_to"), parent and parent["username"]}:
            if name:
                targets[name] = "reply"
    for name in followers(post):
        targets.setdefault(name, "comment")
    targets.pop(actor, None)
    active = {u["username"] for u in db.select("users", "username", [("in", "username", list(targets))])} if targets else set()
    rows = [{"username": name, "kind": kind, "post_id": post["id"], "comment_id": comment["id"], "actor": actor,
             "snippet": snippet, "created_at": now} for name, kind in targets.items() if name in active]
    if rows:
        db.insert("notifications", rows)
        for row in rows:
            _trim(row["username"])


def on_signup(username: str, now: str) -> None:
    """Someone asked for an account: tell every captain (post_id 0 = not about a post)."""
    captains = db.select("users", "username", [("eq", "role", "captain"), ("eq", "status", "approved")])
    db.insert("notifications", [{"username": c["username"], "kind": "signup", "post_id": 0, "actor": username,
                                 "created_at": now} for c in captains])
    for captain in captains:
        _trim(captain["username"])


def on_signup_answered(username: str, approved: bool, captain: str, now: str) -> None:
    """The request is dealt with: it leaves every captain's list, and the new member gets a welcome."""
    db.delete("notifications", [("eq", "kind", "signup"), ("eq", "actor", username)])
    if approved:
        db.insert("notifications", {"username": username, "kind": "welcome", "post_id": 0, "actor": captain,
                                    "created_at": now})


def _trim(username: str) -> None:
    rows = db.select("notifications", "id", [("eq", "username", username)], order_by="id", desc=True, limit=KEEP + 50)
    if len(rows) > KEEP:
        db.delete("notifications", [("eq", "username", username), ("lte", "id", rows[KEEP]["id"])])


def forget_comments(comment_ids: list[int]) -> None:
    if comment_ids:
        db.delete("notifications", [("in", "comment_id", comment_ids)])


def forget_post(post_id: int) -> None:
    db.delete("notifications", [("eq", "post_id", post_id)])
    db.delete("post_follows", [("eq", "post_id", post_id)])


def unread_count(username: str) -> int:
    rows = db.select("notifications", "id, read_at", [("eq", "username", username)], order_by="id", desc=True, limit=KEEP)
    return sum(1 for r in rows if not r["read_at"])


def recent(username: str, limit: int = 30) -> list[dict]:
    rows = db.select("notifications", "*", [("eq", "username", username)], order_by="id", desc=True, limit=limit)
    posts = {p["id"]: p for p in db.select("posts", "id, title, body, category, auto, event_date",
                                           [("in", "id", list({r["post_id"] for r in rows}))])} if rows else {}
    out = []
    for row in rows:
        if not row["post_id"]:
            out.append({**row, "read": bool(row["read_at"])})
            continue
        post = posts.get(row["post_id"])
        if not post:
            continue
        out.append({**row, "read": bool(row["read_at"]), "post_title": post_label(post),
                    "post_category": post["category"], "post_auto": bool(post["auto"]), "event_date": post["event_date"]})
    return out


def post_label(post: dict) -> str:
    title = str(post.get("title") or "").strip()
    if post.get("auto") and post.get("category") == "practice" and post.get("event_date"):
        month, day = int(post["event_date"][5:7]), int(post["event_date"][8:10])
        return f"{month}/{day} 練球文"
    if title:
        return title
    return " ".join(str(post.get("body") or "").split())[:30] or "貼文"


def mark_read(username: str, now: str, ids: list[int] | None = None) -> None:
    filters = [("eq", "username", username)]
    if ids:
        filters.append(("in", "id", ids))
    db.update("notifications", {"read_at": now}, filters + [("is", "read_at", None)])
