import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, uploadFile } from "../api.js";
import Icon from "../components/Icon.jsx";
import { formatBytes, formatDate, joinPath } from "../format.js";
import { useSpecular } from "../hooks.js";
import { previewKind } from "../preview.js";
import { DeleteDialog, FolderDialog, PickerDialog, RenameDialog, ShareDialog } from "./FileDialogs.jsx";
import PreviewDialog from "./PreviewDialog.jsx";

const DRAG_TYPE = "application/x-mycloud-paths";
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/* ───────── types, sorting, filtering ───────── */

const TYPES = [
  { id: "all", label: "All types" },
  { id: "folders", label: "Folders only" },
  { id: "images", label: "Images" },
  { id: "documents", label: "Documents" },
  { id: "media", label: "Audio and video" },
  { id: "archives", label: "Archives" },
];
const EXT = {
  images: ["jpg", "jpeg", "png", "gif", "webp", "svg", "heic", "bmp", "avif", "tif", "tiff"],
  documents: ["pdf", "doc", "docx", "txt", "md", "rtf", "odt", "xls", "xlsx", "csv", "ppt", "pptx", "epub"],
  media: ["mp3", "wav", "flac", "m4a", "ogg", "mp4", "mkv", "mov", "avi", "webm"],
  archives: ["zip", "rar", "7z", "tar", "gz", "bz2", "xz", "iso"],
};
const extOf = (name) => {
  const i = name.lastIndexOf(".");
  return i > 0 ? name.slice(i + 1).toLowerCase() : "";
};
const typeOf = (row) => {
  if (row.is_dir) return "folders";
  const e = extOf(row.name);
  for (const [kind, list] of Object.entries(EXT)) if (list.includes(e)) return kind;
  return "other";
};
const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
const COMPARE = {
  name: byName,
  size: (a, b) => (a.size ?? 0) - (b.size ?? 0) || byName(a, b),
  modified: (a, b) => new Date(a.modified) - new Date(b.modified) || byName(a, b),
  type: (a, b) => extOf(a.name).localeCompare(extOf(b.name)) || byName(a, b),
};

