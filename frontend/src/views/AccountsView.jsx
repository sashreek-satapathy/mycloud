import { useCallback, useEffect, useState } from "react";
import { api } from "../api.js";
import Icon from "../components/Icon.jsx";
import { copyText, formatBytes, randomPassword } from "../format.js";
import { useSpecular } from "../hooks.js";

const GIB = 1024 ** 3;

export default function AccountsView({ notify }) {
  const pane = useSpecular();
  const [users, setUsers] = useState(null);
  const [error, setError] = useState("");
  const [password, setPassword] = useState("");
  const [quotaGib, setQuotaGib] = useState(100);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState("");
  const [created, setCreated] = useState(null);

  const load = useCallback(async () => {
    try {
      setUsers(await api.users());
      setError("");
    } catch (e) {
      setError(e.message);
      setUsers([]);
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  async function create(e) {
    e.preventDefault();
    setFormError("");
    if (password.length < 12) return setFormError("Password must be at least 12 characters.");
    const gib = Number(quotaGib);
    if (!(gib >= 1 && gib <= 500)) return setFormError("Storage must be between 1 and 500 GB.");
    setBusy(true);
    try {
      const res = await api.createUser(password, Math.round(gib * GIB));
      setCreated(res.account_id);
      setPassword("");
      notify("Account created");
      load();
    } catch (err) {
      setFormError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section ref={pane} className="glass pane" style={{ "--r": "30px" }}>
      <header className="pane-head">
        <h2>Accounts</h2>
      </header>
      <div className="rule" aria-hidden="true" />

      <form className="form account-form" onSubmit={create} noValidate>
        <div className="field">
          <label htmlFor="new-pass">Password for the new account</label>
          <div className="input-row">
            <input
              id="new-pass"
              className="input"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="off"
              spellCheck={false}
            />
            <button
              type="button"
              className="btn quiet icon-btn"
              aria-label="Generate a strong password"
              title="Generate a strong password"
              onClick={() => setPassword(randomPassword())}
            >
              <Icon name="dice" />
            </button>
          </div>
        </div>
        <div className="field narrow">
          <label htmlFor="new-quota">Storage (GB)</label>
          <input
            id="new-quota"
            className="input"
            type="number"
            min="1"
            max="500"
            value={quotaGib}
            onChange={(e) => setQuotaGib(e.target.value)}
          />
        </div>
        <button className="btn primary" type="submit" disabled={busy}>
          {busy ? "Creating…" : "Create account"}
        </button>
        {formError && (
          <p className="error" role="alert">
            {formError}
          </p>
        )}
      </form>

      {created && (
        <div className="created" role="status">
          <p>
            Account created. Save this ID now; the member needs it to sign in.
          </p>
          <div className="input-row">
            <output className="input mono-out">{created}</output>
            <button
              type="button"
              className="btn"
              onClick={async () => notify((await copyText(created)) ? "Account ID copied" : "Select the ID and copy it manually")}
            >
              <Icon name="copy" />
              Copy ID
            </button>
          </div>
        </div>
      )}

      {error && (
        <p className="error pad" role="alert">
          {error}
        </p>
      )}

      <div className="table-wrap">
        <table className="files">
          <thead>
            <tr>
              <th scope="col">Account</th>
              <th scope="col">Role</th>
              <th scope="col" className="size">Storage</th>
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            {(users || []).map((u) => (
              <tr key={u.account_id}>
                <td className="mono">{u.account_id}</td>
                <td>{u.role === "admin" ? "Administrator" : "Member"}</td>
                <td className="size">{formatBytes(u.quota_bytes)}</td>
                <td>{u.disabled ? "Disabled" : "Active"}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {users === null && <p className="empty cursor">Reading accounts</p>}
      </div>
    </section>
  );
}
