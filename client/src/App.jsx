import { useEffect, useRef, useState } from "react";
import { createUserWithEmailAndPassword, isSignInWithEmailLink, reload, sendEmailVerification, sendPasswordResetEmail, sendSignInLinkToEmail, signInWithEmailAndPassword, signInWithEmailLink, signOut } from "firebase/auth";
import { Link, Navigate, NavLink, Route, Routes, useLocation, useNavigate, useSearchParams } from "react-router-dom";

import { useAuth } from "./auth/AuthContext.jsx";
import { auth, firebaseAuthorizationHeader } from "./firebase.js";
import "./features.css";

const apiUrl = (import.meta.env.VITE_API_URL || "/api").replace(/\/$/, "");
const managedItemsKey = "refound-managed-items";
const staffTokenKey = "refound-staff-token";
const emailLinkStorageKey = "refound-email-link";
const categories = ["Wallets", "Bags", "Clothing", "Electronics", "Keys", "ID & Cards", "Books & Stationery", "Personal Items", "Other"];
const maxPhotoSize = 5 * 1024 * 1024;
const photoTypes = ["image/jpeg", "image/png", "image/webp"];
const itemStatusLabels = {
  open: "Open",
  resolved: "Resolved",
  pending_review: "Pending review",
  rejected: "Rejected",
  hidden: "Hidden",
  removed: "Removed",
};

function todayDate() {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

async function apiRequest(path, options = {}) {
  const firebaseHeaders = await firebaseAuthorizationHeader();
  const response = await fetch(`${apiUrl}${path}`, {
    ...options,
    credentials: "include",
    headers: {
      ...(options.body && !(options.body instanceof FormData) ? { "Content-Type": "application/json" } : {}),
      ...firebaseHeaders,
      ...options.headers,
    },
  });
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error("The server returned an unreadable response.");
  }
  if (!response.ok) throw new Error(payload.error || "The request could not be completed.");
  return payload;
}

function subscribeToVisibleInterval(callback, intervalMs) {
  let active = true;
  let refreshing = false;
  async function refresh() {
    if (!active || refreshing || document.visibilityState !== "visible") return;
    refreshing = true;
    try {
      await callback();
    } finally {
      refreshing = false;
    }
  }
  const intervalId = window.setInterval(() => { refresh(); }, intervalMs);
  document.addEventListener("visibilitychange", refresh);
  return () => {
    active = false;
    window.clearInterval(intervalId);
    document.removeEventListener("visibilitychange", refresh);
  };
}

function itemPhotoUrl(photoUrl) {
  if (!photoUrl) return "";
  const apiRoot = apiUrl.replace(/\/api\/?$/, "") || window.location.origin;
  return new URL(photoUrl, apiRoot).href;
}

function ItemPhoto({ item }) {
  const [expanded, setExpanded] = useState(false);

  if (!item.photo_url) return null;
  const photoUrl = itemPhotoUrl(item.photo_url);

  return (
    <button
      className={`item-photo-button${expanded ? " expanded" : ""}`}
      type="button"
      onClick={() => setExpanded((isExpanded) => !isExpanded)}
      aria-label={`${expanded ? "Collapse" : "Expand"} photo of ${item.title}`}
      aria-expanded={expanded}
    >
      <img className="item-photo" src={photoUrl} alt={`Photo of ${item.title}`} loading="lazy" />
    </button>
  );
}

function ItemDetails({ item }) {
  return (
    <div className="item-meta">
      <span><b>Location</b>{item.location}</span>
      <span><b>Date</b>{new Date(item.event_date).toLocaleDateString()}</span>
    </div>
  );
}

function ChatThumbnail({ item, className }) {
  return item.photo_url
    ? <img className={`chat-thumbnail ${className}`} src={itemPhotoUrl(item.photo_url)} alt={`Report photo of ${item.title}`} />
    : <span className={`chat-thumbnail chat-thumbnail-empty ${className}`} aria-hidden="true">No photo</span>;
}

function PhotoIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="3" width="18" height="18" rx="3" />
      <circle cx="8.5" cy="8.5" r="1.5" />
      <path d="m21 15-5-5L5 21" />
    </svg>
  );
}

function CameraIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M14 4h-4L8 7H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2-3Z" />
      <circle cx="12" cy="13" r="3" />
    </svg>
  );
}

function ConversationOptionsIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <path d="M4 6h16M4 12h16M4 18h16" />
    </svg>
  );
}

function SendIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m22 2-7 20-4-9-9-4Z" />
      <path d="M22 2 11 13" />
    </svg>
  );
}

function ArrowIcon() {
  return <span aria-hidden="true" className="arrow">→</span>;
}

function HeaderSearch() {
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const onBrowse = location.pathname === "/browse";
  const urlQuery = onBrowse ? params.get("q") || "" : "";
  const [value, setValue] = useState(urlQuery);

  useEffect(() => { setValue(urlQuery); }, [urlQuery]);

  function submit(event) {
    event.preventDefault();
    const next = new URLSearchParams();
    if (value.trim()) next.set("q", value.trim());
    if (onBrowse) {
      ["type", "category"].forEach((key) => { if (params.get(key)) next.set(key, params.get(key)); });
    }
    const query = next.toString();
    navigate(`/browse${query ? `?${query}` : ""}`);
  }

  return (
    <form className="header-search" role="search" onSubmit={submit}>
      <label className="header-search-field">
        <span className="sr-only">Search lost and found items</span>
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
        <input type="search" value={value} onChange={(event) => setValue(event.target.value)} placeholder="Search by item, place or category" maxLength="100" />
      </label>
      <button className="button button-gold" type="submit">Search</button>
    </form>
  );
}