function triggerDownload(url, name) {
  const a = document.createElement("a");
  a.href = url;
  if (name) a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export default function FilesView({ onUsage, notify }) {
  const pane = useSpecular();
  const [path, setPath] = useState("");
  const [items, setItems] = useState(null);
  const [error, setError] = useState("");
  const [dialog, setDialog] = useState(null); // { type, rows? }
  const [preview, setPreview] = useState(null); // path of the file being previewed
  const [uploads, setUploads] = useState([]);
  const [dragging, setDragging] = useState(false); // files being dragged in from the computer
  const [dropTarget, setDropTarget] = useState(null); // path of the folder an internal drag is hovering
  const [selected, setSelected] = useState(() => new Set());
  const [query, setQuery] = useState("");
  const [results, setResults] = useState(null);
  const [searchTick, setSearchTick] = useState(0);
  const [sortKey, setSortKey] = useState("name");
  const [sortDir, setSortDir] = useState(1);
  const [typeFilter, setTypeFilter] = useState("all");

  const dragDepth = useRef(0);
  const dragPaths = useRef([]);
  const lastIndex = useRef(null);
  const fileInput = useRef(null);
  const selectAll = useRef(null);
  const nextId = useRef(0);
  const loadSeq = useRef(0);
  const pathRef = useRef(path);
  pathRef.current = path;

  const searching = query.trim() !== "";
  const segments = path.split("/").filter(Boolean);
  const here = segments.length ? segments[segments.length - 1] : "All files";

  /* ───────── data ───────── */

  const load = useCallback(
    async (p) => {
      const seq = ++loadSeq.current;
      try {
        const data = await api.list(p);
        if (seq !== loadSeq.current) return;
        setItems(data.items);
        setError("");
        onUsage({ used: data.used_bytes, quota: data.quota_bytes });
      } catch (e) {
        if (seq !== loadSeq.current) return;
        setItems([]);
        setError(e.message);
      }
    },
    [onUsage]
  );

  useEffect(() => {
    setItems(null);
    load(path);
  }, [path, load]);

  useEffect(() => {
    const term = query.trim();
    if (!term) {
      setResults(null);
      return undefined;
    }
    let off = false;
    const timer = setTimeout(async () => {
      try {
        const r = await api.search(term);
        if (!off) {
          setResults(r);
          setError("");
        }
      } catch (e) {
        if (!off) {
          setResults({ items: [], truncated: false });
          setError(e.message);
        }
      }
    }, 300);
    return () => {
      off = true;
      clearTimeout(timer);
    };
  }, [query, searchTick]);

  const refresh = useCallback(() => {
    load(pathRef.current);
    setSearchTick((t) => t + 1);
  }, [load]);

  /* ───────── rows ───────── */

  const baseRows = useMemo(() => {
    if (searching) {
      return (results?.items || []).map((r) => ({
        ...r,
        parent: r.path.includes("/") ? r.path.slice(0, r.path.lastIndexOf("/")) : "",
      }));
    }
    return (items || []).map((i) => ({ ...i, path: joinPath(path, i.name), parent: path }));
  }, [searching, results, items, path]);

  const rows = useMemo(() => {
    const kept = baseRows.filter((r) => {
      if (typeFilter === "all") return true;
      if (typeFilter === "folders") return r.is_dir;
      return r.is_dir || typeOf(r) === typeFilter; // folders stay visible so you can still navigate
    });
    return kept.sort((a, b) => b.is_dir - a.is_dir || sortDir * COMPARE[sortKey](a, b));
  }, [baseRows, typeFilter, sortKey, sortDir]);

  // keep the selection limited to rows that still exist
  useEffect(() => {
    setSelected((prev) => {
      if (!prev.size) return prev;
      const live = new Set(rows.map((r) => r.path));
      const next = new Set([...prev].filter((p) => live.has(p)));
      return next.size === prev.size ? prev : next;
    });
  }, [rows]);

  const previewable = useMemo(() => rows.filter((r) => !r.is_dir && previewKind(r.name)), [rows]);
  const closePreview = useCallback(() => setPreview(null), []);

  const selectedRows = useMemo(() => rows.filter((r) => selected.has(r.path)), [rows, selected]);
  const allSelected = rows.length > 0 && selectedRows.length === rows.length;

  useEffect(() => {
    if (selectAll.current) selectAll.current.indeterminate = selected.size > 0 && !allSelected;
  }, [selected, allSelected]);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape" && !dialog && selected.size) setSelected(new Set());
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [dialog, selected]);

  /* ───────── navigation & selection ───────── */

  function openFolder(p) {
    setQuery("");
    setSelected(new Set());
    lastIndex.current = null;
    setPath(p);
  }

  function toggleRow(row, index, { shift = false, additive = true } = {}) {
    setSelected((prev) => {
      const next = additive || shift ? new Set(prev) : new Set();
      if (shift && lastIndex.current != null) {
        const [a, b] = [lastIndex.current, index].sort((x, y) => x - y);
        rows.slice(a, b + 1).forEach((r) => next.add(r.path));
      } else if (prev.has(row.path) && (additive || prev.size === 1)) {
        next.delete(row.path);
      } else {
        next.add(row.path);
      }
      return next;
    });
    lastIndex.current = index;
  }

  function onRowClick(e, row, index) {
    if (e.target.closest("button, a, input, select")) return;
    toggleRow(row, index, { shift: e.shiftKey, additive: e.ctrlKey || e.metaKey });
  }

  function toggleAll() {
    setSelected(allSelected ? new Set() : new Set(rows.map((r) => r.path)));
  }

  function sortBy(key) {
    if (key === sortKey) setSortDir((d) => -d);
    else {
      setSortKey(key);
      setSortDir(key === "modified" || key === "size" ? -1 : 1);
    }
  }

  /* ───────── uploads (from the computer) ───────── */

  async function uploadMany(fileList) {
    const files = Array.from(fileList);
    if (!files.length) return;
    const target = pathRef.current;
    for (const file of files) {
      const id = ++nextId.current;
      setUploads((u) => [...u, { id, name: file.name, progress: 0, error: "" }]);
      try {
        await uploadFile(file, target, (progress) =>
          setUploads((u) => u.map((x) => (x.id === id ? { ...x, progress } : x)))
        );
        setUploads((u) => u.filter((x) => x.id !== id));
        notify(`Uploaded ${file.name}`);
      } catch (e) {
        setUploads((u) => u.map((x) => (x.id === id ? { ...x, error: e.message } : x)));
      }
    }
    refresh();
  }

  const dismissUpload = (id) => setUploads((u) => u.filter((x) => x.id !== id));
  const isFileDrag = (e) => e.dataTransfer?.types?.includes("Files");
  const isInternalDrag = (e) => e.dataTransfer?.types?.includes(DRAG_TYPE);

  function onPaneDragEnter(e) {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    dragDepth.current++;
    setDragging(true);
  }
  function onPaneDragLeave() {
    if (!dragging) return;
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragging(false);
  }
  function onPaneDrop(e) {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    const files = [];
    let skipped = 0;
    const dropped = Array.from(e.dataTransfer.items || []);
    if (dropped.length) {
      for (const it of dropped) {
        if (it.kind !== "file") continue;
        if (it.webkitGetAsEntry?.()?.isDirectory) {
          skipped++;
          continue;
        }
        const f = it.getAsFile();
        if (f) files.push(f);
      }
    } else {
      files.push(...Array.from(e.dataTransfer.files));
    }
    if (skipped) notify("Folders cannot be uploaded. Create a folder, then upload its files.");
    uploadMany(files);
  }

  /* ───────── drag to move (inside MyCloud) ───────── */

  function onRowDragStart(e, row) {
    const paths = selected.has(row.path) ? [...selected] : [row.path];
    dragPaths.current = paths;
    e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(paths));
    e.dataTransfer.effectAllowed = "move";
  }

  const canDropOn = (target) =>
    !dragPaths.current.some((p) => p === target || target.startsWith(`${p}/`));

  function targetHandlers(target) {
    return {
      onDragOver: (e) => {
        if (!isInternalDrag(e) || !canDropOn(target)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        if (dropTarget !== target) setDropTarget(target);
      },
      onDragLeave: () => setDropTarget((t) => (t === target ? null : t)),
      onDrop: (e) => {
        if (!isInternalDrag(e) || !canDropOn(target)) return;
        e.preventDefault();
        e.stopPropagation();
        setDropTarget(null);
        let paths = [];
        try {
          paths = JSON.parse(e.dataTransfer.getData(DRAG_TYPE));
        } catch {
          return;
        }
        moveBy(paths, target);
      },
    };
  }

  async function moveBy(paths, destination) {
    try {
      const r = await api.move(paths, destination);
      notify(`Moved ${plural(r.moved, "item", "items")}`);
      setSelected(new Set());
      setError("");
      refresh();
    } catch (e) {
      setError(e.message);
    }
  }

  /* ───────── actions ───────── */

  const closeDialog = () => setDialog(null);
  const after = (message) => {
    closeDialog();
    notify(message);
    setSelected(new Set());
    refresh();
  };

  function downloadRows(list) {
    if (list.length === 1 && !list[0].is_dir) return triggerDownload(api.downloadUrl(list[0].path), list[0].name);
    const url = api.zipUrl(list.map((r) => r.path));
    if (url.length > 6000) return setError("That is too many items for one download. Select fewer and try again.");
    triggerDownload(url, list.length === 1 ? `${list[0].name}.zip` : "MyCloud download.zip");
  }

  const single = selectedRows.length === 1 ? selectedRows[0] : null;

  return (
    <section
      ref={pane}
      className="glass pane"
      style={{ "--r": "30px" }}
      onDragEnter={onPaneDragEnter}
      onDragOver={(e) => dragging && e.preventDefault()}
      onDragLeave={onPaneDragLeave}
      onDrop={onPaneDrop}
    >
      <header className="pane-head">
        {searching ? (
          <h2 className="search-title">Results for “{query.trim()}”</h2>
        ) : (
          <nav className="crumbs" aria-label="Folder path">
            <button onClick={() => openFolder("")} aria-current={segments.length === 0 ? "page" : undefined}
              className={dropTarget === "" ? "drop-target" : undefined}
              {...(segments.length ? targetHandlers("") : {})}>
              All files
            </button>
            {segments.map((seg, i) => {
              const target = segments.slice(0, i + 1).join("/");
              const last = i === segments.length - 1;
              return (
                <span key={target} className="crumb">
                  <span className="sep" aria-hidden="true">/</span>
                  <button onClick={() => openFolder(target)} aria-current={last ? "page" : undefined}
                    className={dropTarget === target ? "drop-target" : undefined}
                    {...(last ? {} : targetHandlers(target))}>
                    {seg}
                  </button>
                </span>
              );
            })}
          </nav>
        )}
        <div className="actions">
          <div className="search">
            <Icon name="search" />
            <input
              type="search"
              className="input"
              aria-label="Search all files by name"
              placeholder="Search files"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setSelected(new Set());
              }}
              onKeyDown={(e) => e.key === "Escape" && setQuery("")}
            />
          </div>
          <button className="btn" onClick={() => setDialog({ type: "folder" })}>
            <Icon name="folderPlus" />
            New folder
          </button>
          <button className="btn primary" onClick={() => fileInput.current?.click()}>
            <Icon name="upload" />
            Upload
          </button>
          <input ref={fileInput} type="file" multiple hidden
            onChange={(e) => {
              uploadMany(e.target.files);
              e.target.value = "";
            }} />
        </div>
      </header>
      <div className="rule" aria-hidden="true" />

      <div className="toolbar-row">
        {selectedRows.length > 0 ? (
          <div className="bulkbar" role="toolbar" aria-label="Actions for selected items">
            <span className="bulk-count">{selectedRows.length} selected</span>
            <button className="btn quiet" onClick={() => downloadRows(selectedRows)}>
              <Icon name="download" />Download
            </button>
            {single && (
              <button className="btn quiet" onClick={() => setDialog({ type: "rename", rows: [single] })}>
                <Icon name="pencil" />Rename
              </button>
            )}
            <button className="btn quiet" onClick={() => setDialog({ type: "move", rows: selectedRows })}>
              <Icon name="move" />Move
            </button>
            <button className="btn quiet" onClick={() => setDialog({ type: "copy", rows: selectedRows })}>
              <Icon name="copy" />Copy
            </button>
            {single && !single.is_dir && (
              <button className="btn quiet" onClick={() => setDialog({ type: "share", rows: [single] })}>
                <Icon name="link" />Share
              </button>
            )}
            <button className="btn quiet danger" onClick={() => setDialog({ type: "delete", rows: selectedRows })}>
              <Icon name="trash" />Delete
            </button>
            <button className="btn quiet icon-btn" aria-label="Clear selection" title="Clear selection (Esc)"
              onClick={() => setSelected(new Set())}>
              <Icon name="close" />
            </button>
          </div>
        ) : (
          <div className="filterbar">
            <label className="sr-only" htmlFor="type-filter">Filter by type</label>
            <select id="type-filter" className="input compact" value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}>
              {TYPES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
            </select>
            <span className="count">
              {items === null && !searching ? "" : `${plural(rows.length, "item", "items")}`}
            </span>
          </div>
        )}
      </div>

      {uploads.length > 0 && (
        <ul className="uploads" aria-label="Uploads in progress">
          {uploads.map((u) => (
            <li key={u.id} className={u.error ? "up failed" : "up"}>
              <span className="up-name">{u.name}</span>
              {u.error ? (
                <>
                  <span className="up-msg" role="alert">{u.error}</span>
                  <button className="btn quiet" onClick={() => dismissUpload(u.id)}>Dismiss</button>
                </>
              ) : (
                <>
                  <span className="up-pct">{Math.round(u.progress * 100)}%</span>
                  <span className="bar" aria-hidden="true"><span style={{ width: `${u.progress * 100}%` }} /></span>
                </>
              )}
            </li>
          ))}
        </ul>
      )}

      {error && (
        <div className="error pad" role="alert">
          {error} <button className="btn quiet" onClick={refresh}>Try again</button>
        </div>
      )}

      <div className="table-wrap">
        {rows.length > 0 && (
          <table className="files">
            <thead>
              <tr>
                <th scope="col" className="check">
                  <input ref={selectAll} type="checkbox" checked={allSelected} onChange={toggleAll}
                    aria-label="Select all items" />
                </th>
                <SortHead id="name" label="Name" {...{ sortKey, sortDir, sortBy }} />
                {searching && <th scope="col" className="where">Location</th>}
                <SortHead id="size" label="Size" cls="size" {...{ sortKey, sortDir, sortBy }} />
                <SortHead id="modified" label="Modified" cls="when" {...{ sortKey, sortDir, sortBy }} />
                <th scope="col"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => {
                const isSel = selected.has(row.path);
                const dropProps = row.is_dir ? targetHandlers(row.path) : {};
                return (
                  <tr
                    key={row.path}
                    className={(isSel ? "selected " : "") + (dropTarget === row.path ? "drop-target" : "")}
                    draggable
                    onClick={(e) => onRowClick(e, row, index)}
                    onDragStart={(e) => onRowDragStart(e, row)}
                    onDragEnd={() => setDropTarget(null)}
                    {...dropProps}
                  >
                    <td className="check">
                      <input type="checkbox" checked={isSel} aria-label={`Select ${row.name}`}
                        onChange={(e) => toggleRow(row, index, { shift: e.nativeEvent.shiftKey })} />
                    </td>
                    <td className="name">
                      <div className="name-cell">
                        <Icon name={row.is_dir ? "folder" : "file"} />
                        {row.is_dir ? (
                          <button className="label folder-link" onClick={() => openFolder(row.path)}>{row.name}</button>
                        ) : previewKind(row.name) ? (
                          <button className="label folder-link" title={`Preview ${row.name}`}
                            onClick={() => setPreview(row.path)}>{row.name}</button>
                        ) : (
                          <span className="label" title={row.name}>{row.name}</span>
                        )}
                      </div>
                    </td>
                    {searching && (
                      <td className="where">
                        <button className="where-link" onClick={() => openFolder(row.parent)}
                          title="Open this location">{row.parent || "All files"}</button>
                      </td>
                    )}
                    <td className="size">{row.is_dir ? "" : formatBytes(row.size)}</td>
                    <td className="when">{formatDate(row.modified)}</td>
                    <td className="acts">
                      <a className="btn quiet icon-btn"
                        href={row.is_dir ? api.zipUrl([row.path]) : api.downloadUrl(row.path)}
                        download={row.is_dir ? `${row.name}.zip` : row.name}
                        aria-label={row.is_dir ? `Download ${row.name} as ZIP` : `Download ${row.name}`}
                        title={row.is_dir ? "Download as ZIP" : "Download"}>
                        <Icon name="download" />
                      </a>
                      <button className="btn quiet icon-btn" aria-label={`Rename ${row.name}`} title="Rename"
                        onClick={() => setDialog({ type: "rename", rows: [row] })}>
                        <Icon name="pencil" />
                      </button>
                      {!row.is_dir && (
                        <button className="btn quiet icon-btn" aria-label={`Share ${row.name}`} title="Share"
                          onClick={() => setDialog({ type: "share", rows: [row] })}>
                          <Icon name="link" />
                        </button>
                      )}
                      <button className="btn quiet icon-btn danger" aria-label={`Move ${row.name} to Trash`}
                        title="Move to Trash" onClick={() => setDialog({ type: "delete", rows: [row] })}>
                        <Icon name="trash" />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {((!searching && items === null) || (searching && results === null)) && (
          <p className="empty cursor">{searching ? "Searching" : "Reading folder"}</p>
        )}
        {rows.length === 0 && !error && ((!searching && items) || (searching && results)) && (
          <p className="empty">
            {searching
              ? `Nothing matches “${query.trim()}”.`
              : baseRows.length
                ? "No items of that type in this folder."
                : "This folder is empty. Drop files here or choose Upload."}
          </p>
        )}
        {searching && results?.truncated && (
          <p className="dialog-note pad-note">Showing the first {results.items.length} matches. Refine your search to narrow them down.</p>
        )}
      </div>

      {dragging && (
        <div className="drop-hint" aria-hidden="true">
          <p>Drop to upload to {here}</p>
        </div>
      )}

      {dialog?.type === "folder" && (
        <FolderDialog onClose={closeDialog}
          onCreate={async (name) => {
            await api.createFolder(joinPath(path, name));
            after("Folder created");
          }} />
      )}
      {dialog?.type === "rename" && (
        <RenameDialog row={dialog.rows[0]} onClose={closeDialog}
          onRename={async (name) => {
            await api.rename(dialog.rows[0].path, name);
            after("Renamed");
          }} />
      )}
      {dialog?.type === "delete" && (
        <DeleteDialog rows={dialog.rows} onClose={closeDialog}
          onConfirm={async () => {
            await api.remove(dialog.rows.map((r) => r.path));
            after(dialog.rows.length === 1 ? "Moved to Trash" : `Moved ${dialog.rows.length} items to Trash`);
          }} />
      )}
      {(dialog?.type === "move" || dialog?.type === "copy") && (
        <PickerDialog mode={dialog.type} rows={dialog.rows} startPath={path} onClose={closeDialog}
          onConfirm={async (dest) => {
            const paths = dialog.rows.map((r) => r.path);
            if (dialog.type === "move") {
              const r = await api.move(paths, dest);
              after(`Moved ${plural(r.moved, "item", "items")}`);
            } else {
              const r = await api.copy(paths, dest);
              after(`Copied ${plural(r.copied, "item", "items")}`);
            }
          }} />
      )}
      {preview && (
        <PreviewDialog rows={previewable} path={preview} onSelect={setPreview} onClose={closePreview} />
      )}
      {dialog?.type === "share" && <ShareDialog row={dialog.rows[0]} onClose={closeDialog} notify={notify} />}
    </section>
  );
}

function SortHead({ id, label, cls, sortKey, sortDir, sortBy }) {
  const active = sortKey === id;
  return (
    <th scope="col" className={cls} aria-sort={active ? (sortDir === 1 ? "ascending" : "descending") : "none"}>
      <button className="sort" onClick={() => sortBy(id)}>
        {label}
        {active && <Icon name={sortDir === 1 ? "arrowUp" : "arrowDown"} />}
      </button>
    </th>
  );
}
