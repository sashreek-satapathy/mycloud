import { useEffect, useState } from "react";
import { api } from "../api.js";
import Crest from "../components/Crest.jsx";
import { useSpecular } from "../hooks.js";

export default function Login({ onSignedIn }) {
  const pane = useSpecular();
  const [accountId, setAccountId] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [server, setServer] = useState("checking");

  useEffect(() => {
    api
      .health()
      .then(() => setServer("up"))
      .catch(() => setServer("down"));
  }, []);

  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await api.login(accountId.trim(), password);
      onSignedIn(await api.me());
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <main className="login">
      <section ref={pane} className="glass login-pane" style={{ "--r": "32px" }}>
        <Crest size={64} />
        <h1>MyCloud</h1>
        <p className="tagline">Your files, kept at home.</p>
        <div className="rule" aria-hidden="true" />

        <form onSubmit={submit} className="form" noValidate>
          <div className="field">
            <label htmlFor="account">Account ID</label>
            <input
              id="account"
              className="input"
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
              autoComplete="username"
              autoCapitalize="characters"
              spellCheck={false}
              placeholder="USR-XXXXXXXX"
              required
            />
          </div>
          <div className="field">
            <label htmlFor="password">Password</label>
            <input
              id="password"
              className="input"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              required
            />
          </div>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <button className="btn primary wide" type="submit" disabled={busy || !accountId || !password}>
            {busy ? "Signing in…" : "Sign in"}
          </button>
        </form>
      </section>

      <p className={"server " + server} role="status">
        {server === "checking" && "Contacting server…"}
        {server === "up" && "Server is online"}
        {server === "down" && "Server is unreachable. Check that the containers are running."}
      </p>
    </main>
  );
}
