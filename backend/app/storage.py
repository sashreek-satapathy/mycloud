import os
from pathlib import Path, PurePosixPath
from fastapi import HTTPException

STORAGE_ROOT = Path(os.getenv("STORAGE_ROOT", "/srv/mycloud/users"))
UPLOAD_DIRNAME = ".uploads"  # per-account scratch space for in-progress chunked uploads
TRASH_DIRNAME = ".trash"     # per-account recycle bin (one sub-folder per trashed item)
RESERVED_DIRS = (UPLOAD_DIRNAME, TRASH_DIRNAME)

def user_root(account_id: str) -> Path:
    root = (STORAGE_ROOT / account_id).resolve()
    base = STORAGE_ROOT.resolve()
    if root.parent != base:
        raise HTTPException(status_code=400, detail="Invalid account storage path")
    root.mkdir(parents=True, exist_ok=True)
    return root

def safe_path(account_id: str, relative: str, create_parent: bool = False) -> Path:
    if "\x00" in relative or "\\" in relative:
        raise HTTPException(status_code=400, detail="Invalid path")
    rel = PurePosixPath(relative or ".")
    if rel.is_absolute() or any(part in ("..", "") for part in rel.parts):
        raise HTTPException(status_code=400, detail="Invalid path")
    if rel.parts and rel.parts[0] in RESERVED_DIRS:
        raise HTTPException(status_code=400, detail="Invalid path")
    root = user_root(account_id)
    target = root.joinpath(*[p for p in rel.parts if p not in (".", "/")])
    # Reject symlinks in every existing component.
    current = root
    for part in [p for p in rel.parts if p not in (".", "/")]:
        current = current / part
        if current.is_symlink():
            raise HTTPException(status_code=400, detail="Symlinks are not allowed")
    resolved = target.resolve()
    if resolved != root and root not in resolved.parents:
        raise HTTPException(status_code=400, detail="Invalid path")
    if create_parent:
        resolved.parent.mkdir(parents=True, exist_ok=True)
    return resolved

def directory_size(path: Path) -> int:
    total = 0
    for item in path.rglob("*"):
        if item.is_file() and not item.is_symlink():
            try:
                total += item.stat().st_size
            except OSError:
                pass
    return total

def part_path(account_id: str, upload_id: str) -> Path:
    folder = user_root(account_id) / UPLOAD_DIRNAME
    folder.mkdir(exist_ok=True)
    return folder / f"{upload_id}.part"

def trash_dir(account_id: str) -> Path:
    folder = user_root(account_id) / TRASH_DIRNAME
    folder.mkdir(exist_ok=True)
    return folder
