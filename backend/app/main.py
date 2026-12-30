import os
import secrets
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Annotated
from urllib.parse import quote

from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Query, Request, Response, UploadFile
from fastapi.responses import FileResponse, StreamingResponse
from sqlalchemy.orm import Session as DBSession

from .db import Base, engine, get_db
from .models import User, Session as LoginSession, Share, TrashItem, UploadSession
from .security import (
    hash_password, verify_password, new_token, token_digest,
    session_expiry, secret_key,
)
from .storage import safe_path, user_root, directory_size, part_path, RESERVED_DIRS
from . import fileops

Base.metadata.create_all(bind=engine)
app = FastAPI(title="MyCloud API", version="0.1.0", docs_url=None, redoc_url=None)

COOKIE_NAME = "mycloud_session"
CSRF_COOKIE = "mycloud_csrf"
SESSION_DAYS = int(os.getenv("SESSION_DAYS", "7"))
COOKIE_SECURE = os.getenv("COOKIE_SECURE", "false").lower() == "true"
MAX_UPLOAD = int(os.getenv("MAX_UPLOAD_BYTES", str(20 * 1024**3)))
CHUNK_SIZE = int(os.getenv("UPLOAD_CHUNK_BYTES", str(16 * 1024**2)))  # sent to the browser; keep well under 100 MB
MAX_CHUNK = 64 * 1024**2  # hard server-side cap per chunk request (matches nginx client_max_body_size)
UPLOAD_TTL = timedelta(hours=24)
TRASH_DAYS = int(os.getenv("TRASH_RETENTION_DAYS", "30"))
DEFAULT_QUOTA = int(os.getenv("DEFAULT_QUOTA_BYTES", str(100 * 1024**3)))

# Fail closed if the deployment secret was not configured.
secret_key()

def now():
    return datetime.now(timezone.utc)

def current_user(request: Request, db: DBSession = Depends(get_db)) -> User:
    raw = request.cookies.get(COOKIE_NAME)
    if not raw:
        raise HTTPException(status_code=401, detail="Sign in required")
    row = db.query(LoginSession).filter_by(token_hash=token_digest(raw)).first()
    if not row or row.expires_at.replace(tzinfo=timezone.utc) <= now():
        raise HTTPException(status_code=401, detail="Session expired")
    user = db.query(User).filter_by(id=row.user_id).first()
    if not user or user.disabled:
        raise HTTPException(status_code=401, detail="Account unavailable")
    return user

def require_csrf(request: Request, x_csrf_token: str | None):
    cookie = request.cookies.get(CSRF_COOKIE)
    if not cookie or not x_csrf_token or not secrets.compare_digest(cookie, x_csrf_token):
        raise HTTPException(status_code=403, detail="CSRF validation failed")

def require_admin(user: User):
    if user.role != "admin":
        raise HTTPException(status_code=403, detail="Administrator access required")

@app.get("/api/health")
def health():
    return {"status": "ok"}

@app.get("/api/auth/me")
def me(user: User = Depends(current_user)):
    return {
        "account_id": user.account_id,
        "role": user.role,
        "quota_bytes": user.quota_bytes,
    }

@app.post("/api/auth/login")
def login(payload: dict, response: Response, db: DBSession = Depends(get_db)):
    account_id = str(payload.get("account_id", "")).strip().upper()
    password = payload.get("password", "")
    user = db.query(User).filter_by(account_id=account_id).first()
    if not user or user.disabled or not verify_password(password, user.password_hash):
        raise HTTPException(status_code=401, detail="Invalid account ID or password")
    raw = new_token()
    csrf = new_token()
    db.add(LoginSession(
        token_hash=token_digest(raw),
        user_id=user.id,
        expires_at=session_expiry(SESSION_DAYS),
    ))
    db.commit()
    response.set_cookie(COOKIE_NAME, raw, max_age=SESSION_DAYS * 86400,
                        httponly=True, secure=COOKIE_SECURE, samesite="strict", path="/")
    response.set_cookie(CSRF_COOKIE, csrf, max_age=SESSION_DAYS * 86400,
                        httponly=False, secure=COOKIE_SECURE, samesite="strict", path="/")
    return {"account_id": user.account_id, "role": user.role}

