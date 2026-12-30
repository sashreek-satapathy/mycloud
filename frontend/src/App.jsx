import { useEffect, useState } from "react";
import { api, setUnauthorizedHandler } from "./api.js";
import MatrixRain from "./components/MatrixRain.jsx";
import Login from "./views/Login.jsx";
import Shell from "./views/Shell.jsx";

export default function App() {
  // undefined = still checking the session, null = signed out
  const [user, setUser] = useState(undefined);

  useEffect(() => {
    setUnauthorizedHandler(() => setUser(null));
    api
      .me()
      .then(setUser)
      .catch(() => setUser(null));
  }, []);

  return (
    <>
      <MatrixRain dim={Boolean(user)} />
      <div className="app">
        {user === undefined ? null : user ? (
          <Shell user={user} onSignedOut={() => setUser(null)} />
        ) : (
          <Login onSignedIn={setUser} />
        )}
      </div>
    </>
  );
}