function Header() {
  const { user } = useAuth();
  const [authError, setAuthError] = useState("");
  const [accountOpen, setAccountOpen] = useState(false);

  useEffect(() => {
    if (!accountOpen) return undefined;
    function closeOnEscape(event) {
      if (event.key === "Escape") setAccountOpen(false);
    }
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [accountOpen]);

  async function handleSignOut() {
    setAuthError("");
    try {
      await signOut(auth);
      setAccountOpen(false);
    } catch (error) {
      setAuthError(error.message || "Could not sign out.");
    }
  }

  return (
    <header className={`site-header${accountOpen ? " account-open" : ""}`}>
      <div className="nav-wrap">
        <Link className="brand" to="/" aria-label="ReFound home">
          <img className="brand-logo" src="/zppsu-logo.png" alt="Zamboanga Peninsula Polytechnic State University" />
          <span className="brand-text"><span>ReFound</span><small>ZPPSU Lost &amp; Found</small></span>
        </Link>
        <HeaderSearch />
        <nav className="main-nav" aria-label="Main navigation">
          <NavLink to="/browse">Browse</NavLink>
          <NavLink to="/report">Report</NavLink>
          <NavLink to="/manage">My Reports</NavLink>
          <NavLink to="/chats">Chats</NavLink>
        </nav>
        <div className="header-auth">
          {user
            ? <button className="account-trigger" type="button" aria-label="Open account menu" aria-expanded={accountOpen} aria-controls="account-drawer" onClick={() => setAccountOpen(!accountOpen)}><AccountIcon /></button>
            : <Link className="header-auth-button" to="/sign-in">Sign in</Link>}
        </div>
        <Link className="nav-cta" to="/report?type=lost">Report an Item <ArrowIcon /></Link>
      </div>
      {user && accountOpen ? (
        <>
          <button className="account-backdrop" type="button" aria-label="Close account menu" onClick={() => setAccountOpen(false)} />
          <aside className="account-drawer" id="account-drawer" role="dialog" aria-modal="true" aria-label="Account menu">
            <div className="account-drawer-heading">
              <h2>Account</h2>
              <button className="account-close" type="button" aria-label="Close account menu" onClick={() => setAccountOpen(false)}>×</button>
            </div>
            <div className="account-summary">
              <AccountIcon />
              <div>
                <b>{user.email}</b>
                <span>{user.emailVerified ? "Email verified" : "Email not verified"}</span>
              </div>
            </div>
            <button className="button button-dark account-sign-out" type="button" onClick={handleSignOut}>Sign out</button>
          </aside>
        </>
      ) : null}
      {authError ? <p className="form-message error-message page-width" role="alert">{authError}</p> : null}
    </header>
  );
}

function AccountIcon() {
  return (
    <span className="account-icon" aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="8" r="3.5" />
        <path d="M5 20c.7-3.4 3.2-5.2 7-5.2s6.3 1.8 7 5.2" />
      </svg>
    </span>
  );
}

function ApiStatus() {
  const [status, setStatus] = useState("checking");
  useEffect(() => {
    let active = true;
    apiRequest("/health")
      .then(() => active && setStatus("online"))
      .catch(() => active && setStatus("offline"));
    return () => { active = false; };
  }, []);
  return <span className={`api-status ${status}`}><i /> API {status}</span>;
}

function HomePage() {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [tab, setTab] = useState("all");

  useEffect(() => {
    let active = true;
    async function loadItems() {
      try {
        const { items: recentItems } = await apiRequest("/items");
        if (active) setItems(recentItems.slice(0, 40));
      } catch (requestError) {
        if (active) setError(requestError.message);
      } finally {
        if (active) setLoading(false);
      }
    }
    loadItems();
    const stopRefreshing = subscribeToVisibleInterval(loadItems, 15000);
    return () => {
      active = false;
      stopRefreshing();
    };
  }, []);

  const counts = countByType(items);
  const shown = items.filter((item) => tab === "all" || item.type === tab).slice(0, 6);

  return (
    <main className="home-page page-width">
      <section className="campus-banner" aria-label="Campus lost and found">
        <span className="eyebrow">Zamboanga Peninsula Polytechnic State University</span>
        <h1>Lost Something on Campus?</h1>
        <p>Report a lost or found item, browse the community board, and connect privately with its owner.</p>
      </section>
      <section className="home-actions" aria-label="Get started">
        <Link className="home-report-button" to="/report?type=lost">
          <span className="home-report-icon" aria-hidden="true">−</span>
          <span>Report Lost Item</span>
        </Link>
        <Link className="home-report-button found" to="/report?type=found">
          <span className="home-report-icon" aria-hidden="true">＋</span>
          <span>Report Found Item</span>
        </Link>
      </section>

      <section className="home-feed" aria-labelledby="feed-title">
        <div className="feed-heading">
          <div>
            <span className="eyebrow">Community Board</span>
            <h2 id="feed-title">Recent Reports</h2>
          </div>
          <Link className="feed-view-all" to="/browse">View all <ArrowIcon /></Link>
        </div>
        <ItemTabs value={tab} onChange={setTab} counts={counts} panelId="home-panel" />
        {loading ? <p className="feed-state">Loading recent reports…</p> : null}
        <ErrorMessage>{error}</ErrorMessage>
        {!loading && !error && !shown.length ? (
          <div className="feed-empty">
            <span className="feed-empty-icon" aria-hidden="true">⌕</span>
            <b>No {tab === "all" ? "" : `${tab} `}reports yet</b>
            <span>New Lost and Found reports will appear here.</span>
            <ApiStatus />
          </div>
        ) : null}
        <div className="home-feed-list item-grid" role="tabpanel" id="home-panel" aria-labelledby={`tab-${tab}`}>
          {shown.map((item) => <ItemCard key={item.id} item={item} />)}
        </div>
      </section>
    </main>
  );
}

function PageIntro({ label, description, children }) {
  return (
    <div className="feature-intro">
      <span className="eyebrow">{label}</span>
      <h1>{children}</h1>
      <p>{description}</p>
    </div>
  );
}

function ErrorMessage({ children, className = "", id }) {
  return children ? <p id={id} className={`form-message error-message ${className}`} role="alert">{children}</p> : null;
}

function SuccessMessage({ children, className = "" }) {
  return children ? <p className={`form-message success-message ${className}`} role="status">{children}</p> : null;
}

function authErrorMessage(error) {
  const messages = {
    "auth/email-already-in-use": "An account already uses this email. Sign in instead.",
    "auth/invalid-credential": "The email or password is incorrect.",
    "auth/invalid-email": "Enter a valid email address.",
    "auth/operation-not-allowed": "This sign-in method is not enabled in Firebase Authentication.",
    "auth/too-many-requests": "Too many attempts. Please wait a moment and try again.",
    "auth/weak-password": "Choose a stronger password.",
    "auth/unauthorized-domain": "This website domain is not authorized in Firebase Authentication.",
  };
  return messages[error.code] || error.message || "Authentication failed. Please try again.";
}

function SignInPage() {
  const { user, configured, loading, error: stateError } = useAuth();
  const navigate = useNavigate();
  const [method, setMethod] = useState("password");
  const [creatingAccount, setCreatingAccount] = useState(false);
  const [resettingPassword, setResettingPassword] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const destination = "/browse";

  useEffect(() => {
    if (!loading && user?.emailVerified) navigate(destination, { replace: true });
  }, [destination, loading, navigate, user]);

  async function submitPassword(event) {
    event.preventDefault();
    setError("");
    setMessage("");
    try {
      if (resettingPassword) {
        await sendPasswordResetEmail(auth, email.trim());
        setMessage("If an account exists for that email, a password reset link has been sent.");
        return;
      }
      if (creatingAccount) {
        if (password !== confirmPassword) {
          setError("Passwords do not match.");
          return;
        }
        const credential = await createUserWithEmailAndPassword(auth, email.trim(), password);
        await sendEmailVerification(credential.user);
        await signOut(auth);
        setCreatingAccount(false);
        setConfirmPassword("");
        setMessage(`Verification email sent to ${credential.user.email}. Check your inbox and spam/junk folder, then open the link to verify your account.`);
        return;
      }
      const credential = await signInWithEmailAndPassword(auth, email.trim(), password);
      if (!credential.user.emailVerified) {
        setError("Verify your email address before using your account. You can resend the verification email below.");
        return;
      }
      navigate(destination, { replace: true });
    } catch (authError) {
      if (resettingPassword && authError.code === "auth/user-not-found") {
        setMessage("If an account exists for that email, a password reset link has been sent.");
        return;
      }
      setError(authErrorMessage(authError));
    }
  }

  async function resendVerificationEmail() {
    setError("");
    setMessage("");
    try {
      if (!auth.currentUser) throw new Error("Sign in to the account that needs verification first.");
      await sendEmailVerification(auth.currentUser);
      setMessage(`Verification email sent to ${auth.currentUser.email}. Check your inbox and spam/junk folder, then open the link to verify your account.`);
    } catch (authError) {
      setError(authErrorMessage(authError));
    }
  }

  async function checkEmailVerification() {
    setError("");
    setMessage("");
    try {
      if (!auth.currentUser) throw new Error("Sign in to the account that needs verification first.");
      await reload(auth.currentUser);
      if (!auth.currentUser.emailVerified) {
        setError("Your email is not verified yet. Open the link in your inbox, then try again.");
        return;
      }
      await auth.currentUser.getIdToken(true);
      navigate(destination, { replace: true });
    } catch (authError) {
      setError(authErrorMessage(authError));
    }
  }

  async function sendEmailLink(event) {
    event.preventDefault();
    setError("");
    setMessage("");
    try {
      const callbackUrl = new URL("/auth/complete", window.location.origin);
      callbackUrl.searchParams.set("next", destination);
      await sendSignInLinkToEmail(auth, email.trim(), {
        url: callbackUrl.href,
        handleCodeInApp: true,
      });
      try {
        window.sessionStorage.setItem(emailLinkStorageKey, email.trim());
      } catch {
        // The user can enter their email on the completion page if storage is unavailable.
      }
      setMessage("Sign-in link sent. Open it on this device to finish signing in.");
    } catch (authError) {
      setError(authErrorMessage(authError));
    }
  }

  return (
    <main className="feature-page page-width">
      <PageIntro label="Account" description="Sign in to post reports and manage your listings. Browsing and guest chat remain available without an account.">
        Sign in to ReFound
      </PageIntro>
      {!loading && !user ? (
        <section className="guest-access-panel" aria-labelledby="guest-access-title">
          <div>
            <h2 id="guest-access-title">Just browsing?</h2>
            <p>As a guest, you can browse listings and use guest chat, but you can’t post reports or manage your reports. Guest chats may be lost if you clear browser data or switch devices.</p>
          </div>
          <button className="button button-light" type="button" onClick={() => navigate("/browse")}>Continue as a guest</button>
        </section>
      ) : null}
      <section className="feature-form auth-form">
        {!configured ? <ErrorMessage>Firebase web app configuration is missing. Add the VITE_FIREBASE values to client/.env.local.</ErrorMessage> : null}
        <ErrorMessage>{stateError || error}</ErrorMessage>
        <SuccessMessage className={message.startsWith("Verification email sent") ? "email-sent-message" : ""}>{message}</SuccessMessage>
        {user && !user.emailVerified ? (
          <section className="verification-panel" aria-labelledby="verification-title">
            <h2 id="verification-title">Verify your email</h2>
            <p>Send a verification link to <b>{user.email}</b>, then open it from your inbox before posting or managing reports. Check your spam/junk folder if it doesn’t arrive.</p>
            <div className="verification-actions">
              <button className="button button-dark" type="button" onClick={checkEmailVerification}>I’ve verified my email</button>
              <button className="button button-light" type="button" onClick={resendVerificationEmail}>Resend verification email</button>
              <button className="text-button" type="button" onClick={() => signOut(auth).catch((authError) => setError(authErrorMessage(authError)))}>Sign out</button>
            </div>
          </section>
        ) : (
          <>
            <div className="auth-method-actions">
              <button className={`button ${method === "password" ? "button-dark" : "button-light"}`} type="button" onClick={() => { setMethod("password"); setResettingPassword(false); setError(""); setMessage(""); }}>
                Email and password
              </button>
              <button className={`button ${method === "email-link" ? "button-dark" : "button-light"}`} type="button" onClick={() => { setMethod("email-link"); setResettingPassword(false); setError(""); setMessage(""); }}>
                Passwordless email link
              </button>
            </div>
            <form onSubmit={method === "password" ? submitPassword : sendEmailLink}>
              <label>Email address
                <input type="email" autoComplete="email" placeholder="example@email.com" required maxLength="254" value={email} onChange={(event) => setEmail(event.target.value)} />
              </label>
              {method === "password" ? (
                resettingPassword ? (
                  <>
                    <p className="privacy-note">If there’s an account for this email, Firebase will send a password reset link.</p>
                    <button className="button button-dark" type="submit" disabled={!configured || loading}>Send reset link</button>
                    <button className="text-button" type="button" onClick={() => { setResettingPassword(false); setError(""); setMessage(""); }}>Back to sign in</button>
                  </>
                ) : (
                  <>
                    <label>Password
                      <span className="password-field">
                        <input type={showPassword ? "text" : "password"} autoComplete={creatingAccount ? "new-password" : "current-password"} placeholder="Password" required minLength="6" maxLength="128" value={password} onChange={(event) => setPassword(event.target.value)} />
                        <button className="password-toggle" type="button" onClick={() => setShowPassword((visible) => !visible)} aria-label={showPassword ? "Hide password" : "Show password"} aria-pressed={showPassword} title={showPassword ? "Hide password" : "Show password"}>
                          <EyeIcon off={showPassword} />
                        </button>
                      </span>
                    </label>
                    {creatingAccount ? (
                      <label>Confirm password
                        <span className="password-field">
                          <input type={showConfirmPassword ? "text" : "password"} autoComplete="new-password" placeholder="Confirm password" required minLength="6" maxLength="128" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} />
                          <button className="password-toggle" type="button" onClick={() => setShowConfirmPassword((visible) => !visible)} aria-label={showConfirmPassword ? "Hide password" : "Show password"} aria-pressed={showConfirmPassword} title={showConfirmPassword ? "Hide password" : "Show password"}>
                            <EyeIcon off={showConfirmPassword} />
                          </button>
                        </span>
                      </label>
                    ) : null}
                    <button className="button button-dark" type="submit" disabled={!configured || loading}>
                      {creatingAccount ? "Create account" : "Sign in"}
                    </button>
                    {!creatingAccount ? <button className="text-button" type="button" onClick={() => { setResettingPassword(true); setError(""); setMessage(""); }}>Forgot password?</button> : null}
                    <button className="text-button" type="button" onClick={() => { setCreatingAccount(!creatingAccount); setConfirmPassword(""); setError(""); setMessage(""); }}>
                      {creatingAccount ? "Already have an account? Sign in" : "New to ReFound? Create an account"}
                    </button>
                  </>
                )
              ) : (
                <>
                  <p className="privacy-note">We’ll email you a secure sign-in link. Open it on this device; if asked, enter the same email address.</p>
                  <button className="button button-dark" type="submit" disabled={!configured || loading}>Send sign-in link</button>
                </>
              )}
            </form>
          </>
        )}
      </section>
    </main>
  );
}

function EmailLinkCompletePage() {
  const { configured } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState(() => {
    try {
      return window.sessionStorage.getItem(emailLinkStorageKey) || "";
    } catch {
      return "";
    }
  });
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const validLink = configured && isSignInWithEmailLink(auth, window.location.href);
  const destination = "/browse";

  async function completeSignIn(event) {
    event.preventDefault();
    setError("");
    setSaving(true);
    try {
      await signInWithEmailLink(auth, email.trim(), window.location.href);
      try {
        window.sessionStorage.removeItem(emailLinkStorageKey);
      } catch {
        // Sign-in is complete even if local storage cleanup is unavailable.
      }
      navigate(destination, { replace: true });
    } catch (authError) {
      setError(authErrorMessage(authError));
    } finally {
      setSaving(false);
    }
  }

  return (
    <main className="feature-page page-width">
      <PageIntro label="Passwordless sign-in" description="Finish signing in with the link sent to your email.">
        Complete sign-in
      </PageIntro>
      <form className="feature-form auth-form" onSubmit={completeSignIn}>
        {!validLink ? <ErrorMessage>This sign-in link is invalid or expired. Request a new one.</ErrorMessage> : null}
        <label>Email address
          <input type="email" autoComplete="email" placeholder="example@email.com" required maxLength="254" value={email} onChange={(event) => setEmail(event.target.value)} />
        </label>
        <ErrorMessage>{error}</ErrorMessage>
        <button className="button button-dark" type="submit" disabled={!validLink || saving}>
          {saving ? "Signing in…" : "Complete sign-in"}
        </button>
      </form>
    </main>
  );
}