@app.post("/api/auth/logout")
def logout(
    request: Request, response: Response,
    x_csrf_token: Annotated[str | None, Header()] = None,
    user: User = Depends(current_user), db: DBSession = Depends(get_db)
):
    require_csrf(request, x_csrf_token)
    raw = request.cookies.get(COOKIE_NAME)
    db.query(LoginSession).filter_by(token_hash=token_digest(raw)).delete()
    db.commit()
    response.delete_cookie(COOKIE_NAME, path="/")
    response.delete_cookie(CSRF_COOKIE, path="/")
    return {"ok": True}

@app.post("/api/admin/users")
def create_user(
    payload: dict, request: Request,
    x_csrf_token: Annotated[str | None, Header()] = None,
    admin: User = Depends(current_user), db: DBSession = Depends(get_db)
):
    require_admin(admin)
    require_csrf(request, x_csrf_token)
    password = payload.get("password", "")
    if not isinstance(password, str) or len(password) < 12:
        raise HTTPException(status_code=400, detail="Password must be at least 12 characters")
    account_id = "USR-" + secrets.token_hex(4).upper()
    quota = int(payload.get("quota_bytes", DEFAULT_QUOTA))
    if quota < 1 or quota > 500 * 1024**3:
        raise HTTPException(status_code=400, detail="Quota must be between 1 byte and 500 GiB")
    user = User(account_id=account_id, password_hash=hash_password(password),
                role="user", quota_bytes=quota)
    db.add(user)
    db.commit()
    db.refresh(user)
    user_root(user.account_id)
    return {"account_id": user.account_id, "quota_bytes": user.quota_bytes}

@app.get("/api/files")
def list_files(
    path: str = "",
    user: User = Depends(current_user),
):
    folder = safe_path(user.account_id, path)
    if not folder.exists() or not folder.is_dir():
        raise HTTPException(status_code=404, detail="Folder not found")
    items = []
    account_root = user_root(user.account_id)
    for entry in sorted(folder.iterdir(), key=lambda p: (not p.is_dir(), p.name.lower())):
        if entry.is_symlink():
            continue
        if entry.name in RESERVED_DIRS and folder == account_root:
            continue
        stat = entry.stat()
        items.append({
            "name": entry.name,
            "is_dir": entry.is_dir(),
            "size": stat.st_size if entry.is_file() else None,
            "modified": datetime.fromtimestamp(stat.st_mtime, timezone.utc).isoformat(),
        })
    root = user_root(user.account_id)
    used = directory_size(root)
    return {"path": path, "items": items, "used_bytes": used,
            "quota_bytes": user.quota_bytes}

def _drop_stale_uploads(db: DBSession, user: User):
    cutoff = now() - UPLOAD_TTL
    stale = db.query(UploadSession).filter(UploadSession.user_id == user.id,
                                           UploadSession.created_at < cutoff).all()
    for item in stale:
        part_path(user.account_id, item.upload_id).unlink(missing_ok=True)
        db.delete(item)
    if stale:
        db.commit()

def _get_upload(db: DBSession, user: User, upload_id: str) -> UploadSession:
    item = db.query(UploadSession).filter_by(upload_id=upload_id, user_id=user.id).first()
    if not item:
        raise HTTPException(status_code=404, detail="Upload not found or expired")
    return item

def _received(user: User, item: UploadSession) -> int:
    part = part_path(user.account_id, item.upload_id)
    return part.stat().st_size if part.exists() else 0

def _pending_upload_bytes(db: DBSession, user: User) -> int:
    """Bytes other in-progress uploads have promised but not yet written."""
    return sum(max(0, other.size - _received(user, other))
               for other in db.query(UploadSession).filter_by(user_id=user.id).all())

