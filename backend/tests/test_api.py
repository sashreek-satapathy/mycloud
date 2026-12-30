"""End-to-end API checks against a temporary database and storage folder.

Run from backend/:  pip install -r requirements.txt pytest httpx && python -m pytest
"""
import io
import os
import tempfile
import zipfile

_tmp = tempfile.mkdtemp()
os.environ.update(DATABASE_URL=f"sqlite:///{_tmp}/test.db", STORAGE_ROOT=f"{_tmp}/users",
                  SESSION_SECRET="x" * 40, COOKIE_SECURE="false")

import pytest
from fastapi.testclient import TestClient

from app.db import SessionLocal
from app.main import app
from app.models import User
from app.security import hash_password

PASSWORD = "a-long-test-password"


def make_client(account_id, role="user", quota=10**6):
    with SessionLocal() as db:
        db.add(User(account_id=account_id, password_hash=hash_password(PASSWORD), role=role, quota_bytes=quota))
        db.commit()
    client = TestClient(app)
    assert client.post("/api/auth/login", json={"account_id": account_id, "password": PASSWORD}).status_code == 200
    client.headers["X-CSRF-Token"] = client.cookies["mycloud_csrf"]
    return client


@pytest.fixture(scope="module")
def alice():
    return make_client("USR-ALICE", role="admin")


@pytest.fixture(scope="module")
def bob():
    return make_client("USR-BOB")


def upload(client, name, data, path=""):
    r = client.post("/api/files/uploads", json={"path": path, "filename": name, "size": len(data)})
    if r.status_code != 200:
        return r
    uid, half = r.json()["upload_id"], len(data) // 2
    assert client.put(f"/api/files/uploads/{uid}?offset=0", content=data[:half]).status_code == 200
    # a chunk at the wrong offset is refused, and the server says where to resume
    assert client.put(f"/api/files/uploads/{uid}?offset=0", content=data[half:]).status_code == 409
    assert client.get(f"/api/files/uploads/{uid}").json()["received"] == half
    assert client.put(f"/api/files/uploads/{uid}?offset={half}", content=data[half:]).status_code == 200
    return client.post(f"/api/files/uploads/{uid}/complete")


def test_sign_in_required_and_bad_password():
    client = TestClient(app)
    assert client.get("/api/files").status_code == 401
    assert client.post("/api/auth/login", json={"account_id": "USR-ALICE", "password": "wrong"}).status_code == 401


def test_resumable_upload_and_download(alice):
    assert upload(alice, "notes.txt", b"hello world").status_code == 200
    assert alice.get("/api/files/download?path=notes.txt").content == b"hello world"


def test_csrf_header_is_required(alice):
    assert alice.post("/api/files/folders", json={"path": "x"}, headers={"X-CSRF-Token": "bad"}).status_code == 403


@pytest.mark.parametrize("path", ["../USR-ALICE/notes.txt", "/etc/passwd", "a/../../b", ".trash", ".uploads/x", "a\\b"])
def test_unsafe_paths_are_rejected(bob, path):
    assert bob.get("/api/files/download", params={"path": path}).status_code == 400


def test_symlinks_are_rejected(bob):
    root = os.path.join(_tmp, "users", "USR-BOB")
    os.makedirs(root, exist_ok=True)
    os.symlink("/etc", os.path.join(root, "link"))
    assert bob.get("/api/files/download?path=link/passwd").status_code == 400


def test_accounts_are_isolated(bob):
    assert bob.get("/api/files/download?path=notes.txt").status_code == 404
    assert bob.get("/api/admin/users").status_code == 403


def test_quota_is_enforced(bob):
    assert upload(bob, "big.bin", b"0" * (10**6 + 1)).status_code == 413


def test_trash_and_restore(alice):
    upload(alice, "keep.txt", b"keep me")
    assert alice.post("/api/files/delete", json={"paths": ["keep.txt"]}).json() == {"trashed": 1}
    assert alice.get("/api/files/download?path=keep.txt").status_code == 404
    item = alice.get("/api/trash").json()["items"][0]
    assert alice.post(f"/api/trash/{item['id']}/restore").status_code == 200
    assert alice.get("/api/files/download?path=keep.txt").content == b"keep me"


def test_zip_download(alice):
    alice.post("/api/files/folders", json={"path": "photos"})
    upload(alice, "a.txt", b"aa", path="photos")
    archive = zipfile.ZipFile(io.BytesIO(alice.get("/api/files/zip?path=photos").content))
    assert archive.testzip() is None and archive.read("photos/a.txt") == b"aa"


def test_share_link_works_signed_out(alice):
    link = alice.post("/api/shares", json={"path": "notes.txt"}).json()["path"]
    assert TestClient(app).get(link).content == b"hello world"
    assert TestClient(app).get("/api/shares/not-a-token").status_code == 404


def test_html_and_svg_are_never_previewed(alice):
    upload(alice, "page.svg", b"<svg/>")
    assert alice.get("/api/files/preview?path=page.svg").status_code == 415