function RequireFirebaseSignIn({ children }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <main className="feature-page page-width"><p>Checking sign-in…</p></main>;
  if (!user || !user.emailVerified) return <Navigate to="/sign-in" replace state={{ from: location }} />;
  return children;
}

function SuccessToast({ message, onClose }) {
  useEffect(() => {
    if (!message) return undefined;
    const timeout = window.setTimeout(() => onClose(""), 6000);
    return () => window.clearTimeout(timeout);
  }, [message, onClose]);

  if (!message) return null;
  return (
    <div className="success-toast" role="status" aria-live="polite">
      <span className="success-toast-icon" aria-hidden="true">✓</span>
      <span>{message}</span>
      <button className="success-toast-close" type="button" onClick={() => onClose("")} aria-label="Dismiss notification">×</button>
    </div>
  );
}

const tabDefs = [["all", "All Items"], ["lost", "Lost Items"], ["found", "Found Items"]];

function countByType(list) {
  return {
    all: list.length,
    lost: list.filter((item) => item.type === "lost").length,
    found: list.filter((item) => item.type === "found").length,
  };
}

function ItemTabs({ value, onChange, counts, panelId }) {
  return (
    <div className="tab-bar" role="tablist" aria-label="Report type">
      {tabDefs.map(([key, label]) => (
        <button
          key={key}
          type="button"
          role="tab"
          id={`tab-${key}`}
          aria-selected={value === key}
          aria-controls={panelId}
          className={`tab tab-${key}${value === key ? " active" : ""}`}
          onClick={() => onChange(key)}
        >
          <span>{label}</span>
          {counts ? <span className="tab-count">{counts[key]}</span> : null}
        </button>
      ))}
    </div>
  );
}

function ItemCard({ item }) {
  const [chatError, setChatError] = useState("");
  const navigate = useNavigate();
  const [listingReportReason, setListingReportReason] = useState("");
  const [listingReportError, setListingReportError] = useState("");
  const [listingReportMessage, setListingReportMessage] = useState("");
  const [reportListingOpen, setReportListingOpen] = useState(false);

  async function startChat() {
    setChatError("");
    try {
      const result = await apiRequest("/chat/conversations", {
        method: "POST",
        body: JSON.stringify({ itemId: item.id }),
      });
      navigate(`/chats?conversation=${encodeURIComponent(result.conversationId)}`);
    } catch (requestError) {
      setChatError(requestError.message);
    }
  }

  async function reportListing(event) {
    event.preventDefault();
    setListingReportError("");
    setListingReportMessage("");
    try {
      await apiRequest(`/items/${item.id}/report`, {
        method: "POST",
        body: JSON.stringify({ reason: listingReportReason }),
      });
      setListingReportReason("");
      setReportListingOpen(false);
      setListingReportMessage("Listing reported for moderator review.");
    } catch (requestError) {
      setListingReportError(requestError.message);
    }
  }


  return (
    <article className="item-card">
      <div className="item-card-top">
        <div className="item-card-tags">
          <span className={`item-type ${item.type}`}>{item.type}</span>
          <span className={`status-badge ${item.status}`}>{itemStatusLabels[item.status] || item.status}</span>
        </div>
        <span className="item-category">{item.category}</span>
      </div>
      <ItemPhoto item={item} />
      <h2>{item.title}</h2>
      <p className="item-description">{item.description}</p>
      <ItemDetails item={item} />
      {item.public_name || item.public_contact ? (
        <p className="public-contact-note">
          <b>Public contact:</b> {item.public_name ? `${item.public_name} · ` : ""}{item.public_contact || "Nickname only"}
        </p>
      ) : null}
      {item.public_name || item.public_contact ? <small>Visible to anyone who can view this listing.</small> : null}
      <div className="item-footer">
        <div className="item-actions">
          <button className="button button-light" type="button" onClick={startChat}>Chat privately</button>
        </div>
        <p className="chat-note">Guest chat access may be lost if browser data is cleared or you change devices. Do not share sensitive personal details.</p>
        <ErrorMessage>{chatError}</ErrorMessage>
        <button className="text-button" type="button" onClick={() => setReportListingOpen((open) => !open)}>
          {reportListingOpen ? "Cancel listing report" : "Report listing"}
        </button>
        {reportListingOpen ? (
          <form className="listing-report-form" onSubmit={reportListing}>
            <label>Reason for report<textarea value={listingReportReason} onChange={(event) => setListingReportReason(event.target.value)} maxLength="1000" rows="2" required placeholder="Tell moderators what needs review" /></label>
            <button className="button button-light" type="submit">Send report</button>
            <ErrorMessage>{listingReportError}</ErrorMessage>
          </form>
        ) : null}
        <SuccessMessage>{listingReportMessage}</SuccessMessage>
      </div>
    </article>
  );
}

function BrowsePage() {
  const [params, setParams] = useSearchParams();
  const type = ["lost", "found"].includes(params.get("type")) ? params.get("type") : "all";
  const query = (params.get("q") || "").trim();
  const category = categories.includes(params.get("category")) ? params.get("category") : "all";
  const [sort, setSort] = useState("newest");
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    const search = new URLSearchParams();
    if (query) search.set("q", query);
    setLoading(true);
    setError("");
    async function loadItems() {
      try {
        const { items: results } = await apiRequest(`/items?${search}`);
        if (active) setItems(results);
      } catch (requestError) {
        if (active) setError(requestError.message);
      } finally {
        if (active) setLoading(false);
      }
    }
    loadItems();
    const stopRefreshing = subscribeToVisibleInterval(loadItems, 15000);
    return () => {
      active = false;
      stopRefreshing();
    };
  }, [query]);

  function setParam(key, value) {
    const next = new URLSearchParams(params);
    if (!value || value === "all") next.delete(key);
    else next.set(key, value);
    setParams(next, { replace: true });
  }

  const counts = countByType(items);
  const visible = items
    .filter((item) => (type === "all" || item.type === type) && (category === "all" || item.category === category))
    .sort((first, second) => {
      const diff = new Date(second.event_date) - new Date(first.event_date);
      return sort === "newest" ? diff : -diff;
    });
  const filtered = Boolean(query) || category !== "all";
  const typeLabel = type === "all" ? "" : `${type} `;

  return (
    <main className="feature-page page-width">
      <PageIntro label="Browse reports" description="Use the search bar at the top, then switch tabs to see lost or found items. Start a private chat to contact the listing owner.">
        Browse lost<br />and found items
      </PageIntro>

      <ItemTabs value={type} onChange={(next) => setParam("type", next)} counts={counts} panelId="items-panel" />

      <div className="filter-row">
        <div className="filter-controls">
          <label className="filter-field">
            <span>Filter</span>
            <select aria-label="Filter by category" value={category} onChange={(event) => setParam("category", event.target.value)}>
              <option value="all">All categories</option>
              {categories.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
          </label>
          <label className="sort-field">
            <span>Sort</span>
            <select value={sort} onChange={(event) => setSort(event.target.value)}>
            <option value="newest">Newest first</option>
            <option value="oldest">Oldest first</option>
            </select>
          </label>
        </div>
      </div>

      <div className="results-bar" aria-live="polite">
        <span>
          {loading ? "Loading reports…" : `${visible.length} ${typeLabel}${visible.length === 1 ? "report" : "reports"}`}
          {query ? <> for “<b>{query}</b>”</> : null}
          {category !== "all" ? <> in <b>{category}</b></> : null}
        </span>
        {filtered ? (
          <button className="text-button" type="button" onClick={() => setParams(type === "all" ? {} : { type }, { replace: true })}>Clear search &amp; filters</button>
        ) : null}
      </div>

      <ErrorMessage>{error}</ErrorMessage>
      <div role="tabpanel" id="items-panel" aria-labelledby={`tab-${type}`}>
        {!loading && !error && !visible.length ? (
          <div className="empty-state">
            <b>No {typeLabel}reports found.</b>
            <span>{filtered ? "Try a different search or clear the filters." : "Nothing has been posted here yet."}</span>
            <Link className="text-link" to={type === "found" ? "/report?type=found" : "/report?type=lost"}>Report an Item <ArrowIcon /></Link>
          </div>
        ) : null}
        <div className="item-grid">
          {visible.map((item) => <ItemCard key={item.id} item={item} />)}
        </div>
      </div>
    </main>
  );
}