@app.post("/api/files/uploads")
def start_upload(
    payload: dict, request: Request,
    x_csrf_token: Annotated[str | None, Header()] = None,
    user: User = Depends(current_user), db: DBSession = Depends(get_db),
):
    """Begin a resumable upload. The browser then PUTs chunks and calls /complete."""
    require_csrf(request, x_csrf_token)
    filename = str(payload.get("filename", ""))
    path = str(payload.get("path", ""))
    try:
        size = int(payload.get("size"))
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="File size is required")
    if size < 0:
        raise HTTPException(status_code=400, detail="Invalid file size")
    if (not filename or filename in (".", "..") or filename != Path(filename).name
            or "/" in filename or "\\" in filename or len(filename) > 255):
        raise HTTPException(status_code=400, detail="Invalid filename")
    if size > MAX_UPLOAD:
        raise HTTPException(status_code=413, detail="File exceeds upload limit")
    folder = safe_path(user.account_id, path)
    if not folder.exists() or not folder.is_dir():
        raise HTTPException(status_code=404, detail="Destination folder not found")
    destination = safe_path(user.account_id, str(Path(path) / filename))
    if destination.exists():
        raise HTTPException(status_code=409, detail="A file with that name already exists")

    _drop_stale_uploads(db, user)
    fileops.purge_expired(db, user, TRASH_DAYS)  # free space held by expired trash first
    used = directory_size(user_root(user.account_id))  # includes bytes already in .part files
    if used + _pending_upload_bytes(db, user) + size > user.quota_bytes:
        raise HTTPException(status_code=413, detail="Account storage quota exceeded")

    upload_id = secrets.token_urlsafe(24)
    part_path(user.account_id, upload_id).touch(exist_ok=False)
    db.add(UploadSession(upload_id=upload_id, user_id=user.id, rel_dir=path,
                         filename=filename, size=size))
    db.commit()
    return {"upload_id": upload_id, "chunk_size": CHUNK_SIZE}

@app.get("/api/files/uploads/{upload_id}")
def upload_status(upload_id: str, user: User = Depends(current_user),
                  db: DBSession = Depends(get_db)):
    item = _get_upload(db, user, upload_id)
    return {"received": _received(user, item), "size": item.size}

@app.put("/api/files/uploads/{upload_id}")
async def upload_chunk(
    upload_id: str, offset: int, request: Request,
    x_csrf_token: Annotated[str | None, Header()] = None,
    user: User = Depends(current_user), db: DBSession = Depends(get_db),
):
    """Append one chunk. `offset` must equal the bytes already stored; otherwise 409."""
    require_csrf(request, x_csrf_token)
    item = _get_upload(db, user, upload_id)
    part = part_path(user.account_id, item.upload_id)
    current = part.stat().st_size if part.exists() else 0
    if offset != current:
        raise HTTPException(status_code=409, detail=f"Offset mismatch: server has {current} bytes")
    allowed = min(item.size - current, MAX_CHUNK)
    written = 0
    try:
        with part.open("ab") as out:
            async for chunk in request.stream():
                written += len(chunk)
                if written > allowed:
                    raise HTTPException(status_code=413, detail="Chunk is larger than allowed")
                out.write(chunk)
    except BaseException:
        # Interrupted or rejected: roll the part file back so the client can retry cleanly.
        if part.exists():
            with part.open("r+b") as f:
                f.truncate(current)
        raise
    return {"received": current + written}

