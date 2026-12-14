import { createContext, useContext, useEffect, useState } from "react";

const AuthContext = createContext({
  user: null,
  loading: true,
  error: "",
  login: async () => {},
  register: async () => {},
  resendVerification: async () => {},
  requestPasswordReset: async () => {},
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
  if (!response.ok) {
    const requestError = new Error(payload.error || "The request could not be completed.");
    requestError.code = payload.code;
    requestError.email = payload.email;
    requestError.status = response.status;
    throw requestError;
  }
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

  // Keep tabs in sync: signing in (e.g. after email verification) or out in one tab updates the others.
  useEffect(() => {
    function onStorage(event) {
      if (event.key !== accountTokenKey) return;
      if (!event.newValue) {
        setUser(null);
        return;
      }
      authRequest("/auth/session").then((session) => setUser(session.user)).catch(() => {});
    }
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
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

  // Registering does not sign the user in: they must verify their email first.
  // Resolves to { verificationRequired, verificationEmailSent, email }.
  async function register(details) {
    setError("");
    return authRequest("/auth/register", {
      method: "POST",
      body: JSON.stringify(details),
    });
  }

  function resendVerification(identifier, password) {
    return authRequest("/auth/resend-verification", {
      method: "POST",
      body: JSON.stringify({ identifier, password }),
    });
  }

  function requestPasswordReset(identifier) {
    return authRequest("/auth/forgot-password", {
      method: "POST",
      body: JSON.stringify({ identifier }),
    });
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
    <AuthContext.Provider value={{ user, loading, error, login, register, resendVerification, requestPasswordReset, signOut }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
