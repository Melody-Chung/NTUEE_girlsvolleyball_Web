"""Process-level settings read from environment variables (.env supported).

Team-specific settings (team name, courts, accounts, automation...) live in the
database and are edited from the in-app settings page; see ``team_config.py``.
"""
from __future__ import annotations

import os
import secrets
from pathlib import Path

try:
    from dotenv import load_dotenv
except ImportError:  # pragma: no cover
    load_dotenv = None

BASE_DIR = Path(__file__).resolve().parent.parent
if load_dotenv:
    load_dotenv(BASE_DIR / ".env")


def env_bool(name: str, default: bool = False) -> bool:
    value = os.getenv(name)
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


def env_int(name: str, default: int) -> int:
    try:
        return int(os.getenv(name, str(default)))
    except ValueError:
        return default


DATA_DIR = Path(os.getenv("VBT_DATA_DIR", str(BASE_DIR / "data"))).resolve()
DATA_DIR.mkdir(parents=True, exist_ok=True)
DB_PATH = Path(os.getenv("VBT_DB_PATH", str(DATA_DIR / "vbt.db"))).resolve()
UPLOAD_DIR = Path(os.getenv("VBT_UPLOAD_DIR", str(DATA_DIR / "uploads"))).resolve()
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)


def _persistent_secret(env_name: str, filename: str, factory) -> str:
    """Use the env var if set, otherwise a value generated once and kept in DATA_DIR."""
    value = os.getenv(env_name, "").strip()
    if value and value != "change-me-in-.env":
        return value
    path = DATA_DIR / filename
    if path.exists():
        return path.read_text(encoding="utf-8").strip()
    value = factory()
    path.write_text(value, encoding="utf-8")
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass
    return value


SECRET_KEY = _persistent_secret("FLASK_SECRET_KEY", "secret_key", lambda: secrets.token_urlsafe(48))


def _new_fernet_key() -> str:
    from cryptography.fernet import Fernet

    return Fernet.generate_key().decode()


# Key used to encrypt stored third-party credentials (NTU rent accounts, FB token).
ENCRYPTION_KEY = _persistent_secret("VBT_ENCRYPTION_KEY", "encryption.key", _new_fernet_key)

COOKIE_SECURE = env_bool("VBT_COOKIE_SECURE", False)
MAX_UPLOAD_MB = env_int("VBT_MAX_UPLOAD_MB", 25)
EMBEDDED_SCHEDULER = env_bool("VBT_EMBEDDED_SCHEDULER", True)
TIMEZONE = os.getenv("TZ_NAME", os.getenv("VBT_TIMEZONE", "Asia/Taipei"))

BOOTSTRAP_ADMIN_USERNAME = os.getenv("VBT_BOOTSTRAP_ADMIN_USERNAME", "").strip()
BOOTSTRAP_ADMIN_PASSWORD = os.getenv("VBT_BOOTSTRAP_ADMIN_PASSWORD", "").strip()
