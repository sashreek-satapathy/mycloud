import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api.js";
import Icon from "../components/Icon.jsx";
import Modal from "../components/Modal.jsx";
import { copyText, formatBytes, formatDate, joinPath } from "../format.js";

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function Actions({ children }) {
  return <div className="dialog-actions">{children}</div>;
}

/* ───────── New folder ───────── */

export function FolderDialog({ onClose, onCreate }) {
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    const n = name.trim();
    if (!n || n === "." || n === ".." || /[\\/]/.test(n)) return setError("Use a folder name without slashes.");
    setBusy(true);
    setError("");
    try {
      await onCreate(n);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <Modal title="New folder" onClose={onClose}>
      <form className="form" onSubmit={submit} noValidate>
        <div className="field">
          <label htmlFor="folder-name">Folder name</label>
          <input id="folder-name" className="input" value={name} onChange={(e) => setName(e.target.value)}
            autoComplete="off" spellCheck={false} />
        </div>
        {error && <p className="error" role="alert">{error}</p>}
        <Actions>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn primary" disabled={busy || !name.trim()}>
            {busy ? "Creating…" : "Create folder"}
          </button>
        </Actions>
      </form>
    </Modal>
  );
}

/* ───────── Rename ───────── */

export function RenameDialog({ row, onClose, onRename }) {
  const [name, setName] = useState(row.name);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef(null);

  useEffect(() => {
    // select the name without its extension, as file managers do
    const el = input.current;
    if (!el) return;
    el.focus();
    const dot = row.is_dir ? -1 : row.name.lastIndexOf(".");
    el.setSelectionRange(0, dot > 0 ? dot : row.name.length);
  }, [row]);

  async function submit(e) {
    e.preventDefault();
    const n = name.trim();
    if (!n || n === "." || n === ".." || /[\\/]/.test(n)) return setError("Use a name without slashes.");
    if (n === row.name) return onClose();
    setBusy(true);
    setError("");
    try {
      await onRename(n);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <Modal title={row.is_dir ? "Rename folder" : "Rename file"} onClose={onClose}>
      <form className="form" onSubmit={submit} noValidate>
        <div className="field">
          <label htmlFor="rename-input">New name</label>
          <input id="rename-input" ref={input} className="input" value={name}
            onChange={(e) => setName(e.target.value)} autoComplete="off" spellCheck={false} />
        </div>
        <p className="dialog-note">Links already shared for a renamed file stop working.</p>
        {error && <p className="error" role="alert">{error}</p>}
        <Actions>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn primary" disabled={busy || !name.trim()}>
            {busy ? "Renaming…" : "Rename"}
          </button>
        </Actions>
      </form>
    </Modal>
  );
}

/* ───────── Delete (to trash) ───────── */

export function DeleteDialog({ rows, onClose, onConfirm }) {
  const [info, setInfo] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const paths = useMemo(() => rows.map((r) => r.path), [rows]);

  useEffect(() => {
    let off = false;
    api.inspect(paths).then((d) => !off && setInfo(d)).catch((e) => !off && setError(e.message));
    return () => {
      off = true;
    };
  }, [paths]);

  async function confirm() {
    setBusy(true);
    setError("");
    try {
      await onConfirm();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  const title = rows.length === 1 ? `Move “${rows[0].name}” to Trash?` : `Move ${rows.length} items to Trash?`;
  let summary = "Counting what is inside…";
  if (info) {
    const parts = [];
    if (info.folders) parts.push(plural(info.folders, "folder", "folders"));
    if (info.files) parts.push(plural(info.files, "file", "files"));
    summary = `This affects ${parts.join(" and ") || "0 items"}, ${formatBytes(info.bytes)} in total.`;
  }

  return (
    <Modal title={title} onClose={onClose}>
      <p className="dialog-text">{summary}</p>
      {info && (
        <p className="dialog-note">
          You can restore {rows.length === 1 ? "it" : "them"} from Trash for {info.retention_days} days. Shared links
          stop working until then.
        </p>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      <Actions>
        <button className="btn" onClick={onClose} autoFocus>Cancel</button>
        <button className="btn danger-solid" onClick={confirm} disabled={busy || !info}>
          {busy ? "Moving…" : "Move to Trash"}
        </button>
      </Actions>
    </Modal>
  );
}

/* ───────── Move / copy destination picker ───────── */

export function PickerDialog({ mode, rows, startPath, onClose, onConfirm }) {
  const [dest, setDest] = useState(startPath);
  const [folders, setFolders] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const verb = mode === "move" ? "Move" : "Copy";
  const blocked = useMemo(() => rows.filter((r) => r.is_dir).map((r) => r.path), [rows]);

  useEffect(() => {
    let off = false;
    setFolders(null);
    api
      .list(dest)
      .then((d) => !off && setFolders(d.items.filter((i) => i.is_dir).map((i) => i.name)))
      .catch((e) => {
        if (off) return;
        setFolders([]);
        setError(e.message);
      });
    return () => {
      off = true;
    };
  }, [dest]);

  const segments = dest.split("/").filter(Boolean);
  const insideSelf = blocked.some((b) => dest === b || dest.startsWith(`${b}/`));
  const alreadyThere = mode === "move" && rows.every((r) => r.parent === dest);
  const visible = (folders || []).filter((name) => !blocked.includes(joinPath(dest, name)));
  const title = `${verb} ${rows.length === 1 ? `“${rows[0].name}”` : `${rows.length} items`}`;

  async function confirm() {
    setBusy(true);
    setError("");
    try {
      await onConfirm(dest);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <Modal title={title} onClose={onClose}>
      <nav className="crumbs small" aria-label="Destination path">
        <button onClick={() => setDest("")} aria-current={segments.length === 0 ? "page" : undefined}>All files</button>
        {segments.map((seg, i) => (
          <span key={segments.slice(0, i + 1).join("/")} className="crumb">
            <span className="sep" aria-hidden="true">/</span>
            <button onClick={() => setDest(segments.slice(0, i + 1).join("/"))}
              aria-current={i === segments.length - 1 ? "page" : undefined}>{seg}</button>
          </span>
        ))}
      </nav>
      <ul className="picker" aria-label="Folders">
        {folders === null && <li className="picker-note cursor">Reading folder</li>}
        {folders && visible.length === 0 && <li className="picker-note">No folders in here.</li>}
        {visible.map((name) => (
          <li key={name}>
            <button onClick={() => setDest(joinPath(dest, name))}>
              <Icon name="folder" />
              <span>{name}</span>
            </button>
          </li>
        ))}
      </ul>
      {alreadyThere && <p className="dialog-note">{rows.length === 1 ? "It is" : "They are"} already in this folder.</p>}
      {error && <p className="error" role="alert">{error}</p>}
      <Actions>
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" onClick={confirm} disabled={busy || insideSelf || alreadyThere}>
          {busy ? `${verb === "Move" ? "Moving" : "Copying"}…` : `${verb} here`}
        </button>
      </Actions>
    </Modal>
  );
}

/* ───────── Share ───────── */

const EXPIRY = [
  { hours: 1, label: "1 hour" },
  { hours: 24, label: "24 hours" },
  { hours: 72, label: "3 days" },
  { hours: 168, label: "7 days" },
];

export function ShareDialog({ row, onClose, notify }) {
  const [hours, setHours] = useState(24);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [link, setLink] = useState(null);

  async function create() {
    setBusy(true);
    setError("");
    try {
      const res = await api.share(row.path, hours);
      setLink({ url: `${window.location.origin}${res.path}`, expires: res.expires_at });
      notify("Link created");
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Share a download link" onClose={onClose}>
      <p className="dialog-text">
        Anyone with the link can download <span className="mono">{row.name}</span> until it expires.
      </p>
      {!link ? (
        <>
          <div className="field">
            <label htmlFor="expiry">Link expires after</label>
            <select id="expiry" className="input" value={hours} onChange={(e) => setHours(Number(e.target.value))}>
              {EXPIRY.map((o) => <option key={o.hours} value={o.hours}>{o.label}</option>)}
            </select>
          </div>
          {error && <p className="error" role="alert">{error}</p>}
          <Actions>
            <button className="btn" onClick={onClose}>Cancel</button>
            <button className="btn primary" onClick={create} disabled={busy}>{busy ? "Creating…" : "Create link"}</button>
          </Actions>
        </>
      ) : (
        <>
          <div className="field">
            <label htmlFor="share-url">Download link</label>
            <div className="input-row">
              <input id="share-url" className="input" readOnly value={link.url} onFocus={(e) => e.target.select()} />
              <button className="btn" onClick={async () =>
                notify((await copyText(link.url)) ? "Link copied" : "Select the link and copy it manually")}>
                <Icon name="copy" />
                Copy link
              </button>
            </div>
          </div>
          <p className="dialog-note">Expires {formatDate(link.expires)}.</p>
          <Actions>
            <button className="btn primary" onClick={onClose}>Done</button>
          </Actions>
        </>
      )}
    </Modal>
  );
}