@app.post("/api/files/uploads/{upload_id}/complete")
def finish_upload(
    upload_id: str, request: Request,
    x_csrf_token: Annotated[str | None, Header()] = None,
    user: User = Depends(current_user), db: DBSession = Depends(get_db),
):
    require_csrf(request, x_csrf_token)
    item = _get_upload(db, user, upload_id)
    part = part_path(user.account_id, item.upload_id)
    got = part.stat().st_size if part.exists() else 0
    if got != item.size:
        raise HTTPException(status_code=409, detail=f"Upload incomplete: server has {got} of {item.size} bytes")
    folder = safe_path(user.account_id, item.rel_dir)
    if not folder.exists() or not folder.is_dir():
        raise HTTPException(status_code=404, detail="Destination folder not found")
    destination = safe_path(user.account_id, str(Path(item.rel_dir) / item.filename))
    if destination.exists():
        raise HTTPException(status_code=409, detail="A file with that name already exists")
    os.replace(part, destination)
    db.delete(item)
    db.commit()
    return {"name": item.filename, "size": item.size}

@app.delete("/api/files/uploads/{upload_id}")
def cancel_upload(
    upload_id: str, request: Request,
    x_csrf_token: Annotated[str | None, Header()] = None,
    user: User = Depends(current_user), db: DBSession = Depends(get_db),
):
    require_csrf(request, x_csrf_token)
    item = _get_upload(db, user, upload_id)
    part_path(user.account_id, item.upload_id).unlink(missing_ok=True)
    db.delete(item)
    db.commit()
    return {"cancelled": True}

@app.get("/api/files/download")
def download_file(path: str, user: User = Depends(current_user)):
    target = safe_path(user.account_id, path)
    if not target.exists() or not target.is_file():
        raise HTTPException(status_code=404, detail="File not found")
    return FileResponse(target, filename=target.name)

@app.get("/api/files/search")
def search_files(q: str, user: User = Depends(current_user)):
    q = q.strip()
    if len(q) < 1 or len(q) > 100:
        raise HTTPException(status_code=400, detail="Enter 1 to 100 characters to search for")
    results, truncated = fileops.search_tree(user, q)
    return {"query": q, "items": results, "truncated": truncated}

@app.post("/api/files/inspect")
def inspect_paths(payload: dict, user: User = Depends(current_user)):
    """What a bulk action would touch, so the UI can show it before the user confirms."""
    files = folders = total = 0
    top_files = top_folders = 0
    for rel in fileops.normalize_paths(payload.get("paths")):
        target = fileops.resolve_existing(user, rel)
        f, d, size = fileops.tree_stats(target)
        files, folders, total = files + f, folders + d, total + size
        if target.is_dir():
            top_folders += 1
        else:
            top_files += 1
    return {"files": files, "folders": folders, "bytes": total,
            "selected_files": top_files, "selected_folders": top_folders,
            "retention_days": TRASH_DAYS}

@app.post("/api/files/delete")
def delete_paths(
    payload: dict, request: Request,
    x_csrf_token: Annotated[str | None, Header()] = None,
    user: User = Depends(current_user), db: DBSession = Depends(get_db),
):
    """Move files and folders (recursively) to the trash. Nothing is erased immediately."""
    require_csrf(request, x_csrf_token)
    paths = fileops.normalize_paths(payload.get("paths"))
    for rel in paths:  # validate everything before touching anything
        fileops.resolve_existing(user, rel)
    for rel in paths:
        fileops.move_to_trash(db, user, rel)
        db.commit()  # one at a time, so a failure part-way never leaves an item without a record
    fileops.purge_expired(db, user, TRASH_DAYS)
    return {"trashed": len(paths)}

@app.post("/api/files/rename")
def rename_path(
    payload: dict, request: Request,
    x_csrf_token: Annotated[str | None, Header()] = None,
    user: User = Depends(current_user),
):
    require_csrf(request, x_csrf_token)
    src = fileops.resolve_existing(user, str(payload.get("path", "")).strip("/"))
    new_name = fileops.clean_name(payload.get("new_name"))
    if new_name == src.name:
        return {"path": fileops.rel_of(user, src)}
    if src.parent == user_root(user.account_id) and new_name in RESERVED_DIRS:
        raise HTTPException(status_code=400, detail="That name is reserved")
    dst = src.parent / new_name
    # On case-insensitive disks (exFAT) a case-only rename "exists"; allow it when it is the same file.
    if dst.exists() and not os.path.samefile(src, dst):
        raise HTTPException(status_code=409, detail="Something with that name already exists here")
    os.rename(src, dst)
    return {"path": fileops.rel_of(user, dst)}

