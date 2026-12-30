import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api.js";
import Icon from "../components/Icon.jsx";
import { formatBytes } from "../format.js";
import { previewKind } from "../preview.js";

export default function PreviewDialog({ rows, path, onSelect, onClose }) {
  const ref = useRef(null);
  const index = rows.findIndex((r) => r.path === path);
  const row = rows[index];

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);

  useEffect(() => {
    if (index < 0) onClose(); // the file disappeared (deleted or renamed)
  }, [index, onClose]);

  const go = useCallback(
    (delta) => {
      if (rows.length < 2) return;
      onSelect(rows[(index + delta + rows.length) % rows.length].path);
    },
    [rows, index, onSelect]
  );

  function onKeyDown(e) {
    if (["VIDEO", "AUDIO", "INPUT"].includes(e.target.tagName)) return; // let media controls keep the arrows
    if (e.key === "ArrowRight") {
      e.preventDefault();
      go(1);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      go(-1);
    }
  }

  return (
    <dialog
      ref={ref}
      className="glass modal preview"
      aria-labelledby="preview-title"
      onClose={onClose}
      onKeyDown={onKeyDown}
      onClick={(e) => e.target === ref.current && onClose()}
    >
      {row && (
        <div className="preview-body">
          <header className="preview-head">
            <div className="preview-meta">
              <h2 id="preview-title" className="preview-title" title={row.name}>{row.name}</h2>
              <p className="preview-sub">
                {rows.length > 1 ? `${index + 1} of ${rows.length} · ` : ""}
                {formatBytes(row.size)}
              </p>
            </div>
            <div className="preview-actions">
              {rows.length > 1 && (
                <>
                  <button className="btn quiet icon-btn" onClick={() => go(-1)} aria-label="Previous file" title="Previous (←)">
                    <Icon name="chevronLeft" />
                  </button>
                  <button className="btn quiet icon-btn" onClick={() => go(1)} aria-label="Next file" title="Next (→)">
                    <Icon name="chevronRight" />
                  </button>
                </>
              )}
              <a className="btn quiet icon-btn" href={api.previewUrl(row.path)} target="_blank" rel="noopener noreferrer"
                aria-label="Open in a new tab" title="Open in a new tab">
                <Icon name="external" />
              </a>
              <a className="btn quiet icon-btn" href={api.downloadUrl(row.path)} download={row.name}
                aria-label={`Download ${row.name}`} title="Download">
                <Icon name="download" />
              </a>
              <button className="btn quiet icon-btn" onClick={onClose} aria-label="Close preview" title="Close (Esc)">
                <Icon name="close" />
              </button>
            </div>
          </header>
          <div className="stage">
            <Stage key={row.path} row={row} kind={previewKind(row.name)} />
          </div>
        </div>
      )}
    </dialog>
  );
}

function Stage({ row, kind }) {
  const url = api.previewUrl(row.path);
  const [failed, setFailed] = useState("");
  const [text, setText] = useState(null);

  useEffect(() => {
    if (kind !== "text") return undefined;
    let off = false;
    fetch(url, { credentials: "same-origin" })
      .then(async (res) => {
        if (!res.ok) {
          if (res.status === 413) throw new Error("This file is too large to preview. Download it instead.");
          const body = await res.json().catch(() => null);
          throw new Error(body?.detail || "Could not load the preview.");
        }
        return res.text();
      })
      .then((t) => !off && setText(t))
      .catch((e) => !off && setFailed(e.message));
    return () => {
      off = true;
    };
  }, [url, kind]);

  const fail = () => setFailed("Your browser cannot display this file. Download it instead.");
  if (failed) return <p className="empty">{failed}</p>;

  switch (kind) {
    case "image":
      return <img className="stage-media" src={url} alt={row.name} onError={fail} />;
    case "video":
      return <video className="stage-media" src={url} controls preload="metadata" onError={fail} />;
    case "audio":
      return (
        <div className="audio-stage">
          <Icon name="file" />
          <audio src={url} controls preload="metadata" onError={fail} />
        </div>
      );
    case "pdf":
      return <iframe className="stage-frame" title={row.name} src={url} />;
    case "text":
      return text === null ? <p className="empty cursor">Loading</p> : <pre className="stage-text">{text}</pre>;
    default:
      return <p className="empty">There is no preview for this type of file.</p>;
  }
}
