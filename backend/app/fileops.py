"""Server-side file operations. Every path is validated through storage.safe_path, which rejects
traversal, absolute paths, symlinks and the reserved .uploads / .trash folders."""
import os
import secrets
import shutil
import zipfile
from datetime import datetime, timedelta, timezone
from pathlib import Path, PurePosixPath

from fastapi import HTTPException
from sqlalchemy.orm import Session as DBSession

from .models import TrashItem, User
from .storage import RESERVED_DIRS, safe_path, trash_dir, user_root

MAX_BATCH = 500

# Types the browser may display inline. Anything else stays download-only. SVG and HTML are
# deliberately absent: served from our own origin they could run scripts with the user's session.
_TEXT = ("txt md csv tsv json log yaml yml toml ini conf py js jsx ts tsx css sh sql rs go java c h cpp rb php").split()
PREVIEW_TYPES: dict[str, tuple[str, str]] = {
    **{e: ("image", m) for e, m in {
        "jpg": "image/jpeg", "jpeg": "image/jpeg", "png": "image/png", "gif": "image/gif",
        "webp": "image/webp", "avif": "image/avif", "bmp": "image/bmp"}.items()},
    "pdf": ("pdf", "application/pdf"),
    **{e: ("video", m) for e, m in {
        "mp4": "video/mp4", "m4v": "video/mp4", "webm": "video/webm", "mov": "video/quicktime"}.items()},
    **{e: ("audio", m) for e, m in {
        "mp3": "audio/mpeg", "wav": "audio/wav", "flac": "audio/flac", "m4a": "audio/mp4",
        "ogg": "audio/ogg", "opus": "audio/ogg"}.items()},
    **{e: ("text", "text/plain; charset=utf-8") for e in _TEXT},
}
TEXT_PREVIEW_MAX = 2 * 1024 * 1024  # larger text files are download-only


# ───────── validation helpers ─────────

def clean_name(raw) -> str:
    name = str(raw or "").strip()
    if not name or name in (".", "..") or len(name) > 255 or any(c in name for c in ("/", "\\", "\x00")):
        raise HTTPException(status_code=400, detail="Invalid name")
    return name


def normalize_paths(raw) -> list[str]:
    """Validate a list of relative paths: strings, no duplicates, no path nested inside another."""
    if not isinstance(raw, list) or not raw or len(raw) > MAX_BATCH:
        raise HTTPException(status_code=400, detail=f"Provide between 1 and {MAX_BATCH} paths")
    clean = []
    for item in raw:
        if not isinstance(item, str) or not item.strip("/"):
            raise HTTPException(status_code=400, detail="Invalid path")
        clean.append(item.strip("/"))
    unique = sorted(set(clean))
    kept: list[str] = []
    for path in unique:
        if not any(path == k or path.startswith(k + "/") for k in kept):
            kept.append(path)
    return kept


def resolve_existing(user: User, rel: str) -> Path:
    target = safe_path(user.account_id, rel)
    if target == user_root(user.account_id):
        raise HTTPException(status_code=400, detail="The top-level folder cannot be changed")
    if not target.exists():
        raise HTTPException(status_code=404, detail=f'"{PurePosixPath(rel).name}" was not found')
    return target


def rel_of(user: User, path: Path) -> str:
    return path.relative_to(user_root(user.account_id)).as_posix()


# ───────── sizes and names ─────────

def tree_stats(path: Path) -> tuple[int, int, int]:
    """(files, folders, bytes) under path. A folder counts itself; symlinks are ignored."""
    if path.is_symlink():
        return 0, 0, 0
    if not path.is_dir():
        try:
            return 1, 0, path.stat().st_size
        except OSError:
            return 0, 0, 0
    files, folders, size = 0, 1, 0
    for dirpath, dirnames, filenames in os.walk(path, followlinks=False):
        base = Path(dirpath)
        dirnames[:] = [d for d in dirnames if not (base / d).is_symlink()]
        folders += len(dirnames)
        for filename in filenames:
            file = base / filename
            if file.is_symlink():
                continue
            try:
                size += file.stat().st_size
                files += 1
            except OSError:
                pass
    return files, folders, size