function ReportPage() {
  const [searchParams] = useSearchParams();
  const [type, setType] = useState(() => searchParams.get("type") === "found" ? "found" : "lost");
  const [step, setStep] = useState(0);
  const [photo, setPhoto] = useState(null);
  const [photoPreview, setPhotoPreview] = useState("");
  const [photoError, setPhotoError] = useState("");
  const [error, setError] = useState("");
  const [created, setCreated] = useState(null);
  const [toastMessage, setToastMessage] = useState("");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  const cameraRequest = useRef(0);
  const formElement = useRef(null);
  const photoInput = useRef(null);
  const videoElement = useRef(null);
  const cameraStream = useRef(null);

  useEffect(() => {
    if (!confirmOpen) return undefined;
    function closeOnEscape(event) {
      if (event.key === "Escape") setConfirmOpen(false);
    }
    window.addEventListener("keydown", closeOnEscape);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", closeOnEscape);
      document.body.style.overflow = previousOverflow;
    };
  }, [confirmOpen]);

  useEffect(() => {
    if (!photo) {
      setPhotoPreview("");
      return undefined;
    }
    const previewUrl = URL.createObjectURL(photo);
    setPhotoPreview(previewUrl);
    return () => URL.revokeObjectURL(previewUrl);
  }, [photo]);

  useEffect(() => {
    if (cameraOpen && videoElement.current && cameraStream.current) {
      videoElement.current.srcObject = cameraStream.current;
    }
  }, [cameraOpen]);

  useEffect(() => {
    if (!cameraOpen) return undefined;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    function closeOnEscape(event) {
      if (event.key === "Escape") closeCamera();
    }
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      window.removeEventListener("keydown", closeOnEscape);
      document.body.style.overflow = previousOverflow;
    };
  }, [cameraOpen]);

  useEffect(() => () => {
    cameraStream.current?.getTracks().forEach((track) => track.stop());
  }, []);

  function closeCamera() {
    cameraRequest.current += 1;
    cameraStream.current?.getTracks().forEach((track) => track.stop());
    cameraStream.current = null;
    setCameraOpen(false);
    setCameraReady(false);
  }

  function handlePhotoSelection(selected) {
    setPhotoError("");
    if (!photoTypes.includes(selected.type)) {
      setPhotoError("Choose a JPG, PNG, or WebP image.");
      setPhoto(null);
      return false;
    }
    if (selected.size > maxPhotoSize) {
      setPhotoError("This photo is larger than 5 MB. Choose a smaller image.");
      setPhoto(null);
      return false;
    }
    setPhoto(selected);
    return true;
  }

  function choosePhoto(event) {
    const selected = event.target.files?.[0];
    if (!selected) {
      setPhoto(null);
      return;
    }
    if (!handlePhotoSelection(selected)) event.target.value = "";
    closeCamera();
  }

  async function openCamera() {
    setPhotoError("");
    if (!navigator.mediaDevices?.getUserMedia) {
      setPhotoError("Camera capture is not available in this browser. Choose a photo instead.");
      return;
    }
    const requestId = ++cameraRequest.current;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } },
        audio: false,
      });
      if (requestId !== cameraRequest.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      cameraStream.current = stream;
      setCameraOpen(true);
      setCameraReady(false);
    } catch (cameraError) {
      if (requestId !== cameraRequest.current) return;
      const message = cameraError.name === "NotAllowedError"
        ? "Camera access was denied. Allow camera access in your browser settings or choose a photo instead."
        : cameraError.name === "NotFoundError"
          ? "No camera was found on this device. Choose a photo instead."
          : `Could not open the camera: ${cameraError.message || "Check camera permissions and try again."}`;
      setPhotoError(message);
    }
  }

  function capturePhoto() {
    const video = videoElement.current;
    if (!video?.videoWidth || !video.videoHeight) {
      setPhotoError("The camera is not ready yet. Wait a moment and try again.");
      return;
    }
    const maxDimension = 1600;
    const scale = Math.min(1, maxDimension / Math.max(video.videoWidth, video.videoHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    const context = canvas.getContext("2d");
    if (!context) {
      setPhotoError("Could not capture the photo. Please try again.");
      return;
    }
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    canvas.toBlob((blob) => {
      if (!blob) {
        setPhotoError("Could not capture the photo. Please try again.");
        return;
      }
      const capturedPhoto = new File([blob], "item-photo.jpg", { type: "image/jpeg" });
      if (handlePhotoSelection(capturedPhoto)) {
        if (photoInput.current) photoInput.current.value = "";
        closeCamera();
      }
    }, "image/jpeg", 0.9);
  }

  function removePhoto() {
    setPhoto(null);
    setPhotoError("");
    if (photoInput.current) photoInput.current.value = "";
  }

  function isCurrentStepValid(formElement) {
    const activeStep = formElement.querySelector(`[data-report-step="${step}"]`);
    if (!activeStep) return false;
    const invalidField = [...activeStep.querySelectorAll("input, select, textarea")].find((field) => !field.checkValidity());
    if (invalidField) {
      invalidField.reportValidity();
      return false;
    }
    return true;
  }

  function advanceReport(formElement) {
    if (isCurrentStepValid(formElement)) {
      setStep((currentStep) => Math.min(currentStep + 1, 2));
    }
  }

  function continueReport(event) {
    event.preventDefault();
    advanceReport(event.currentTarget.form);
  }

  function submitReport(event) {
    event.preventDefault();
    if (!isCurrentStepValid(event.currentTarget)) return;
    if (step < 2) {
      advanceReport(event.currentTarget);
      return;
    }
    closeCamera();
    setError("");
    setConfirmOpen(true);
  }

  async function publishReport() {
    const currentForm = formElement.current;
    if (!currentForm) return;
    const form = new FormData(currentForm);
    if (photo) form.set("photo", photo);
    else form.delete("photo");
    form.set("type", type);
    setConfirmOpen(false);
    setError("");
    setCreated(null);
    setSaving(true);
    try {
      const { item } = await apiRequest("/items", {
        method: "POST",
        body: form,
      });
      setCreated(item);
      setToastMessage("Your report was submitted for moderator approval.");
      currentForm.reset();
      setPhoto(null);
      setPhotoError("");
      setStep(0);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <main className="feature-page page-width">
      <PageIntro label="Create a report" description="A few quick steps help us make a clear, useful listing.">
        Report a Lost<br />or Found Item
      </PageIntro>
      <form ref={formElement} className="feature-form report-form" noValidate onSubmit={submitReport}>
        <div className="report-progress" aria-live="polite">
          <div><span>Step {step + 1} of 3</span><b>{["Report type", "Item details", "Public contact"][step]}</b></div>
          <div className="report-progress-track" role="progressbar" aria-label="Report form progress" aria-valuemin="1" aria-valuemax="3" aria-valuenow={step + 1}>
            <span style={{ width: `${((step + 1) / 3) * 100}%` }} />
          </div>
        </div>
        <section className="report-step form-grid" data-report-step="0" hidden={step !== 0} aria-labelledby="report-step-type">
          <h2 className="form-wide report-step-title" id="report-step-type">What would you like to report?</h2>
          <fieldset className="form-wide report-type-picker">
            <legend>Choose one</legend>
            <div className="report-type-buttons">
              <button
                className={`report-type-button${type === "lost" ? " selected" : ""}`}
                type="button"
                aria-pressed={type === "lost"}
                onClick={() => setType("lost")}
              >
                <span aria-hidden="true">−</span>
                Lost an Item
              </button>
              <button
                className={`report-type-button${type === "found" ? " selected" : ""}`}
                type="button"
                aria-pressed={type === "found"}
                onClick={() => setType("found")}
              >
                <span aria-hidden="true">＋</span>
                Found an Item
              </button>
            </div>
          </fieldset>
        </section>
        <section className="report-step form-grid" data-report-step="1" hidden={step !== 1} aria-labelledby="report-step-details">
          <h2 className="form-wide report-step-title" id="report-step-details">Tell us about the item</h2>
          <label>Category
            <select name="category" required defaultValue="">
              <option value="" disabled>Choose a category</option>
              {categories.map((category) => <option key={category}>{category}</option>)}
            </select>
          </label>
          <label className="form-wide">Item name<input name="title" required maxLength="120" placeholder="e.g. Blue water bottle" /></label>
          <label className="form-wide">Description<textarea name="description" rows="4" required maxLength="2000" placeholder="Details that could identify the item" /></label>
          <div className="form-wide photo-upload">
            <span id="photo-upload-label">Add a photo <span className="optional-label">(optional)</span></span>
            <span className="photo-upload-help" id="photo-upload-help">A clear photo helps others recognize the item. JPG, PNG, or WebP · up to 5 MB.</span>
            <label className="photo-file-choice">
              Choose a photo
              <input ref={photoInput} name="photo" type="file" accept="image/jpeg,image/png,image/webp" capture="environment" aria-labelledby="photo-upload-label" aria-describedby={`photo-upload-help${photoError ? " photo-error" : ""}`} aria-invalid={Boolean(photoError)} onChange={choosePhoto} />
            </label>
            <button className="button button-light photo-camera-button" type="button" onClick={openCamera}>Take a photo with camera</button>
            {cameraOpen ? (
              <div className="camera-panel" role="dialog" aria-modal="true" aria-label="Camera">
                <video ref={videoElement} autoPlay playsInline muted aria-label="Live camera preview" onLoadedMetadata={() => setCameraReady(true)} />
                <div className="camera-actions">
                  <button className="button button-dark" type="button" onClick={capturePhoto} disabled={!cameraReady}>Capture photo</button>
                  <button className="button button-light" type="button" onClick={closeCamera}>Close camera</button>
                </div>
              </div>
            ) : null}
          </div>
          {photo ? (
            <div className="form-wide photo-preview">
              <img src={photoPreview} alt={`Preview of ${photo.name}`} />
              <div><b>{photo.name}</b><span>{(photo.size / 1024 / 1024).toFixed(1)} MB</span></div>
              <button className="button button-light" type="button" onClick={removePhoto}>Remove photo</button>
            </div>
          ) : null}
          <ErrorMessage id="photo-error" className="form-wide">{photoError}</ErrorMessage>
          <label>Location<input name="location" required maxLength="160" placeholder="Place or nearby landmark" /></label>
          <label>Date<input name="eventDate" type="date" required max={todayDate()} defaultValue={todayDate()} /></label>
        </section>
        <section className="report-step form-grid" data-report-step="2" hidden={step !== 2} aria-labelledby="report-step-public">
          <h2 className="form-wide report-step-title" id="report-step-public">Choose what others can see</h2>
          <p className="form-wide report-step-description">These are optional. If left blank, visitors can use private item chat instead.</p>
          <label className="form-wide">Public display name <span className="optional-label">(optional)</span><input name="publicName" maxLength="100" placeholder="A nickname; do not use sensitive details" /></label>
          <label className="form-wide">Public contact method <span className="optional-label">(optional)</span><input name="publicContact" maxLength="254" placeholder="For example, a public username or campus contact" /></label>
          <p className="privacy-note form-wide">Your public display name and contact method will be visible to anyone who can view this listing.</p>
        </section>
        <div className="report-step-actions">
          {step > 0 ? <button className="button button-light" type="button" onClick={() => setStep((currentStep) => currentStep - 1)}>Back</button> : <span />}
          {step < 2
            ? <button className="button button-dark" type="button" onClick={continueReport}>Continue <ArrowIcon /></button>
            : <button className="button button-dark" type="submit" disabled={saving}>{saving ? "Publishing…" : "Publish Report"} <ArrowIcon /></button>}
        </div>
        <ErrorMessage>{error}</ErrorMessage>
      </form>
      {confirmOpen ? (
        <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setConfirmOpen(false); }}>
          <section className="feature-form confirmation-dialog modal-panel" role="dialog" aria-modal="true" aria-labelledby="report-confirm-title" aria-describedby="report-confirm-description">
            <h2 id="report-confirm-title">Publish this report?</h2>
            <p id="report-confirm-description">Your {type} item report will be submitted for moderator approval. Continue?</p>
            <div className="confirmation-actions">
              <button className="button button-light" type="button" autoFocus onClick={() => setConfirmOpen(false)}>Go back</button>
              <button className="button button-dark" type="button" onClick={publishReport} disabled={saving}>Publish report</button>
            </div>
          </section>
        </div>
      ) : null}
      {created ? (
        <section className="result-panel" aria-live="polite">
          <SuccessMessage>Your report is pending moderator approval. You can manage it from My Reports while signed in.</SuccessMessage>
          <p className="privacy-note">Match suggestions will be available after moderator approval.</p>
          <Link className="text-link" to="/manage">Manage your reports <ArrowIcon /></Link>
        </section>
      ) : null}
      <SuccessToast message={toastMessage} onClose={setToastMessage} />
    </main>
  );
}