@app.post("/api/files/move")
def move_paths(
    payload: dict, request: Request,
    x_csrf_token: Annotated[str | None, Header()] = None,
    user: User = Depends(current_user),
):
    require_csrf(request, x_csrf_token)
    plan = fileops.plan_transfer(user, payload.get("paths"), payload.get("destination", ""), copying=False)
    for src, dst in plan:
        os.rename(src, dst)
    return {"moved": len(plan)}

@app.post("/api/files/copy")
def copy_paths(
    payload: dict, request: Request,
    x_csrf_token: Annotated[str | None, Header()] = None,
    user: User = Depends(current_user), db: DBSession = Depends(get_db),
):
    require_csrf(request, x_csrf_token)
    plan = fileops.plan_transfer(user, payload.get("paths"), payload.get("destination", ""), copying=True)
    needed = sum(fileops.tree_stats(src)[2] for src, _ in plan)
    used = directory_size(user_root(user.account_id))
    if used + _pending_upload_bytes(db, user) + needed > user.quota_bytes:
        raise HTTPException(status_code=413, detail="Not enough storage left to copy these items")
    for src, dst in plan:
        fileops.copy_item(src, dst)
    return {"copied": len(plan)}

@app.get("/api/files/zip")
def download_zip(path: Annotated[list[str], Query()], user: User = Depends(current_user)):
    """Stream the chosen files and folders as one ZIP archive (no temp file, no compression)."""
    paths = fileops.normalize_paths(path)
    targets = [fileops.resolve_existing(user, rel) for rel in paths]
    entries = fileops.zip_entries(targets)
    archive = (targets[0].name if len(targets) == 1 else "MyCloud download") + ".zip"
    return StreamingResponse(
        fileops.iter_zip(entries), media_type="application/zip",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(archive)}"},
    )

@app.get("/api/trash")
def list_trash(user: User = Depends(current_user), db: DBSession = Depends(get_db)):
    fileops.purge_expired(db, user, TRASH_DAYS)
    rows = db.query(TrashItem).filter_by(user_id=user.id).order_by(TrashItem.deleted_at.desc()).all()
    items = []
    for row in rows:
        deleted = row.deleted_at.replace(tzinfo=timezone.utc)
        items.append({
            "id": row.trash_id, "name": row.name, "is_dir": row.is_dir, "size": row.size,
            "original_path": row.original_path, "deleted_at": deleted.isoformat(),
            "expires_at": (deleted + timedelta(days=TRASH_DAYS)).isoformat(),
        })
    return {"items": items, "retention_days": TRASH_DAYS, "total_bytes": sum(r.size for r in rows)}

def _trash_row(db: DBSession, user: User, trash_id: str) -> TrashItem:
    row = db.query(TrashItem).filter_by(trash_id=trash_id, user_id=user.id).first()
    if not row:
        raise HTTPException(status_code=404, detail="Item not found in the trash")
    return row

@app.post("/api/trash/{trash_id}/restore")
def restore_trash(
    trash_id: str, request: Request,
    x_csrf_token: Annotated[str | None, Header()] = None,
    user: User = Depends(current_user), db: DBSession = Depends(get_db),
):
    require_csrf(request, x_csrf_token)
    path = fileops.restore_item(db, user, _trash_row(db, user, trash_id))
    return {"restored_to": path}

@app.delete("/api/trash/{trash_id}")
def purge_trash_item(
    trash_id: str, request: Request,
    x_csrf_token: Annotated[str | None, Header()] = None,
    user: User = Depends(current_user), db: DBSession = Depends(get_db),
):
    require_csrf(request, x_csrf_token)
    fileops.purge_item(db, user, _trash_row(db, user, trash_id))
    db.commit()
    return {"deleted": True}