def unique_name(folder: Path, name: str, tag: str, is_dir: bool, taken=()) -> str:
    """name, or 'name (tag)', 'name (tag 2)'... whichever is free in folder."""
    if name not in taken and not (folder / name).exists():
        return name
    stem, ext = (name, "") if is_dir else (Path(name).stem, Path(name).suffix)
    if not stem:  # dotfile like ".env"
        stem, ext = name, ""
    n = 1
    while True:
        label = f" ({tag})" if n == 1 else f" ({tag} {n})"
        candidate = f"{stem}{label}{ext}"
        if candidate not in taken and not (folder / candidate).exists():
            return candidate
        n += 1


def _skip_links(directory, names):
    return [n for n in names if os.path.islink(os.path.join(directory, n))]


def copy_item(src: Path, dst: Path) -> None:
    if src.is_dir():
        shutil.copytree(src, dst, ignore=_skip_links)
    else:
        shutil.copy2(src, dst)


# ───────── move / copy planning ─────────

def plan_transfer(user: User, raw_paths, destination: str, copying: bool) -> list[tuple[Path, Path]]:
    """Validate everything first and return [(source, target)] so nothing is half-done."""
    paths = normalize_paths(raw_paths)
    dest = safe_path(user.account_id, str(destination or ""))
    if not dest.exists() or not dest.is_dir():
        raise HTTPException(status_code=404, detail="Destination folder not found")
    plan, taken, conflicts = [], set(), []
    for rel in paths:
        src = resolve_existing(user, rel)
        if src.is_dir() and (dest == src or src in dest.parents):
            raise HTTPException(status_code=400, detail="A folder cannot be moved or copied into itself")
        if not copying and src.parent == dest:
            raise HTTPException(status_code=400, detail=f'"{src.name}" is already in that folder')
        if copying:
            name = unique_name(dest, src.name, "copy", src.is_dir(), taken)
        else:
            name = src.name
            if name in taken or (dest / name).exists():
                conflicts.append(name)
        taken.add(name)
        plan.append((src, dest / name))
    if conflicts:
        shown = ", ".join(conflicts[:5]) + ("…" if len(conflicts) > 5 else "")
        raise HTTPException(status_code=409, detail=f"Already exists in the destination: {shown}")
    return plan


# ───────── search ─────────

def search_tree(user: User, query: str, limit: int = 200):
    root = user_root(user.account_id)
    q = query.lower()
    hits, truncated = [], False
    for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
        base = Path(dirpath)
        dirnames[:] = [d for d in dirnames
                       if not (base == root and d in RESERVED_DIRS) and not (base / d).is_symlink()]
        for name, is_dir in [(d, True) for d in dirnames] + [(f, False) for f in filenames]:
            if q not in name.lower():
                continue
            entry = base / name
            if entry.is_symlink():
                continue
            if len(hits) >= limit:
                truncated = True
                break
            try:
                stat = entry.stat()
            except OSError:
                continue
            hits.append({
                "name": name,
                "path": entry.relative_to(root).as_posix(),
                "is_dir": is_dir,
                "size": None if is_dir else stat.st_size,
                "modified": datetime.fromtimestamp(stat.st_mtime, timezone.utc).isoformat(),
            })
        if truncated:
            break
    hits.sort(key=lambda h: (not h["is_dir"], not h["name"].lower().startswith(q), h["name"].lower()))
    return hits, truncated


# ───────── trash ─────────

def move_to_trash(db: DBSession, user: User, rel: str) -> TrashItem:
    target = resolve_existing(user, rel)
    is_dir = target.is_dir()
    size = tree_stats(target)[2]
    trash_id = secrets.token_hex(12)
    holder = trash_dir(user.account_id) / trash_id
    holder.mkdir(parents=True)
    os.replace(target, holder / target.name)
    item = TrashItem(trash_id=trash_id, user_id=user.id, name=target.name,
                     original_path=rel_of(user, target), is_dir=is_dir, size=size)
    db.add(item)
    return item