function ManagedReport({ report }) {
  const [item, setItem] = useState(report.item);
  const [latestRevision, setLatestRevision] = useState(report.item.latest_revision);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  async function submitEdit(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setError("");
    setMessage("");
    setSaving(true);
    try {
      await apiRequest(`/manage/${item.id}/edit`, {
        method: "PATCH",
        body: JSON.stringify({
          title: form.get("title"),
          description: form.get("description"),
          category: form.get("category"),
          location: form.get("location"),
          eventDate: form.get("eventDate"),
          publicName: form.get("publicName"),
          publicContact: form.get("publicContact"),
        }),
        headers: report.managementToken ? { "X-Management-Token": report.managementToken } : {},
      });
      setEditing(false);
      setLatestRevision({ status: "pending_review", moderation_reason: null });
      setMessage("Your changes were submitted for moderator approval. The current listing remains unchanged until they are reviewed.");
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setSaving(false);
    }
  }

  async function changeOwnerStatus(action) {
    if (action === "remove" && !window.confirm("Remove this listing? It will no longer be publicly visible.")) return;
    setError("");
    setMessage("");
    setSaving(true);
    try {
      const { item: updated } = await apiRequest(`/manage/${item.id}/${action}`, {
        method: "PATCH",
        headers: report.managementToken ? { "X-Management-Token": report.managementToken } : {},
      });
      setItem((current) => ({ ...current, ...updated }));
      setMessage(action === "resolve" ? "Your listing is marked resolved." : "Your listing has been removed.");
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <article className="managed-card">
      <div className="managed-heading">
        <div>
          <span className={`item-type ${item.type}`}>{item.type}</span>
          <h2>{item.title}</h2>
          <p>{item.category} · {itemStatusLabels[item.status] || item.status} · {itemStatusLabels[item.moderation_status] || item.moderation_status}</p>
        </div>
        <div className="owner-listing-actions">
          {item.status === "open" && item.moderation_status !== "removed" ? (
            <button className="button button-light" type="button" disabled={saving} onClick={() => { setEditing((current) => !current); setError(""); setMessage(""); }}>
              {editing ? "Cancel edit" : "Edit report"}
            </button>
          ) : null}
          {item.status === "open" && item.moderation_status === "published" ? (
            <button className="button button-light" type="button" disabled={saving} onClick={() => changeOwnerStatus("resolve")}>Mark resolved</button>
          ) : null}
          {item.moderation_status !== "removed" ? (
            <button className="button button-light" type="button" disabled={saving} onClick={() => changeOwnerStatus("remove")}>Remove listing</button>
          ) : null}
        </div>
      </div>
      <ItemDetails item={item} />
      {item.moderation_status === "rejected" && item.moderation_reason ? <p className="form-message error-message">Moderator feedback: {item.moderation_reason}</p> : null}
      {latestRevision ? (
        <p className={latestRevision.status === "rejected" ? "form-message error-message" : "privacy-note"}>
          {latestRevision.status === "pending_review"
            ? "Your latest edit is awaiting moderator review."
            : latestRevision.status === "rejected"
              ? `Your latest edit was rejected${latestRevision.moderation_reason ? `: ${latestRevision.moderation_reason}` : "."}`
              : "Your latest edit was approved."}
        </p>
      ) : null}
      {message ? <SuccessMessage>{message}</SuccessMessage> : null}
      {editing ? (
        <form className="feature-form edit-report-form" onSubmit={submitEdit}>
          <label>Item name<input name="title" required maxLength="120" defaultValue={item.title} /></label>
          <label>Description<textarea name="description" rows="4" required maxLength="2000" defaultValue={item.description} /></label>
          <label>Category
            <select name="category" required defaultValue={item.category}>
              {categories.map((category) => <option key={category}>{category}</option>)}
            </select>
          </label>
          <label>Location<input name="location" required maxLength="160" defaultValue={item.location} /></label>
          <label>Date<input name="eventDate" type="date" required defaultValue={String(item.event_date).slice(0, 10)} /></label>
          <label>Public display name<input name="publicName" maxLength="100" defaultValue={item.public_name || ""} /></label>
          <label>Public contact method<input name="publicContact" maxLength="254" defaultValue={item.public_contact || ""} /></label>
          <p className="edit-report-note">Photos and private contact details can’t be changed here. Edits are reviewed before appearing on the listing.</p>
          <ErrorMessage>{error}</ErrorMessage>
          <div className="edit-report-actions">
            <button className="button button-light" type="button" onClick={() => setEditing(false)} disabled={saving}>Cancel</button>
            <button className="button button-dark" type="submit" disabled={saving}>{saving ? "Submitting…" : "Submit changes"}</button>
          </div>
        </form>
      ) : null}
      <ItemPhoto item={item} />
    </article>
  );
}

function ManagePage() {
  const { user, loading: authLoading } = useAuth();
  const [reports, setReports] = useState([]);
  const [warnings, setWarnings] = useState([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    if (authLoading) return () => { active = false; };

    let refreshing = false;
    async function loadReports(showLoading = false) {
      if (refreshing) return;
      refreshing = true;
      if (showLoading) setLoading(true);
      setError("");
      try {
        const allReports = [];
        const errors = [];
        if (user) {
          try {
            const owned = await apiRequest("/manage/owned");
            allReports.push(...owned.items);
          } catch (requestError) {
            errors.push(requestError.message);
          }
          try {
            const moderation = await apiRequest("/manage/moderation");
            if (active) setWarnings(moderation.warnings);
          } catch (requestError) {
            errors.push(requestError.message);
          }
        } else if (active) {
          setWarnings([]);
        }
        const saved = JSON.parse(localStorage.getItem(managedItemsKey) || "{}");
        const results = await Promise.all(Object.entries(saved).map(async ([id, managementToken]) => {
          try {
            const result = await apiRequest(`/manage/${id}`, { headers: { "X-Management-Token": managementToken } });
            return { ...result, managementToken };
          } catch (requestError) {
            return { id, error: requestError.message };
          }
        }));
        allReports.push(...results.filter((report) => report.item));
        if (active) {
          const unique = new Map(allReports.map((report) => [String(report.item.id), report]));
          setReports([...unique.values()]);
          if (results.some((report) => report.error)) errors.push("Some older saved reports could not be loaded.");
          if (errors.length) setError(errors.join(" "));
        }
      } catch (requestError) {
        if (active) setError(`Could not read saved report access: ${requestError.message}`);
      } finally {
        if (active) setLoading(false);
        refreshing = false;
      }
    }
    loadReports(true);
    const stopRefreshing = subscribeToVisibleInterval(loadReports, 15000);
    return () => {
      active = false;
      stopRefreshing();
    };
  }, [authLoading, user]);

  return (
    <main className="feature-page page-width">
      <PageIntro label="Manage reports" description="You manage your listings. Moderators review posts and edits; use private chat to connect about an item.">Your Reports</PageIntro>
      {!authLoading && !user ? <p className="privacy-note">Sign in to see reports created with your account. Older reports may still be available in the browser where they were created.</p> : null}
      {warnings.length ? (
        <section className="moderation-warning-list" aria-label="Account warnings">
          <h2>Account notices</h2>
          {warnings.map((warning) => <p className="form-message error-message" key={`${warning.created_at}-${warning.reason}`}>Moderator warning: {warning.reason}</p>)}
        </section>
      ) : null}
      <ErrorMessage>{error}</ErrorMessage>
      {loading ? <p className="empty-state">Loading your reports…</p> : null}
      {!loading && !reports.length ? (
        <div className="empty-state">
          <b>{user ? "No reports found for this account." : "Sign in to see your reports."}</b>
          {user
            ? <Link className="text-link" to="/report">Report an Item <ArrowIcon /></Link>
            : <Link className="text-link" to="/sign-in">Sign in <ArrowIcon /></Link>}
        </div>
      ) : null}
      <div className="managed-list">
        {reports.map((report) => <ManagedReport key={report.item.id} report={report} />)}
      </div>
    </main>
  );
}

function ChatConversation({ conversation, onChanged }) {
  const [messages, setMessages] = useState([]);
  const messagesEndRef = useRef(null);
  const shouldScrollToLatest = useRef(true);
  const messageLoadSequence = useRef(0);
  const videoElement = useRef(null);
  const cameraStream = useRef(null);
  const cameraRequest = useRef(0);
  const [message, setMessage] = useState("");
  const [photo, setPhoto] = useState(null);
  const [photoError, setPhotoError] = useState("");
  const [photoPreview, setPhotoPreview] = useState("");
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [reportChatOpen, setReportChatOpen] = useState(false);
  const [reportReason, setReportReason] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);

  async function loadMessages() {
    const requestId = ++messageLoadSequence.current;
    setError("");
    try {
      const result = await apiRequest(`/chat/conversations/${conversation.id}/messages`, {
        headers: conversation.managementToken ? { "X-Management-Token": conversation.managementToken } : {},
      });
      if (requestId !== messageLoadSequence.current) return;
      const messagesPanel = messagesEndRef.current?.parentElement;
      const isNearLatest = !messagesPanel || messagesPanel.scrollHeight - messagesPanel.clientHeight - messagesPanel.scrollTop < 80;
      setMessages((previous) => {
        const unchanged = previous.length === result.messages.length && previous.every((entry, index) => {
          const updated = result.messages[index];
          return entry.id === updated.id
            && entry.message === updated.message
            && entry.photo_url === updated.photo_url
            && entry.is_own === updated.is_own;
        });
        if (unchanged) return previous;
        shouldScrollToLatest.current = previous.length === 0 || isNearLatest;
        return result.messages;
      });
    } catch (requestError) {
      if (requestId === messageLoadSequence.current) setError(requestError.message);
    }
  }

  function scrollToLatestMessage() {
    if (!shouldScrollToLatest.current) return;
    const messagesPanel = messagesEndRef.current?.parentElement;
    if (messagesPanel) messagesPanel.scrollTop = messagesPanel.scrollHeight;
    shouldScrollToLatest.current = false;
  }

  useEffect(() => {
    let active = true;
    loadMessages();
    const stopRefreshing = subscribeToVisibleInterval(() => {
      if (active) return loadMessages();
    }, 3000);
    return () => {
      active = false;
      messageLoadSequence.current += 1;
      stopRefreshing();
    };
  }, [conversation.id]);
  useEffect(() => { scrollToLatestMessage(); }, [messages]);
  useEffect(() => {
    if (!photo) {
      setPhotoPreview("");
      return undefined;
    }
    const previewUrl = URL.createObjectURL(photo);
    setPhotoPreview(previewUrl);
    return () => URL.revokeObjectURL(previewUrl);
  }, [photo]);
  useEffect(() => {
    if (cameraOpen && videoElement.current && cameraStream.current) {
      videoElement.current.srcObject = cameraStream.current;
    }
  }, [cameraOpen]);
  useEffect(() => {
    if (!cameraOpen) return undefined;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    function closeOnEscape(event) {
      if (event.key === "Escape") closeCamera();
    }
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      window.removeEventListener("keydown", closeOnEscape);
      document.body.style.overflow = previousOverflow;
    };
  }, [cameraOpen]);
  useEffect(() => {
    if (!settingsOpen) return undefined;
    function closeOnEscape(event) {
      if (event.key !== "Escape") return;
      if (reportChatOpen) {
        closeReportDialog();
      } else {
        setSettingsOpen(false);
      }
    }
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [settingsOpen, reportChatOpen]);
  useEffect(() => () => {
    cameraRequest.current += 1;
    cameraStream.current?.getTracks().forEach((track) => track.stop());
  }, []);

  function closeCamera() {
    cameraRequest.current += 1;
    cameraStream.current?.getTracks().forEach((track) => track.stop());
    cameraStream.current = null;
    setCameraOpen(false);
    setCameraReady(false);
  }

  function handlePhotoSelection(selected) {
    setPhotoError("");
    if (!photoTypes.includes(selected.type)) {
      setPhotoError("Choose a JPG, PNG, or WebP image.");
      setPhoto(null);
      return false;
    }
    if (selected.size > maxPhotoSize) {
      setPhotoError("This photo is larger than 5 MB. Choose a smaller image.");
      setPhoto(null);
      return false;
    }
    setPhoto(selected);
    return true;
  }

  function choosePhoto(event) {
    const selected = event.target.files?.[0];
    event.target.value = "";
    if (!selected) return;
    handlePhotoSelection(selected);
  }

  async function openCamera() {
    setPhotoError("");
    if (!navigator.mediaDevices?.getUserMedia) {
      setPhotoError("Camera capture is not available in this browser. Attach a photo instead.");
      return;
    }
    const requestId = ++cameraRequest.current;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } },
        audio: false,
      });
      if (requestId !== cameraRequest.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      cameraStream.current = stream;
      setCameraOpen(true);
      setCameraReady(false);
    } catch (cameraError) {
      if (requestId !== cameraRequest.current) return;
      const message = cameraError.name === "NotAllowedError"
        ? "Camera access was denied. Allow camera access in your browser settings or attach a photo instead."
        : cameraError.name === "NotFoundError"
          ? "No camera was found on this device. Attach a photo instead."
          : `Could not open the camera: ${cameraError.message || "Check camera permissions and try again."}`;
      setPhotoError(message);
    }
  }

  function capturePhoto() {
    const video = videoElement.current;
    if (!video?.videoWidth || !video.videoHeight) {
      setPhotoError("The camera is not ready yet. Wait a moment and try again.");
      return;
    }
    const maxDimension = 1600;
    const scale = Math.min(1, maxDimension / Math.max(video.videoWidth, video.videoHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    const context = canvas.getContext("2d");
    if (!context) {
      setPhotoError("Could not capture the photo. Please try again.");
      return;
    }
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    canvas.toBlob((blob) => {
      if (!blob) {
        setPhotoError("Could not capture the photo. Please try again.");
        return;
      }
      const capturedPhoto = new File([blob], "chat-photo.jpg", { type: "image/jpeg" });
      if (handlePhotoSelection(capturedPhoto)) closeCamera();
    }, "image/jpeg", 0.9);
  }

  async function sendMessage(event) {
    event.preventDefault();
    if (!message.trim() && !photo) return;
    setSaving(true);
    setError("");
    try {
      const body = new FormData();
      body.append("message", message.trim());
      if (photo) body.append("photo", photo);
      await apiRequest(`/chat/conversations/${conversation.id}/messages`, {
        method: "POST",
        body,
        headers: conversation.managementToken ? { "X-Management-Token": conversation.managementToken } : {},
      });
      setMessage("");
      setPhoto(null);
      await loadMessages();
      onChanged();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setSaving(false);
    }
  }

  async function performChatAction(action) {
    const reason = reportReason.trim();
    if (action === "report" && !reason) {
      setError("Enter a reason to report this chat.");
      return;
    }
    setSaving(true);
    setError("");
    setNotice("");
    try {
      await apiRequest(`/chat/conversations/${conversation.id}/${action}`, {
        method: "POST",
        ...(action === "report" ? { body: JSON.stringify({ reason }) } : {}),
        headers: conversation.managementToken ? { "X-Management-Token": conversation.managementToken } : {},
      });
      setNotice(action === "report"
        ? "Chat reported to moderators."
        : action === "resolve"
          ? "The listing is marked as resolved."
          : "This conversation was blocked.");
      setReportReason("");
      setReportChatOpen(false);
      setSettingsOpen(false);
      await loadMessages();
      onChanged();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setSaving(false);
    }
  }

  function closeReportDialog() {
    setReportChatOpen(false);
    setReportReason("");
    setError("");
  }

  return (
    <main className="chat-page-fullscreen">
      <section className="chat-thread">
        <header className="chat-thread-header">
          <Link className="chat-back-link" to="/chats" aria-label="Back to all chats">← <span>All chats</span></Link>
          <ChatThumbnail item={conversation} className="chat-thread-thumbnail" />
          <div className="chat-thread-heading">
            <h1>{conversation.title}</h1>
            <p>{conversation.public_name ? `Reported by ${conversation.public_name}` : "Reporter nickname not provided"}</p>
          </div>
          <button
            className="chat-details-trigger"
            type="button"
            aria-label="Open conversation details and options"
            aria-expanded={settingsOpen}
            aria-controls={`chat-details-${conversation.id}`}
            onClick={() => setSettingsOpen((open) => !open)}
          >
            <ConversationOptionsIcon />
          </button>
        </header>
        <div className="chat-thread-messages" aria-live="polite">
          {!messages.length ? <p className="chat-empty">No messages yet. Send a message to start the conversation.</p> : null}
          {messages.map((entry) => (
            <p className={`chat-message ${entry.is_own ? "chat-message-own" : "chat-message-other"}`} key={entry.id}>
              <b>{entry.is_own ? "You" : entry.sender_kind === "management" ? "Listing owner" : entry.sender_kind === "guest" ? "Guest" : "Account"}</b>
              {entry.message ? <span>{entry.message}</span> : null}
              {entry.photo_url ? <img src={itemPhotoUrl(entry.photo_url)} alt="Photo shared in chat" loading="lazy" onLoad={scrollToLatestMessage} /> : null}
              <small>{new Date(entry.created_at).toLocaleString()}</small>
            </p>
          ))}
          <div ref={messagesEndRef} />
        </div>
        {!settingsOpen ? (
          <div className="chat-thread-feedback">
            <ErrorMessage>{error}</ErrorMessage>
            <SuccessMessage>{notice}</SuccessMessage>
          </div>
        ) : null}
        {conversation.status !== "blocked" ? (
          <footer className="chat-thread-composer">
            {photo ? (
              <div className="chat-photo-preview">
                <img src={photoPreview} alt={`Preview of ${photo.name}`} />
                <span>{photo.name}</span>
                <button className="text-button" type="button" onClick={() => setPhoto(null)}>Remove</button>
              </div>
            ) : null}
            {photoError ? <ErrorMessage>{photoError}</ErrorMessage> : null}
            <form onSubmit={sendMessage}>
              <label className="button button-light chat-photo-attach" aria-label="Attach a photo" title="Attach a photo">
                <PhotoIcon />
                <input className="sr-only" type="file" accept="image/jpeg,image/png,image/webp" aria-label="Attach a photo" onChange={choosePhoto} />
              </label>
              <button className="button button-light chat-camera-trigger" type="button" onClick={openCamera} aria-label="Take a photo with camera" title="Take a photo with camera">
                <CameraIcon />
              </button>
              <label className="sr-only" htmlFor={`chat-message-${conversation.id}`}>Message</label>
              <textarea id={`chat-message-${conversation.id}`} value={message} onChange={(event) => setMessage(event.target.value)} maxLength="2000" rows="1" placeholder="Write a message…" />
              <button className="button button-dark chat-send-button" type="submit" disabled={saving || (!message.trim() && !photo)} aria-label={saving ? "Sending message" : "Send message"} title={saving ? "Sending message" : "Send message"}>
                <SendIcon />
              </button>
            </form>
            {cameraOpen ? (
              <div className="camera-panel" role="dialog" aria-modal="true" aria-label="Chat camera">
                <video ref={videoElement} autoPlay playsInline muted aria-label="Live camera preview" onLoadedMetadata={() => setCameraReady(true)} />
                <div className="camera-actions">
                  <button className="button button-dark" type="button" onClick={capturePhoto} disabled={!cameraReady}>Capture photo</button>
                  <button className="button button-light" type="button" onClick={closeCamera}>Close camera</button>
                </div>
              </div>
            ) : null}
          </footer>
        ) : <p className="chat-blocked-note">This conversation is blocked.</p>}
      </section>
      {settingsOpen ? (
        <div className="chat-details-overlay">
          <button className="chat-details-backdrop" type="button" aria-label="Close conversation details" onClick={() => setSettingsOpen(false)} />
          <aside
            className="chat-details-sidebar"
            id={`chat-details-${conversation.id}`}
            role="dialog"
            aria-modal="true"
            aria-labelledby={reportChatOpen ? `chat-report-title-${conversation.id}` : `chat-details-title-${conversation.id}`}
          >
            {reportChatOpen ? (
              <section className="chat-report-sidebar-view">
                <div className="chat-details-sidebar-header">
                  <button className="chat-details-back" type="button" onClick={closeReportDialog}>
                    <span aria-hidden="true">←</span> Back to details
                  </button>
                  <h2 id={`chat-report-title-${conversation.id}`}>Report this chat</h2>
                </div>
                <p>Tell moderators why this conversation should be reviewed.</p>
                <form
                  className="chat-report-sidebar-form"
                  onSubmit={(event) => { event.preventDefault(); performChatAction("report"); }}
                >
                  <label>Reason for report
                    <textarea autoFocus value={reportReason} onChange={(event) => setReportReason(event.target.value)} maxLength="1000" rows="4" required />
                  </label>
                  <ErrorMessage>{error}</ErrorMessage>
                  <div className="chat-details-actions">
                    <button className="button button-light" type="button" disabled={saving} onClick={closeReportDialog}>Cancel</button>
                    <button className="button button-dark" type="submit" disabled={saving}>{saving ? "Reporting…" : "Submit report"}</button>
                  </div>
                </form>
              </section>
            ) : (
              <>
                <div className="chat-details-sidebar-header">
                  <button className="chat-details-back" type="button" onClick={() => setSettingsOpen(false)}>
                    <span aria-hidden="true">←</span> Back to chat
                  </button>
                  <h2 id={`chat-details-title-${conversation.id}`}>Conversation details</h2>
                </div>
                <div className="chat-details-item">
                  <ChatThumbnail item={conversation} className="chat-details-thumbnail" />
                  <div>
                    <b>{conversation.type}</b>
                    <span>{conversation.category}</span>
                  </div>
                </div>
                <ItemDetails item={conversation} />
                {conversation.description ? <p className="chat-details-description">{conversation.description}</p> : null}
                <p className="chat-details-participant">{conversation.participant_role} · Updated {new Date(conversation.updated_at).toLocaleString()}</p>
                <p className="chat-details-status"><b>Conversation status</b><span className={`status-badge ${conversation.status}`}>{conversation.status}</span></p>
                <p className="chat-details-status"><b>Listing status</b><span className={`status-badge ${conversation.item_status}`}>{itemStatusLabels[conversation.item_status] || conversation.item_status}</span></p>
                {conversation.status !== "blocked" || (conversation.participant_role === "listing owner" && conversation.item_status === "open") ? (
                  <section className="chat-details-options" aria-labelledby={`chat-options-title-${conversation.id}`}>
                    <h3 id={`chat-options-title-${conversation.id}`}>Conversation options</h3>
                    <div className="chat-details-actions">
                      {conversation.status !== "blocked" ? (
                        <>
                          <button
                            className="button button-light"
                            type="button"
                            disabled={saving}
                            onClick={() => { setError(""); setNotice(""); setReportReason(""); setReportChatOpen(true); }}
                          >
                            Report chat
                          </button>
                          <button className="button button-light" type="button" disabled={saving} onClick={() => performChatAction("block")}>Block participant</button>
                        </>
                      ) : null}
                      {conversation.participant_role === "listing owner" && conversation.item_status === "open" ? (
                        <button className="button button-dark" type="button" disabled={saving} onClick={() => performChatAction("resolve")}>
                          {saving ? "Marking resolved…" : "Mark item as resolved"}
                        </button>
                      ) : null}
                    </div>
                  </section>
                ) : <p className="privacy-note">This conversation is blocked.</p>}
                <ErrorMessage>{error}</ErrorMessage>
                <SuccessMessage>{notice}</SuccessMessage>
              </>
            )}
          </aside>
        </div>
      ) : null}
    </main>
  );
}

function ChatsPage() {
  const [params] = useSearchParams();
  const selectedId = params.get("conversation");
  const [conversations, setConversations] = useState([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    let active = true;
    let refreshing = false;
    async function loadConversations() {
      if (refreshing) return;
      refreshing = true;
      setError("");
      try {
        const result = await apiRequest("/chat/conversations");
        const saved = JSON.parse(localStorage.getItem(managedItemsKey) || "{}");
        const legacyResults = await Promise.all(Object.entries(saved).map(async ([, managementToken]) => {
          try {
            const result = await apiRequest("/chat/conversations", {
              headers: { "X-Management-Token": managementToken },
            });
            return {
              conversations: result.conversations.map((conversation) => ({ ...conversation, managementToken })),
            };
          } catch (requestError) {
            return { error: requestError.message, conversations: [] };
          }
        }));
        const legacyErrors = legacyResults.filter((entry) => entry.error);
        const allConversations = [...result.conversations, ...legacyResults.flatMap((entry) => entry.conversations)];
        const unique = new Map(allConversations.map((conversation) => [String(conversation.id), conversation]));
        if (active) {
          setConversations([...unique.values()]);
          if (legacyErrors.length) setError("Some saved legacy chats could not be loaded. Check My Reports for saved listing access.");
        }
      } catch (requestError) {
        if (active) setError(requestError.message);
      } finally {
        if (active) setLoading(false);
        refreshing = false;
      }
    }
    loadConversations();
    const stopRefreshing = subscribeToVisibleInterval(loadConversations, 10000);
    return () => {
      active = false;
      stopRefreshing();
    };
  }, [refreshKey]);

  if (selectedId) {
    const conversation = conversations.find((entry) => String(entry.id) === selectedId);
    if (loading) {
      return <main className="chat-page-fullscreen"><p className="chat-loading">Loading conversation…</p></main>;
    }
    if (conversation) {
      return <ChatConversation conversation={conversation} onChanged={() => setRefreshKey((current) => current + 1)} />;
    }
    return (
      <main className="chat-page-fullscreen">
        <div className="chat-missing-thread">
          <p>{error || "This conversation is not available in your Chats inbox."}</p>
          <Link className="button button-dark" to="/chats">Back to all chats</Link>
        </div>
      </main>
    );
  }

  return (
    <main className="feature-page page-width">
      <PageIntro label="Private conversations" description="Chats are private between the listing owner and the interested person. Moderators can access a conversation only after it is reported.">
        Your Chats
      </PageIntro>
      <ErrorMessage>{error}</ErrorMessage>
      {loading ? <p className="empty-state">Loading your chats…</p> : null}
      {!loading && !conversations.length ? <div className="empty-state"><b>No conversations yet.</b><Link className="text-link" to="/browse">Browse listings <ArrowIcon /></Link></div> : null}
      <div className="chat-inbox-list">
        {conversations.map((conversation) => (
          <Link className="chat-inbox-item" key={conversation.id} to={`/chats?conversation=${encodeURIComponent(conversation.id)}`}>
            <ChatThumbnail item={conversation} className="chat-inbox-thumbnail" />
            <span className="chat-inbox-content">
              <span className="chat-inbox-item-heading">
                <b>{conversation.title}</b>
                <span className={`status-badge ${conversation.status}`}>{conversation.status}</span>
              </span>
              <span className="chat-inbox-reporter">{conversation.public_name ? `Reported by ${conversation.public_name}` : "Reporter nickname not provided"}</span>
              <span className="chat-inbox-meta">{conversation.participant_role} · {conversation.location} · {new Date(conversation.updated_at).toLocaleString()}</span>
            </span>
          </Link>
        ))}
      </div>
    </main>
  );
}

function staffRequest(path, token, options = {}) {
  return apiRequest(path, {
    ...options,
    headers: { ...options.headers, Authorization: `Bearer ${token}` },
  });
}

function EyeIcon({ off }) {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" />
      <circle cx="12" cy="12" r="3" />
      {off ? <path d="m3 3 18 18" /> : null}
    </svg>
  );
}

