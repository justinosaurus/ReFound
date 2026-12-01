import { createContext, useContext, useEffect, useState } from "react";
import { onAuthStateChanged } from "firebase/auth";
import { auth, firebaseConfigured } from "../firebase";

const AuthContext = createContext({ user: null, loading: true, configured: false, error: "" });

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(firebaseConfigured);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!auth) {
      setLoading(false);
      return undefined;
    }

    return onAuthStateChanged(
      auth,
      (nextUser) => {
        setUser(nextUser);
        setLoading(false);
        setError("");
      },
      (authError) => {
        setLoading(false);
        setError(authError.message || "Could not check your sign-in status.");
      },
    );
  }, []);

  return (
    <AuthContext.Provider value={{ user, loading, configured: firebaseConfigured, error }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
