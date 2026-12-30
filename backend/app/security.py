import hashlib
import os
import secrets
from datetime import datetime, timedelta, timezone
from pwdlib import PasswordHash

password_hash = PasswordHash.recommended()

def hash_password(password: str) -> str:
    return password_hash.hash(password)

def verify_password(password: str, hashed: str) -> bool:
    return password_hash.verify(password, hashed)

def new_token() -> str:
    return secrets.token_urlsafe(36)

def token_digest(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()

def session_expiry(days: int):
    return datetime.now(timezone.utc) + timedelta(days=days)

def random_account_id() -> str:
    return "USR-" + secrets.token_hex(4).upper()

def secret_key() -> str:
    value = os.getenv("SESSION_SECRET", "")
    if len(value) < 32 or value.startswith("REPLACE_"):
        raise RuntimeError("Set SESSION_SECRET to a random value of at least 32 characters.")
    return value
