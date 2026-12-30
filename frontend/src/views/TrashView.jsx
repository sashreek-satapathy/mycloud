import { useCallback, useEffect, useState } from "react";
import { api } from "../api.js";
import Icon from "../components/Icon.jsx";
import Modal from "../components/Modal.jsx";
import { formatBytes, formatDate } from "../format.js";
import { useSpecular } from "../hooks.js";

function daysLeft(iso) {
  const d = Math.ceil((new Date(iso).getTime() - Date.now()) / 86400000);
  if (d <= 0) return "today";
  return d === 1 ? "in 1 day" : `in ${d} days`;
}

export default function TrashView({ notify }) {
  const pane = useSpecular();
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState(null); // { type: "purge", item } | { type: "empty" }
  const [dialogError, setDialogError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await api.trash());
      setError("");
    } catch (e) {
      setError(e.message);
      setData({ items: [], retention_days: 30, total_bytes: 0 });
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  async function restore(item) {
    try {
      const r = await api.restore(item.id);
      notify(`Restored to ${r.restored_to || "All files"}`);
      load();
    } catch (e) {
      setError(e.message);
    }
  }

  async function runConfirmed() {
    setBusy(true);
    setDialogError("");
    try {
      if (confirm.type === "purge") await api.purge(confirm.item.id);
      else await api.emptyTrash();
      notify(confirm.type === "purge" ? "Deleted permanently" : "Trash emptied");
      setConfirm(null);
      load();
    } catch (e) {
      setDialogError(e.message);
    } finally {
      setBusy(false);
    }
  }

  const items = data?.items || [];

  return (
    <section ref={pane} className="glass pane" style={{ "--r": "30px" }}>
      <header className="pane-head">
        <div>
          <h2>Trash</h2>
          {data && (
            <p className="subtle">
              Items are deleted for good after {data.retention_days} days. {items.length > 0 && `${formatBytes(data.total_bytes)} in Trash.`}
            </p>
          )}
        </div>
        <button className="btn danger-outline" disabled={items.length === 0}
          onClick={() => { setDialogError(""); setConfirm({ type: "empty" }); }}>
          <Icon name="trash" />
          Empty Trash
        </button>
      </header>
      <div className="rule" aria-hidden="true" />

      {error && <p className="error pad" role="alert">{error}</p>}

      <div className="table-wrap">
        {items.length > 0 && (
          <table className="files">
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col" className="where">Was in</th>
                <th scope="col" className="size">Size</th>
                <th scope="col" className="when">Deleted</th>
                <th scope="col" className="when">Removed for good</th>
                <th scope="col"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => {
                const parent = item.original_path.includes("/")
                  ? item.original_path.slice(0, item.original_path.lastIndexOf("/"))
                  : "";
                return (
                  <tr key={item.id}>
                    <td className="name">
                      <div className="name-cell">
                        <Icon name={item.is_dir ? "folder" : "file"} />
                        <span className="label" title={item.name}>{item.name}</span>
                      </div>
                    </td>
                    <td className="where"><span className="where-text">{parent || "All files"}</span></td>
                    <td className="size">{formatBytes(item.size)}</td>
                    <td className="when">{formatDate(item.deleted_at)}</td>
                    <td className="when">{daysLeft(item.expires_at)}</td>
                    <td className="acts">
                      <button className="btn quiet" onClick={() => restore(item)} aria-label={`Restore ${item.name}`}>
                        <Icon name="restore" />Restore
                      </button>
                      <button className="btn quiet icon-btn danger" aria-label={`Delete ${item.name} permanently`}
                        title="Delete permanently"
                        onClick={() => { setDialogError(""); setConfirm({ type: "purge", item }); }}>
                        <Icon name="trash" />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {data === null && <p className="empty cursor">Reading Trash</p>}
        {data && items.length === 0 && !error && <p className="empty">Trash is empty.</p>}
      </div>

      {confirm && (
        <Modal title={confirm.type === "purge" ? "Delete permanently?" : "Empty Trash?"} onClose={() => setConfirm(null)}>
          <p className="dialog-text">
            {confirm.type === "purge" ? (
              <>
                <span className="mono">{confirm.item.name}</span> will be erased from your storage. This cannot be undone.
              </>
            ) : (
              `Everything in Trash (${items.length} ${items.length === 1 ? "item" : "items"}, ${formatBytes(data.total_bytes)}) will be erased from your storage. This cannot be undone.`
            )}
          </p>
          {dialogError && <p className="error" role="alert">{dialogError}</p>}
          <div className="dialog-actions">
            <button className="btn" onClick={() => setConfirm(null)} autoFocus>Cancel</button>
            <button className="btn danger-solid" onClick={runConfirmed} disabled={busy}>
              {busy ? "Deleting…" : confirm.type === "purge" ? "Delete permanently" : "Empty Trash"}
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}
