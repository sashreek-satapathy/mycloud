# MyCloud

A self-hosted file cloud for a Raspberry Pi and an external drive. FastAPI on the back, React on the front, SQLite for metadata, all behind Nginx in Docker.

![The MyCloud file browser](docs/files.png)

## What it does

- **Resumable uploads.** Files up to 20 GiB go up in 16 MiB chunks and pick up where they stopped after a dropped connection. Small chunks also keep every request under Cloudflare's 100 MB limit.
- **File management.** Folders, rename, move, copy, search, and in-browser preview of images, PDF, video, audio and text.
- **ZIP downloads.** Any selection streams as one archive, with no temporary file on the Pi.
- **Trash.** Deleted items can be restored for 30 days.
- **Accounts.** An admin creates accounts, each with its own folder and storage quota.
- **Share links.** Public links to a single file that expire within 7 days.

## How it is protected

- Passwords are hashed with Argon2. Session and share tokens are stored only as SHA-256 hashes.
- Session cookies are `HttpOnly` and `SameSite=Strict`, and every request that changes data needs a CSRF token.
- Every path is checked on the server: parent-folder tricks, absolute paths, symlinks and the internal folders are all refused.
- HTML and SVG files are never previewed, because they could run scripts with the user's session.

**Know before you use it.** This is a personal project and has not had a security audit. Login attempts are not rate-limited, and there is no two-factor sign-in, password reset or malware scanning. Do not expose the API or Docker ports directly to the internet. Keep a separate backup of your drive and database.

## Set it up

You need Docker on the Pi, and Node 18 or later on any machine to build the frontend.

**1. Mount the drive** at `/srv/storage`, writable by UID 1000, which is the user the API container runs as. For an exFAT drive, add this to `/etc/fstab` with your own drive's UUID (find it with `lsblk -f`):

```
UUID=XXXX-XXXX /srv/storage exfat defaults,nofail,uid=1000,gid=1000,fmask=0137,dmask=0027,iocharset=utf8 0 0
```

```bash
sudo mount -a
sudo mkdir -p /srv/storage/mycloud/users
```

**2. Configure.** Copy the example settings and set `SESSION_SECRET` in `.env` to the output of the second command. The API refuses to start without it.

```bash
cp .env.example .env
openssl rand -hex 32
```

**3. Build and start.**

```bash
cd frontend && npm install && npm run build && cd ..
mkdir -p backend/data && sudo chown -R 1000:1000 backend/data
sudo docker compose up -d --build
```

**4. Create the first admin.** The command prints the account ID you sign in with.

```bash
sudo docker compose exec api python -m app.cli create-admin --password 'A-LONG-UNIQUE-PASSWORD'
```

MyCloud is now at `http://127.0.0.1:8088` on the Pi. To reach it from elsewhere, put it behind HTTPS, for example with a Cloudflare Tunnel, and set `COOKIE_SECURE=true` in `.env` first.

## Settings

All of these live in `.env`.

| Setting | Default | Meaning |
|---|---|---|
| `SESSION_SECRET` | none, required | Random value of at least 32 characters |
| `COOKIE_SECURE` | `false` | Set to `true` when served over HTTPS |
| `SESSION_DAYS` | `7` | How long a sign-in lasts |
| `MAX_UPLOAD_BYTES` | 20 GiB | Largest single file |
| `UPLOAD_CHUNK_BYTES` | 16 MiB | Size of each upload chunk |
| `DEFAULT_QUOTA_BYTES` | 100 GiB | Storage for each new account |
| `TRASH_RETENTION_DAYS` | `30` | Days before deleted items are erased |

To change the quota of an existing account:

```bash
sudo docker compose exec api python -m app.cli set-quota --account-id USR-XXXXXXXX --gib 200
```

## Development

```bash
cd frontend && npm run dev      # hot reload; sends /api to 127.0.0.1:8088
```

```bash
cd backend && pip install -r requirements.txt pytest httpx && python -m pytest
```

The tests cover resumable uploads, path and symlink checks, account isolation, quotas, trash, ZIP downloads and share links.

```
backend/app/main.py      API routes
backend/app/storage.py   path validation
backend/app/fileops.py   move, copy, search, trash and ZIP streaming
backend/app/cli.py       create an admin, change a quota
frontend/src/views/      sign-in, files, preview, trash and accounts screens
nginx/default.conf       serves the frontend and passes /api to the backend
```