@app.delete("/api/trash")
def empty_trash(
    request: Request,
    x_csrf_token: Annotated[str | None, Header()] = None,
    user: User = Depends(current_user), db: DBSession = Depends(get_db),
):
    require_csrf(request, x_csrf_token)
    rows = db.query(TrashItem).filter_by(user_id=user.id).all()
    for row in rows:
        fileops.purge_item(db, user, row)
    db.commit()
    return {"deleted": len(rows)}

@app.get("/api/files/preview")
def preview_file(path: str, user: User = Depends(current_user)):
    """Serve a file for inline viewing. Whitelisted types only; supports Range for video seeking."""
    target = safe_path(user.account_id, path)
    if not target.exists() or not target.is_file():
        raise HTTPException(status_code=404, detail="File not found")
    spec = fileops.PREVIEW_TYPES.get(target.suffix.lower().lstrip("."))
    if not spec:
        raise HTTPException(status_code=415, detail="This file type cannot be previewed")
    kind, media_type = spec
    if kind == "text" and target.stat().st_size > fileops.TEXT_PREVIEW_MAX:
        raise HTTPException(status_code=413, detail="This file is too large to preview")
    return FileResponse(
        target, media_type=media_type, filename=target.name, content_disposition_type="inline",
        headers={"X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-cache"},
    )

@app.post("/api/files/folders")
def create_folder(
    payload: dict, request: Request,
    x_csrf_token: Annotated[str | None, Header()] = None,
    user: User = Depends(current_user),
):
    require_csrf(request, x_csrf_token)
    path = str(payload.get("path", ""))
    target = safe_path(user.account_id, path)
    if target.exists():
        raise HTTPException(status_code=409, detail="Path already exists")
    target.mkdir(parents=True, exist_ok=False)
    return {"created": True}

@app.post("/api/shares")
def create_share(
    payload: dict, request: Request,
    x_csrf_token: Annotated[str | None, Header()] = None,
    user: User = Depends(current_user), db: DBSession = Depends(get_db)
):
    require_csrf(request, x_csrf_token)
    path = str(payload.get("path", ""))
    target = safe_path(user.account_id, path)
    if not target.exists() or not target.is_file():
        raise HTTPException(status_code=404, detail="File not found")
    hours = int(payload.get("expires_in_hours", 24))
    if hours < 1 or hours > 168:
        raise HTTPException(status_code=400, detail="Share expiry must be 1–168 hours")
    raw = new_token()
    share = Share(token_hash=token_digest(raw), user_id=user.id,
                  relative_path=path, expires_at=session_expiry(hours / 24))
    db.add(share)
    db.commit()
    return {"token": raw, "expires_at": share.expires_at.isoformat(),
            "path": f"/api/shares/{raw}"}

@app.get("/api/shares/{token}")
def download_shared(token: str, db: DBSession = Depends(get_db)):
    share = db.query(Share).filter_by(token_hash=token_digest(token)).first()
    if not share or share.expires_at.replace(tzinfo=timezone.utc) <= now():
        raise HTTPException(status_code=404, detail="Share link expired or unavailable")
    user = db.query(User).filter_by(id=share.user_id).first()
    if not user or user.disabled:
        raise HTTPException(status_code=404, detail="Share unavailable")
    target = safe_path(user.account_id, share.relative_path)
    if not target.exists() or not target.is_file():
        raise HTTPException(status_code=404, detail="File unavailable")
    return FileResponse(target, filename=target.name)

@app.get("/api/admin/users")
def list_users(admin: User = Depends(current_user), db: DBSession = Depends(get_db)):
    require_admin(admin)
    users = db.query(User).order_by(User.id).all()
    return [{"account_id": u.account_id, "role": u.role, "disabled": u.disabled,
             "quota_bytes": u.quota_bytes} for u in users]