function StaffLoginPage() {
  const navigate = useNavigate();
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  async function submitLogin(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setError("");
    setSaving(true);
    try {
      const { token } = await apiRequest("/staff/auth/login", {
        method: "POST",
        body: JSON.stringify({ username: form.get("username"), password: form.get("password") }),
      });
      sessionStorage.setItem(staffTokenKey, token);
      navigate("/staff", { replace: true });
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <main className="feature-page page-width">
      <PageIntro label="Moderation" description="Sign in to review listings, reported chats, and account conduct.">
        Staff Login
      </PageIntro>
      <form className="feature-form staff-login-form" onSubmit={submitLogin}>
        <label>Username or Email<input name="username" required autoComplete="username" maxLength="254" /></label>
        <label>Password
          <span className="password-field">
            <input name="password" type={showPassword ? "text" : "password"} required autoComplete="current-password" maxLength="256" />
            <button
              className="password-toggle"
              type="button"
              onClick={() => setShowPassword((visible) => !visible)}
              aria-label={showPassword ? "Hide password" : "Show password"}
              aria-pressed={showPassword}
              title={showPassword ? "Hide password" : "Show password"}
            >
              <EyeIcon off={showPassword} />
            </button>
          </span>
        </label>
        <ErrorMessage>{error}</ErrorMessage>
        <button className="button button-dark" type="submit" disabled={saving}>{saving ? "Signing in…" : "Sign in"}</button>
      </form>
    </main>
  );
}

function ListingModerationCard({ item, token, onChanged }) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const actions = item.moderation_status === "pending_review"
    ? [["approve", "Approve"], ["reject", "Reject"], ["remove", "Remove"]]
    : item.moderation_status === "published"
      ? [["hide", "Hide"], ["remove", "Remove"]]
      : item.moderation_status === "rejected" || item.moderation_status === "hidden"
        ? [["approve", "Approve"], ["remove", "Remove"]]
        : [];

  async function moderate(action) {
    if (action !== "approve" && !reason.trim()) {
      setError("Enter a reason for this moderation action.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      await staffRequest(`/staff/items/${item.id}/moderation`, token, {
        method: "PATCH",
        body: JSON.stringify({ action, reason }),
      });
      setReason("");
      onChanged();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <article className="managed-card moderation-card">
      <div className="managed-heading">
        <div>
          <span className={`item-type ${item.type}`}>{item.type}</span>
          <span className={`status-badge ${item.moderation_status}`}>{itemStatusLabels[item.moderation_status]}</span>
          <h2>{item.title}</h2>
          <p>{item.category}</p>
        </div>
      </div>
      <ItemDetails item={item} />
      <p>{item.description}</p>
      <ItemPhoto item={item} />
      {item.owner_uid ? <p className="private-contact">Account ID: <code>{item.owner_uid}</code></p> : <p className="private-contact">Legacy listing without a linked account.</p>}
      {item.moderation_reason ? <p className="form-message error-message">Previous reason: {item.moderation_reason}</p> : null}
      {actions.length ? (
        <div className="moderation-actions">
          {actions.some(([action]) => action !== "approve") ? (
            <label>Reason for rejection, hiding, or removal
              <textarea value={reason} onChange={(event) => setReason(event.target.value)} maxLength="1000" rows="2" />
            </label>
          ) : null}
          <div className="edit-report-actions">
            {actions.map(([action, label]) => (
              <button
                className={action === "approve" ? "button button-dark" : "button button-light"}
                key={action}
                type="button"
                disabled={saving}
                onClick={() => moderate(action)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      ) : null}
      <ErrorMessage>{error}</ErrorMessage>
    </article>
  );
}

function RevisionModerationCard({ revision, token, onChanged }) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  async function moderate(action) {
    if (action === "reject" && !reason.trim()) {
      setError("Enter a reason for rejecting this edit.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      await staffRequest(`/staff/revisions/${revision.id}/moderation`, token, {
        method: "PATCH",
        body: JSON.stringify({ action, reason }),
      });
      onChanged();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <article className="managed-card moderation-card">
      <div className="managed-heading">
        <div>
          <span className={`item-type ${revision.type}`}>{revision.type} edit</span>
          <h2>{revision.title}</h2>
          <p>Current listing: {revision.current_title} · {revision.category} · {revision.location}</p>
        </div>
      </div>
      <p>{revision.description}</p>
      <ItemPhoto item={revision} />
      {revision.owner_uid ? <p className="private-contact">Account ID: <code>{revision.owner_uid}</code></p> : null}
      <label>Reason if rejecting this edit
        <textarea value={reason} onChange={(event) => setReason(event.target.value)} maxLength="1000" rows="2" />
      </label>
      <div className="edit-report-actions">
        <button className="button button-light" type="button" disabled={saving} onClick={() => moderate("reject")}>Reject edit</button>
        <button className="button button-dark" type="button" disabled={saving} onClick={() => moderate("approve")}>Approve edit</button>
      </div>
      <ErrorMessage>{error}</ErrorMessage>
    </article>
  );
}

function UserModerationPanel({ token }) {
  const [uid, setUid] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);

  async function moderate(action) {
    if (!uid.trim() || !reason.trim()) {
      setError("Enter the account ID and a reason.");
      return;
    }
    setSaving(true);
    setError("");
    setMessage("");
    try {
      await staffRequest(`/staff/users/${encodeURIComponent(uid.trim())}/moderation`, token, {
        method: "POST",
        body: JSON.stringify({ action, reason }),
      });
      setMessage(`Account ${action} action recorded.`);
      if (action === "warn") setReason("");
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="feature-form staff-user-moderation">
      <h2>Account moderation</h2>
      <p>Use the account ID shown on a listing. Warnings are shown to the account owner. Suspensions block posting and owner controls.</p>
      <label>Account ID<input value={uid} onChange={(event) => setUid(event.target.value)} maxLength="128" required /></label>
      <label>Reason<textarea value={reason} onChange={(event) => setReason(event.target.value)} maxLength="1000" rows="3" required /></label>
      <ErrorMessage>{error}</ErrorMessage>
      <SuccessMessage>{message}</SuccessMessage>
      <div className="edit-report-actions">
        <button className="button button-light" type="button" disabled={saving} onClick={() => moderate("warn")}>Warn account</button>
        <button className="button button-dark" type="button" disabled={saving} onClick={() => moderate("suspend")}>Suspend account</button>
        <button className="button button-light" type="button" disabled={saving} onClick={() => moderate("unsuspend")}>Lift suspension</button>
      </div>
    </section>
  );
}

function ChatReportCard({ report, token, onChanged }) {
  const [messages, setMessages] = useState(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  async function viewConversation() {
    setError("");
    try {
      const result = await staffRequest(`/chat/moderation/conversations/${report.conversation_id}`, token);
      setMessages(result.messages);
    } catch (requestError) {
      setError(requestError.message);
    }
  }

  async function closeReport(action) {
    setSaving(true);
    setError("");
    try {
      await staffRequest(`/chat/moderation/reports/${report.id}`, token, {
        method: "PATCH",
        body: JSON.stringify({ action }),
      });
      setMessages(null);
      onChanged();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <article className="managed-card moderation-card">
      <h2>{report.title}</h2>
      <p><b>Report reason:</b> {report.reason}</p>
      <p className="private-contact">Reported {new Date(report.created_at).toLocaleString()}</p>
      {messages === null ? (
        <button className="button button-light" type="button" onClick={viewConversation}>View reported conversation</button>
      ) : (
        <div className="reported-chat-messages">
          {messages.map((message) => (
            <p key={message.id}>
              <b>{message.sender_kind}:</b> {message.message}
              {message.photo_url ? <img src={itemPhotoUrl(message.photo_url)} alt="Photo shared in chat" loading="lazy" /> : null}
            </p>
          ))}
          <div className="edit-report-actions">
            <button className="button button-light" type="button" disabled={saving} onClick={() => closeReport("dismissed")}>Dismiss report</button>
            <button className="button button-dark" type="button" disabled={saving} onClick={() => closeReport("reviewed")}>Mark reviewed</button>
          </div>
        </div>
      )}
      <ErrorMessage>{error}</ErrorMessage>
    </article>
  );
}

function ListingReportCard({ report, token, onChanged }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function closeReport(action) {
    setSaving(true);
    setError("");
    try {
      await staffRequest(`/staff/listing-reports/${report.id}`, token, {
        method: "PATCH",
        body: JSON.stringify({ action }),
      });
      onChanged();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <article className="managed-card moderation-card">
      <div className="managed-heading">
        <div>
          <span className={`item-type ${report.type}`}>{report.type}</span>
          <span className={`status-badge ${report.moderation_status}`}>{itemStatusLabels[report.moderation_status]}</span>
          <h2>{report.title}</h2>
          <p>{report.category} · Reported {new Date(report.created_at).toLocaleString()}</p>
        </div>
      </div>
      <ItemDetails item={report} />
      <p>{report.description}</p>
      <ItemPhoto item={report} />
      <p><b>Report reason:</b> {report.reason}</p>
      <div className="edit-report-actions">
        <button className="button button-light" type="button" disabled={saving} onClick={() => closeReport("dismissed")}>Dismiss report</button>
        <button className="button button-dark" type="button" disabled={saving} onClick={() => closeReport("reviewed")}>Mark reviewed</button>
      </div>
      <ErrorMessage>{error}</ErrorMessage>
    </article>
  );
}

function StaffDashboardPage() {
  const navigate = useNavigate();
  const [token, setToken] = useState(() => sessionStorage.getItem(staffTokenKey) || "");
  const [username, setUsername] = useState("");
  const [tab, setTab] = useState("listings");
  const [listingStatus, setListingStatus] = useState("pending_review");
  const [items, setItems] = useState([]);
  const [revisions, setRevisions] = useState([]);
  const [listingReports, setListingReports] = useState([]);
  const [reports, setReports] = useState([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    let active = true;
    let refreshing = false;
    async function loadDashboard(showLoading = true) {
      if (refreshing) return;
      if (!token) {
        navigate("/staff/login", { replace: true });
        return;
      }
      refreshing = true;
      if (showLoading) setLoading(true);
      try {
        const session = await staffRequest("/staff/auth/session", token);
        if (tab === "listings") {
          const result = await staffRequest(`/staff/items?status=${encodeURIComponent(listingStatus)}`, token);
          if (active) setItems(result.items);
        } else if (tab === "edits") {
          const result = await staffRequest("/staff/revisions", token);
          if (active) setRevisions(result.revisions);
        } else if (tab === "chats") {
          const result = await staffRequest("/chat/moderation/reports", token);
          if (active) setReports(result.reports);
        } else if (tab === "listingReports") {
          const result = await staffRequest("/staff/listing-reports", token);
          if (active) setListingReports(result.reports);
        }
        if (active) {
          setUsername(session.username);
          setError("");
        }
      } catch (requestError) {
        if (active) {
          setError(requestError.message);
          if (requestError.message === "Staff login required.") {
            sessionStorage.removeItem(staffTokenKey);
            navigate("/staff/login", { replace: true });
          }
        }
      } finally {
        if (active) setLoading(false);
        refreshing = false;
      }
    }
    loadDashboard();
    const stopRefreshing = subscribeToVisibleInterval(() => loadDashboard(false), 10000);
    return () => {
      active = false;
      stopRefreshing();
    };
  }, [token, tab, listingStatus, refreshKey, navigate]);

  async function logout() {
    try {
      await staffRequest("/staff/auth/logout", token, { method: "POST" });
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      sessionStorage.removeItem(staffTokenKey);
      setToken("");
      navigate("/staff/login", { replace: true });
    }
  }

  const refresh = () => setRefreshKey((current) => current + 1);
  const tabLabels = { listings: "Listings", edits: "Pending edits", listingReports: "Listing reports", chats: "Reported chats", users: "Accounts" };

  return (
    <main className="feature-page page-width">
      <PageIntro label="Moderation" description="Review listing posts and edits, investigate reported chats, and take account moderation actions.">
        Moderation dashboard
      </PageIntro>
      <div className="staff-dashboard-toolbar">
        <span>Signed in as {username || "staff"}</span>
        <button className="button button-light" type="button" onClick={logout}>Sign out</button>
      </div>
      <div className="staff-moderation-tabs" role="tablist" aria-label="Moderation areas">
        {Object.entries(tabLabels).map(([key, label]) => (
          <button className={`button ${tab === key ? "button-dark" : "button-light"}`} type="button" role="tab" aria-selected={tab === key} key={key} onClick={() => setTab(key)}>{label}</button>
        ))}
      </div>
      {tab === "listings" ? (
        <label className="moderation-filter">Listing status
          <select value={listingStatus} onChange={(event) => setListingStatus(event.target.value)}>
            <option value="pending_review">Pending review</option>
            <option value="published">Published</option>
            <option value="rejected">Rejected</option>
            <option value="hidden">Hidden</option>
            <option value="removed">Removed</option>
            <option value="all">All listings</option>
          </select>
        </label>
      ) : null}
      <ErrorMessage>{error}</ErrorMessage>
      {loading ? <p className="empty-state">Loading moderation queue…</p> : null}
      {!loading && tab === "listings" ? (
        <div className="managed-list">
          {!items.length ? <div className="empty-state"><b>No listings in this queue.</b></div> : null}
          {items.map((item) => <ListingModerationCard key={item.id} item={item} token={token} onChanged={refresh} />)}
        </div>
      ) : null}
      {!loading && tab === "edits" ? (
        <div className="managed-list">
          {!revisions.length ? <div className="empty-state"><b>No pending edits.</b></div> : null}
          {revisions.map((revision) => <RevisionModerationCard key={revision.id} revision={revision} token={token} onChanged={refresh} />)}
        </div>
      ) : null}
      {!loading && tab === "chats" ? (
        <div className="managed-list">
          {!reports.length ? <div className="empty-state"><b>No open chat reports.</b></div> : null}
          {reports.map((report) => <ChatReportCard key={report.id} report={report} token={token} onChanged={refresh} />)}
        </div>
      ) : null}
      {!loading && tab === "listingReports" ? (
        <div className="managed-list">
          {!listingReports.length ? <div className="empty-state"><b>No open listing reports.</b></div> : null}
          {listingReports.map((report) => <ListingReportCard key={report.id} report={report} token={token} onChanged={refresh} />)}
        </div>
      ) : null}
      {tab === "users" ? <UserModerationPanel token={token} /> : null}
    </main>
  );
}

function Footer() {
  return <footer className="site-footer"><div className="page-width footer-inner"><Link className="brand" to="/"><span className="brand-mark">r<span>.</span></span><span>ReFound</span></Link><span className="footer-meta">Zamboanga Peninsula Polytechnic State University · Lost and found · <Link className="footer-link" to="/staff/login">Staff login</Link></span></div></footer>;
}

function NotFoundPage() {
  return (
    <main className="feature-page page-width">
      <PageIntro label="Page not found" description="The requested page does not exist.">Page not found</PageIntro>
      <Link className="button button-dark" to="/browse">Browse reports <ArrowIcon /></Link>
    </main>
  );
}

export default function App() {
  const location = useLocation();
  const isFullScreenChat = location.pathname === "/chats" && new URLSearchParams(location.search).has("conversation");

  useEffect(() => {
    let viewportHeightBeforeKeyboard = window.visualViewport?.height || window.innerHeight;
    let scrollYBeforeKeyboard = window.scrollY;
    let focusedTextInput = false;
    let keyboardOpen = false;
    let resetTimer;
    let focusFrame;

    function isTextInput(element) {
      return element instanceof HTMLElement && (
        element.isContentEditable ||
        element.matches("textarea, [contenteditable='true'], input:not([type='button']):not([type='submit']):not([type='reset']):not([type='checkbox']):not([type='radio']):not([type='file']):not([type='color']):not([type='range'])")
      );
    }

    function resetViewportAfterKeyboard() {
      const currentHeight = window.visualViewport?.height || window.innerHeight;
      const heightDifference = viewportHeightBeforeKeyboard - currentHeight;
      if (!keyboardOpen && focusedTextInput && heightDifference > 120) {
        keyboardOpen = true;
      } else if (keyboardOpen && heightDifference < 160) {
        keyboardOpen = false;
        resetTimer = window.setTimeout(() => window.scrollTo(0, scrollYBeforeKeyboard), 50);
      }
    }

    function onFocusIn(event) {
      if (!isTextInput(event.target)) return;
      window.clearTimeout(resetTimer);
      if (!keyboardOpen) {
        viewportHeightBeforeKeyboard = window.visualViewport?.height || window.innerHeight;
        scrollYBeforeKeyboard = window.scrollY;
      }
      focusedTextInput = true;
    }

    function onFocusOut(event) {
      if (!isTextInput(event.target)) return;
      focusFrame = window.requestAnimationFrame(() => {
        focusedTextInput = isTextInput(document.activeElement);
        resetViewportAfterKeyboard();
      });
    }

    const viewport = window.visualViewport;
    viewport?.addEventListener("resize", resetViewportAfterKeyboard);
    window.addEventListener("resize", resetViewportAfterKeyboard);
    window.addEventListener("focusin", onFocusIn);
    window.addEventListener("focusout", onFocusOut);
    return () => {
      viewport?.removeEventListener("resize", resetViewportAfterKeyboard);
      window.removeEventListener("resize", resetViewportAfterKeyboard);
      window.removeEventListener("focusin", onFocusIn);
      window.removeEventListener("focusout", onFocusOut);
      window.cancelAnimationFrame(focusFrame);
      window.clearTimeout(resetTimer);
    };
  }, []);

  return (
    <>
      {!isFullScreenChat ? <Header /> : null}
      <Routes>
        <Route path="/" element={<HomePage />} />
        <Route path="/browse" element={<BrowsePage />} />
        <Route path="/report" element={<RequireFirebaseSignIn><ReportPage /></RequireFirebaseSignIn>} />
        <Route path="/manage" element={<ManagePage />} />
        <Route path="/chats" element={<ChatsPage />} />
        <Route path="/sign-in" element={<SignInPage />} />
        <Route path="/auth/complete" element={<EmailLinkCompletePage />} />
        <Route path="/staff/login" element={<StaffLoginPage />} />
        <Route path="/staff" element={<StaffDashboardPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
      {!isFullScreenChat ? <Footer /> : null}
    </>
  );
}