import { createContext, useContext, useEffect, useState } from "react";

const AuthContext = createContext({
  user: null,
  loading: true,
  error: "",
  login: async () => {},
  register: async () => {},
  signOut: async () => {},
});

const apiUrl = (import.meta.env.VITE_API_URL || "/api").replace(/\/$/, "");
const accountTokenKey = "refound-account-token";

export function localAuthorizationHeader() {
  const token = localStorage.getItem(accountTokenKey);
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function authRequest(path, options = {}) {
  const response = await fetch(`${apiUrl}${path}`, {
    ...options,
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...localAuthorizationHeader(),
      ...options.headers,
    },
  });
  if (response.status === 204) return null;

  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error("The server returned an unreadable response.");
  }
  if (!response.ok) throw new Error(payload.error || "The request could not be completed.");
  return payload;
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    const token = localStorage.getItem(accountTokenKey);
    if (!token) {
      setLoading(false);
      return;
    }

    authRequest("/auth/session")
      .then((session) => setUser(session.user))
      .catch((sessionError) => {
        localStorage.removeItem(accountTokenKey);
        setError(sessionError.message);
      })
      .finally(() => setLoading(false));
  }, []);

  async function establishSession(path, details) {
    setError("");
    const session = await authRequest(path, {
      method: "POST",
      body: JSON.stringify(details),
    });
    localStorage.setItem(accountTokenKey, session.token);
    setUser(session.user);
    return session.user;
  }

  function login(identifier, password) {
    return establishSession("/auth/login", { identifier, password });
  }

  function register(details) {
    return establishSession("/auth/register", details);
  }

  async function signOut() {
    const token = localStorage.getItem(accountTokenKey);
    localStorage.removeItem(accountTokenKey);
    setUser(null);
    setError("");
    if (!token) return;

    try {
      await authRequest("/auth/logout", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
    } catch (logoutError) {
      setError(logoutError.message);
      throw logoutError;
    }
  }

  return (
    <AuthContext.Provider value={{ user, loading, error, login, register, signOut }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