def _holder(user: User, item: TrashItem) -> Path:
    return trash_dir(user.account_id) / item.trash_id


def purge_item(db: DBSession, user: User, item: TrashItem) -> None:
    shutil.rmtree(_holder(user, item), ignore_errors=True)
    db.delete(item)


def purge_expired(db: DBSession, user: User, days: int) -> int:
    cutoff = datetime.now(timezone.utc) - timedelta(days=days)
    stale = db.query(TrashItem).filter(TrashItem.user_id == user.id, TrashItem.deleted_at < cutoff).all()
    for item in stale:
        purge_item(db, user, item)
    if stale:
        db.commit()
    return len(stale)


def restore_item(db: DBSession, user: User, item: TrashItem) -> str:
    src = _holder(user, item) / item.name
    if not src.exists():
        purge_item(db, user, item)
        db.commit()
        raise HTTPException(status_code=404, detail="This item is no longer on disk")
    parent_rel = PurePosixPath(item.original_path).parent.as_posix()
    parent = safe_path(user.account_id, "" if parent_rel == "." else parent_rel)
    try:
        parent.mkdir(parents=True, exist_ok=True)
    except OSError:
        raise HTTPException(status_code=409, detail="The original location is no longer available")
    name = unique_name(parent, item.name, "restored", item.is_dir)
    os.replace(src, parent / name)
    shutil.rmtree(_holder(user, item), ignore_errors=True)
    db.delete(item)
    db.commit()
    return rel_of(user, parent / name)


# ───────── zip streaming ─────────

class _Sink:
    """Write-only buffer so ZipFile can stream without seeking or temp files."""
    def __init__(self):
        self._chunks: list[bytes] = []

    def write(self, data) -> int:
        self._chunks.append(bytes(data))
        return len(data)

    def flush(self) -> None:
        pass

    def drain(self) -> bytes:
        data = b"".join(self._chunks)
        self._chunks.clear()
        return data


def zip_entries(targets: list[Path]) -> list[tuple[Path, str, bool]]:
    entries, used_top = [], set()
    for target in targets:
        top = unique_name(Path("/nonexistent-zip-root"), target.name, "2", target.is_dir(), used_top)
        used_top.add(top)
        if not target.is_dir():
            entries.append((target, top, False))
            continue
        entries.append((target, top, True))
        for dirpath, dirnames, filenames in os.walk(target, followlinks=False):
            base = Path(dirpath)
            dirnames[:] = sorted(d for d in dirnames if not (base / d).is_symlink())
            prefix = PurePosixPath(top, *base.relative_to(target).parts)
            for d in dirnames:
                entries.append((base / d, str(prefix / d), True))
            for f in sorted(filenames):
                if not (base / f).is_symlink():
                    entries.append((base / f, str(prefix / f), False))
    return entries


def iter_zip(entries):
    sink = _Sink()
    with zipfile.ZipFile(sink, "w", zipfile.ZIP_STORED, allowZip64=True) as zf:
        for fs, arcname, is_dir in entries:
            if is_dir:
                zf.mkdir(arcname)
            else:
                try:
                    info = zipfile.ZipInfo.from_file(fs, arcname)
                except ValueError:  # timestamp outside the range ZIP can store
                    info = zipfile.ZipInfo(arcname)
                    info.file_size = fs.stat().st_size
                info.compress_type = zipfile.ZIP_STORED
                with open(fs, "rb") as src, zf.open(info, "w") as out:
                    while True:
                        chunk = src.read(1024 * 1024)
                        if not chunk:
                            break
                        out.write(chunk)
                        data = sink.drain()
                        if data:
                            yield data
            data = sink.drain()
            if data:
                yield data
    data = sink.drain()  # central directory is written when the archive closes
    if data:
        yield data
