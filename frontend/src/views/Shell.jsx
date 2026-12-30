import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api.js";
import Crest from "../components/Crest.jsx";
import Icon from "../components/Icon.jsx";
import { formatBytes } from "../format.js";
import { useSpecular } from "../hooks.js";
import FilesView from "./FilesView.jsx";
import AccountsView from "./AccountsView.jsx";
import TrashView from "./TrashView.jsx";

export default function Shell({ user, onSignedOut }) {
  const rail = useSpecular();
  const [view, setView] = useState("files");
  const [usage, setUsage] = useState({ used: null, quota: user.quota_bytes });
  const [toast, setToast] = useState("");
  const toastTimer = useRef(0);
  const isAdmin = user.role === "admin";

  const notify = useCallback((message) => {
    setToast(message);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(""), 3500);
  }, []);
  useEffect(() => () => clearTimeout(toastTimer.current), []);

  async function signOut() {
    try {
      await api.logout();
    } catch {
      /* session may already be gone; leave either way */
    }
    onSignedOut();
  }

  const pct = usage.used != null && usage.quota ? Math.min(100, (usage.used / usage.quota) * 100) : 0;

  return (
    <div className="shell">
      <aside ref={rail} className="glass rail" style={{ "--r": "28px" }}>
        <div className="brand">
          <Crest size={46} />
          <div>
            <div className="brand-name">MyCloud</div>
            <div className="brand-id">{user.account_id}</div>
            <div className="brand-role">{isAdmin ? "Administrator" : "Member"}</div>
          </div>
        </div>

        <nav className="nav" aria-label="Sections">
          <button aria-current={view === "files" ? "page" : undefined} onClick={() => setView("files")}>
            <Icon name="folder" />
            Files
          </button>
          <button aria-current={view === "trash" ? "page" : undefined} onClick={() => setView("trash")}>
            <Icon name="trash" />
            Trash
          </button>
          {isAdmin && (
            <button aria-current={view === "accounts" ? "page" : undefined} onClick={() => setView("accounts")}>
              <Icon name="users" />
              Accounts
            </button>
          )}
        </nav>

        <div className="quota">
          <div
            className={"meter" + (pct >= 90 ? " full" : "")}
            role="progressbar"
            aria-label="Storage used"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(pct)}
          >
            <span style={{ width: `${pct}%` }} />
          </div>
          <p className="quota-text">
            {usage.used == null ? "Measuring storage…" : `${formatBytes(usage.used)} of ${formatBytes(usage.quota)} used`}
          </p>
        </div>

        <button className="btn signout" onClick={signOut}>
          <Icon name="signout" />
          Sign out
        </button>
      </aside>

      <main className="main">
        {view === "files" && <FilesView onUsage={setUsage} notify={notify} />}
        {view === "trash" && <TrashView notify={notify} />}
        {view === "accounts" && isAdmin && <AccountsView notify={notify} />}
      </main>

      {toast && (
        <div className="toast" role="status" aria-live="polite">
          {toast}
        </div>
      )}
    </div>
  );
}
