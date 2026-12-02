import { useEffect, useRef, useState } from "react";
import { createUserWithEmailAndPassword, isSignInWithEmailLink, sendSignInLinkToEmail, signInWithEmailAndPassword, signInWithEmailLink, signOut } from "firebase/auth";
import { Link, Navigate, NavLink, Route, Routes, useLocation, useNavigate, useSearchParams } from "react-router-dom";

import { useAuth } from "./auth/AuthContext.jsx";
import { auth, firebaseAuthorizationHeader } from "./firebase.js";
import "./features.css";

const apiUrl = (import.meta.env.VITE_API_URL || "/api").replace(/\/$/, "");
const managedItemsKey = "refound-managed-items";
const staffTokenKey = "refound-staff-token";
const emailLinkStorageKey = "refound-email-link";
const categories = ["Accessories", "Bags", "Clothing", "Electronics", "Keys", "Other"];
const maxPhotoSize = 5 * 1024 * 1024;
const photoTypes = ["image/jpeg", "image/png", "image/webp"];
const itemStatusLabels = {
  lost_reported: "Lost report",
  with_finder: "With finder",
  received_by_staff: "Received by staff",
  verified: "Verified",
  awaiting_claim_review: "Awaiting claim review",
  approved_for_pickup: "Approved for pickup",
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

function itemPhotoUrl(photoUrl) {
  if (!photoUrl) return "";
  const apiRoot = apiUrl.replace(/\/api\/?$/, "") || window.location.origin;
  return new URL(photoUrl, apiRoot).href;
}

function ItemPhoto({ item }) {
  if (!item.photo_url) return null;
  return <img className="item-photo" src={itemPhotoUrl(item.photo_url)} alt={`Photo of ${item.title}`} loading="lazy" />;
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

  async function handleSignOut() {
    setAuthError("");
    try {
      await signOut(auth);
    } catch (error) {
      setAuthError(error.message || "Could not sign out.");
    }
  }

  return (
    <header className="site-header">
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
        </nav>
        <div className="header-auth">
          {user
            ? <button className="header-auth-button" type="button" onClick={handleSignOut}>Sign out</button>
            : <Link className="header-auth-button" to="/sign-in">Sign in</Link>}
        </div>
        <Link className="nav-cta" to="/report?type=lost">Report an Item <ArrowIcon /></Link>
      </div>
      {authError ? <p className="form-message error-message page-width" role="alert">{authError}</p> : null}
    </header>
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
  const [claimingItem, setClaimingItem] = useState(null);
  const [tab, setTab] = useState("all");

  useEffect(() => {
    let active = true;
    apiRequest("/items")
      .then(({ items: recentItems }) => active && setItems(recentItems.slice(0, 40)))
      .catch((requestError) => active && setError(requestError.message))
      .finally(() => active && setLoading(false));
    return () => { active = false; };
  }, []);

  const counts = countByType(items);
  const shown = items.filter((item) => tab === "all" || item.type === tab).slice(0, 6);

  return (
    <main className="home-page page-width">
      <section className="campus-banner" aria-label="Campus lost and found">
        <span className="eyebrow">Zamboanga Peninsula Polytechnic State University</span>
        <h1>Lost Something on Campus?</h1>
        <p>Report a Lost or Found Item, check the community board, and claim your belongings through campus staff.</p>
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
        <div className="home-feed-list" role="tabpanel" id="home-panel" aria-labelledby={`tab-${tab}`}>
          {shown.map((item) => <ItemCard key={item.id} item={item} onClaim={setClaimingItem} />)}
        </div>
      </section>
      {claimingItem ? <ClaimForm item={claimingItem} onClose={() => setClaimingItem(null)} /> : null}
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

function SuccessMessage({ children }) {
  return children ? <p className="form-message success-message" role="status">{children}</p> : null;
}

function authErrorMessage(error) {
  const messages = {
    "auth/email-already-in-use": "An account already uses this email. Sign in instead.",
    "auth/invalid-credential": "The email or password is incorrect.",
    "auth/invalid-email": "Enter a valid email address.",
    "auth/operation-not-allowed": "This sign-in method is not enabled in Firebase Authentication.",
    "auth/weak-password": "Choose a stronger password.",
    "auth/unauthorized-domain": "This website domain is not authorized in Firebase Authentication.",
  };
  return messages[error.code] || error.message || "Authentication failed. Please try again.";
}

function authDestination(from) {
  if (typeof from === "string" && from.startsWith("/") && !from.startsWith("//")) return from;
  if (!from || typeof from.pathname !== "string") return "/report";
  const destination = `${from.pathname}${from.search || ""}${from.hash || ""}`;
  return destination.startsWith("/") && !destination.startsWith("//") ? destination : "/report";
}

function SignInPage() {
  const { user, configured, loading, error: stateError } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [method, setMethod] = useState("password");
  const [creatingAccount, setCreatingAccount] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const destination = authDestination(location.state?.from);

  useEffect(() => {
    if (!loading && user) navigate(destination, { replace: true });
  }, [destination, loading, navigate, user]);

  async function submitPassword(event) {
    event.preventDefault();
    setError("");
    setMessage("");
    try {
      if (creatingAccount) await createUserWithEmailAndPassword(auth, email.trim(), password);
      else await signInWithEmailAndPassword(auth, email.trim(), password);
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
      <section className="feature-form auth-form">
        {!configured ? <ErrorMessage>Firebase web app configuration is missing. Add the VITE_FIREBASE values to client/.env.local.</ErrorMessage> : null}
        <ErrorMessage>{stateError || error}</ErrorMessage>
        <SuccessMessage>{message}</SuccessMessage>
        <div className="claim-actions">
          <button className={`button ${method === "password" ? "button-dark" : "button-light"}`} type="button" onClick={() => { setMethod("password"); setError(""); setMessage(""); }}>
            Email and password
          </button>
          <button className={`button ${method === "email-link" ? "button-dark" : "button-light"}`} type="button" onClick={() => { setMethod("email-link"); setError(""); setMessage(""); }}>
            Passwordless email link
          </button>
        </div>
        <form onSubmit={method === "password" ? submitPassword : sendEmailLink}>
          <label>Email address
            <input type="email" autoComplete="email" required maxLength="254" value={email} onChange={(event) => setEmail(event.target.value)} />
          </label>
          {method === "password" ? (
            <>
              <label>Password
                <input type="password" autoComplete={creatingAccount ? "new-password" : "current-password"} required minLength="6" maxLength="128" value={password} onChange={(event) => setPassword(event.target.value)} />
              </label>
              <button className="button button-dark" type="submit" disabled={!configured || loading}>
                {creatingAccount ? "Create account" : "Sign in"}
              </button>
              <button className="text-button" type="button" onClick={() => { setCreatingAccount(!creatingAccount); setError(""); setMessage(""); }}>
                {creatingAccount ? "Already have an account? Sign in" : "New to ReFound? Create an account"}
              </button>
            </>
          ) : (
            <>
              <p className="privacy-note">We’ll email you a secure sign-in link. Open it on this device; if asked, enter the same email address.</p>
              <button className="button button-dark" type="submit" disabled={!configured || loading}>Send sign-in link</button>
            </>
          )}
        </form>
      </section>
    </main>
  );
}

function EmailLinkCompletePage() {
  const { configured } = useAuth();
  const location = useLocation();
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
  const callbackParams = new URLSearchParams(location.search);
  let nextPath = callbackParams.get("next");
  if (!nextPath && callbackParams.get("continueUrl")) {
    try {
      nextPath = new URL(callbackParams.get("continueUrl")).searchParams.get("next");
    } catch {
      nextPath = null;
    }
  }
  const destination = authDestination(nextPath);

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
          <input type="email" autoComplete="email" required maxLength="254" value={email} onChange={(event) => setEmail(event.target.value)} />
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
  if (!user) return <Navigate to="/sign-in" replace state={{ from: location }} />;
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

function ItemCard({ item, onClaim }) {
  const [chatError, setChatError] = useState("");
  const [chatStarted, setChatStarted] = useState("");
  const [conversationId, setConversationId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [chatMessage, setChatMessage] = useState("");
  const [reportReason, setReportReason] = useState("");

  async function startChat() {
    setChatError("");
    setChatStarted("");
    try {
      const result = await apiRequest("/chat/conversations", {
        method: "POST",
        body: JSON.stringify({ itemId: item.id }),
      });
      setConversationId(result.conversationId);
      setChatStarted("Private chat opened. Guest access remains in this browser.");
      await loadChat(result.conversationId);
    } catch (requestError) {
      setChatError(requestError.message);
    }
  }

  async function loadChat(id = conversationId) {
    if (!id) return;
    try {
      const result = await apiRequest(`/chat/conversations/${id}/messages`);
      setMessages(result.messages);
      setChatError("");
    } catch (requestError) {
      setChatError(requestError.message);
    }
  }

  async function sendChat(event) {
    event.preventDefault();
    if (!conversationId || !chatMessage.trim()) return;
    try {
      await apiRequest(`/chat/conversations/${conversationId}/messages`, {
        method: "POST",
        body: JSON.stringify({ message: chatMessage }),
      });
      setChatMessage("");
      await loadChat();
    } catch (requestError) {
      setChatError(requestError.message);
    }
  }

  async function reportChat() {
    if (!conversationId || !reportReason.trim()) {
      setChatError("Enter a reason to report this chat.");
      return;
    }
    try {
      await apiRequest(`/chat/conversations/${conversationId}/report`, {
        method: "POST",
        body: JSON.stringify({ reason: reportReason }),
      });
      setChatStarted("Chat reported for staff review.");
      setChatError("");
    } catch (requestError) {
      setChatError(requestError.message);
    }
  }

  async function blockChat() {
    if (!conversationId) return;
    try {
      await apiRequest(`/chat/conversations/${conversationId}/block`, { method: "POST" });
      setChatStarted("This chat was blocked.");
      setChatError("");
    } catch (requestError) {
      setChatError(requestError.message);
    }
  }


  return (
    <article className="item-card">
      <div className="item-card-top">
        <span className={`item-type ${item.type}`}>{item.type}</span>
        <span className="item-category">{item.category}</span>
      </div>
      <span className={`status-badge ${item.status}`}>{itemStatusLabels[item.status] || item.status}</span>
      <ItemPhoto item={item} />
      <h2>{item.title}</h2>
      <p className="item-description">{item.description}</p>
      <div className="item-meta">
        <span>⌖ {item.location}</span>
        <span>{new Date(item.event_date).toLocaleDateString()}</span>
      </div>
      {item.public_name || item.public_contact ? (
        <p className="public-contact-note">
          <b>Public contact:</b> {item.public_name ? `${item.public_name} · ` : ""}{item.public_contact || "Nickname only"}
        </p>
      ) : null}
      {item.public_name || item.public_contact ? <small>Visible to anyone who can view this listing.</small> : null}
      <div className="item-footer">
        <div className="item-actions">
          <button className="button button-light" type="button" onClick={startChat}>Chat privately</button>
          {item.type === "found" ? (
            <button className="button button-dark" type="button" disabled={item.status === "approved_for_pickup"} onClick={() => onClaim(item)}>
              {item.status === "approved_for_pickup" ? "Pickup approved" : "This could be mine"}
            </button>
          ) : (
            <Link className="button button-dark" to="/report?type=found">I Found This Item</Link>
          )}
        </div>
        <p className="chat-note">Guest chat access may be lost if browser data is cleared or you change devices. Do not share sensitive personal details.</p>
        {conversationId ? (
          <div className="claim-form">
            <button className="button button-light" type="button" onClick={() => loadChat()}>Refresh messages</button>
            {messages.map((message) => <p key={message.id}><b>{message.sender_kind}:</b> {message.message}</p>)}
            <form onSubmit={sendChat}>
              <label>Message<textarea value={chatMessage} onChange={(event) => setChatMessage(event.target.value)} rows="2" maxLength="2000" /></label>
              <button className="button button-dark" type="submit">Send</button>
            </form>
            <label>Report reason<input value={reportReason} onChange={(event) => setReportReason(event.target.value)} maxLength="1000" /></label>
            <div className="claim-actions">
              <button className="button button-light" type="button" onClick={reportChat}>Report chat</button>
              <button className="button button-light" type="button" onClick={blockChat}>Block participant</button>
            </div>
          </div>
        ) : null}
        <ErrorMessage>{chatError}</ErrorMessage>
        <SuccessMessage>{chatStarted}</SuccessMessage>
      </div>
    </article>
  );
}

function ClaimForm({ item, onClose }) {
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [toastMessage, setToastMessage] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const onKey = (event) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
    };
  }, [onClose]);

  async function submitClaim(event) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    setError("");
    setSuccess("");
    setSaving(true);
    try {
      await apiRequest(`/items/${item.id}/claims`, {
        method: "POST",
        body: JSON.stringify({
          claimantName: form.get("claimantName"),
          claimantEmail: form.get("claimantEmail"),
          message: form.get("message"),
        }),
      });
      setSuccess("Your claim was sent privately to campus staff for review.");
      setToastMessage("Your claim was recorded successfully.");
      formElement.reset();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <form className="claim-form modal-panel" role="dialog" aria-modal="true" aria-label={`Claim ${item.title}`} onSubmit={submitClaim}>
        <div className="form-section-heading">
          <div><b>Send a claim for {item.title}</b><span>Your claim is reviewed privately by campus staff.</span></div>
          <button className="icon-button" type="button" onClick={onClose} aria-label="Close claim form">×</button>
        </div>
        <label>Your name<input name="claimantName" required maxLength="100" autoFocus /></label>
        <label>Email address<input name="claimantEmail" type="email" required maxLength="254" /></label>
        <label>How can you identify this item?<textarea name="message" rows="3" required maxLength="2000" /></label>
        <ErrorMessage>{error}</ErrorMessage>
        <SuccessMessage>{success}</SuccessMessage>
        <button className="button button-dark" type="submit" disabled={saving}>{saving ? "Sending…" : "Send claim"}</button>
      </form>
      </div>
      <SuccessToast message={toastMessage} onClose={setToastMessage} />
    </>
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
  const [claimingItem, setClaimingItem] = useState(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    const search = new URLSearchParams();
    if (query) search.set("q", query);
    apiRequest(`/items?${search}`)
      .then(({ items: results }) => active && setItems(results))
      .catch((requestError) => active && setError(requestError.message))
      .finally(() => active && setLoading(false));
    return () => { active = false; };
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
      <PageIntro label="Browse reports" description="Use the search bar at the top, then switch tabs to see lost or found items. Reporter contact details are private.">
        Browse lost<br />and found items
      </PageIntro>

      <ItemTabs value={type} onChange={(next) => setParam("type", next)} counts={counts} panelId="items-panel" />

      <div className="filter-row">
        <div className="chip-row" role="group" aria-label="Filter by category">
          {["all", ...categories].map((name) => (
            <button key={name} type="button" className={`chip${category === name ? " active" : ""}`} aria-pressed={category === name} onClick={() => setParam("category", name)}>
              {name === "all" ? "All categories" : name}
            </button>
          ))}
        </div>
        <label className="sort-field">
          <span>Sort</span>
          <select value={sort} onChange={(event) => setSort(event.target.value)}>
            <option value="newest">Newest first</option>
            <option value="oldest">Oldest first</option>
          </select>
        </label>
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
          {visible.map((item) => <ItemCard key={item.id} item={item} onClaim={setClaimingItem} />)}
        </div>
      </div>
      {claimingItem ? <ClaimForm item={claimingItem} onClose={() => setClaimingItem(null)} /> : null}
    </main>
  );
}

function ReportPage() {
  const [searchParams] = useSearchParams();
  const [type, setType] = useState(() => searchParams.get("type") === "found" ? "found" : "lost");
  const [photo, setPhoto] = useState(null);
  const [photoPreview, setPhotoPreview] = useState("");
  const [photoError, setPhotoError] = useState("");
  const [error, setError] = useState("");
  const [created, setCreated] = useState(null);
  const [toastMessage, setToastMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  const cameraRequest = useRef(0);
  const photoInput = useRef(null);
  const videoElement = useRef(null);
  const cameraStream = useRef(null);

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

  async function submitReport(event) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    if (photo) form.set("photo", photo);
    else form.delete("photo");
    form.set("type", type);
    closeCamera();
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
      formElement.reset();
      setPhoto(null);
      setPhotoError("");
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <main className="feature-page page-width">
      <PageIntro label="Create a report" description="Add item details and private contact information.">
        Report a Lost<br />or Found Item
      </PageIntro>
      <form className="feature-form report-form" onSubmit={submitReport}>
        <div className="form-grid">
          <fieldset className="form-wide report-type-picker">
            <legend>What are you reporting?</legend>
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
              <div className="camera-panel">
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
          <label>Your name<input name="contactName" required maxLength="100" /></label>
          <label>Your email<input name="contactEmail" type="email" required maxLength="254" /></label>
          <label className="form-wide">Public display name <span className="optional-label">(optional)</span><input name="publicName" maxLength="100" placeholder="A nickname; do not use sensitive details" /></label>
          <label className="form-wide">Public contact method <span className="optional-label">(optional)</span><input name="publicContact" maxLength="254" placeholder="For example, a public username or campus contact" /></label>
        </div>
        <p className="privacy-note">The first name and email above are private. Public display name/contact information is visible to anyone who can view this listing. If it is empty, visitors can use private item chat.</p>
        <ErrorMessage>{error}</ErrorMessage>
        <button className="button button-dark" type="submit" disabled={saving}>{saving ? "Publishing…" : "Publish Report"} <ArrowIcon /></button>
      </form>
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

function ManagedReport({ report, onChange }) {
  const { item, claims } = report;

  return (
    <article className="managed-card">
      <div className="managed-heading">
        <div>
          <span className={`item-type ${item.type}`}>{item.type}</span>
          <h2>{item.title}</h2><p>{item.category} · {item.location} · {itemStatusLabels[item.status] || item.status}</p>
        </div>
      </div>
      {item.storage_location ? <p className="private-contact">Stored at: {item.storage_location}</p> : null}
      <ItemPhoto item={item} />
      <p className="private-contact">Your contact: <a href={`mailto:${item.contact_email}`}>{item.contact_email}</a></p>
      <h3>Claims ({claims.length})</h3>
      {!claims.length ? <p className="empty-inline">No claims yet.</p> : null}
      <div className="claim-list">
        {claims.map((claim) => (
          <div className="claim-card" key={claim.id}>
            <div className="claim-details">
              <b>{claim.claimant_name}<span className={`claim-status ${claim.status}`}>{claim.status}</span></b>
              <a href={`mailto:${claim.claimant_email}`}>{claim.claimant_email}</a>
              <p>{claim.message}</p>
            </div>
          </div>
        ))}
      </div>
    </article>
  );
}

function ManagePage() {
  const { user, loading: authLoading } = useAuth();
  const [reports, setReports] = useState([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    if (authLoading) return () => { active = false; };

    async function loadReports() {
      setLoading(true);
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
      }
    }
    loadReports();
    return () => { active = false; };
  }, [authLoading, user]);

  return (
    <main className="feature-page page-width">
      <PageIntro label="Manage reports" description="View reports and claims. Campus staff handle verification, claim decisions, and item status.">Your Reports</PageIntro>
      <p className="privacy-note">Sign in to see reports created with your account. Older reports may still be available in the browser where they were created.</p>
      <ErrorMessage>{error}</ErrorMessage>
      {loading ? <p className="empty-state">Loading your reports…</p> : null}
      {!loading && !reports.length ? (
        <div className="empty-state">
          <b>{user ? "No reports found for this account." : "Sign in to see your reports."}</b>
          <span>Signed-in account reports are available across your devices.</span>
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
      <PageIntro label="Campus staff" description="Sign in to receive, verify, and manage found items and claims.">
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

function StaffItemCard({ item, busy, onAction }) {
  const [storageLocation, setStorageLocation] = useState(item.storage_location || "");
  const pendingClaims = item.claims.filter((claim) => claim.status === "pending");

  return (
    <article className="managed-card staff-item-card">
      <div className="managed-heading">
        <div>
          <span className={`item-type ${item.type}`}>{item.type}</span>
          <span className={`status-badge ${item.status}`}>{itemStatusLabels[item.status] || item.status}</span>
          <h2>{item.title}</h2>
          <p>{item.category} · {item.location} · {new Date(item.event_date).toLocaleDateString()}</p>
        </div>
      </div>
      <p>{item.description}</p>
      <ItemPhoto item={item} />
      <p className="private-contact">Reporter: {item.contact_name} · <a href={`mailto:${item.contact_email}`}>{item.contact_email}</a></p>
      {item.storage_location ? <p className="private-contact">Storage: {item.storage_location}</p> : null}
      {item.status === "with_finder" && item.type === "found" ? (
        <form className="staff-action-row" onSubmit={(event) => {
          event.preventDefault();
          onAction(item.id, "receive", { storageLocation });
        }}>
          <label>Storage location<input value={storageLocation} onChange={(event) => setStorageLocation(event.target.value)} required maxLength="160" placeholder="Office, cabinet, or room" /></label>
          <button className="button button-dark" type="submit" disabled={busy}>Receive item</button>
        </form>
      ) : null}
      {item.status === "received_by_staff" ? (
        <button className="button button-dark" type="button" disabled={busy} onClick={() => onAction(item.id, "verify")}>Verify item details</button>
      ) : null}
      {(item.status === "verified" || item.status === "awaiting_claim_review") && pendingClaims.length ? (
        <div className="staff-action-row">
          <p>Verify claim details before approving. Approval enables pickup.</p>
        </div>
      ) : null}
      {item.status === "approved_for_pickup" ? (
        <button className="button button-dark" type="button" disabled={busy} onClick={() => onAction(item.id, "resolve")}>Mark returned / resolved</button>
      ) : null}
      {item.status === "resolved" ? (
        <button className="button button-light" type="button" disabled={busy} onClick={() => onAction(item.id, "reopen")}>Reopen case</button>
      ) : null}
      <h3>Claims ({item.claims.length})</h3>
      {!item.claims.length ? <p className="empty-inline">No claims yet.</p> : null}
      <div className="claim-list">
        {item.claims.map((claim) => (
          <div className="claim-card" key={claim.id}>
            <div className="claim-details">
              <b>{claim.claimant_name}<span className={`claim-status ${claim.status}`}>{claim.status}</span></b>
              <a href={`mailto:${claim.claimant_email}`}>{claim.claimant_email}</a>
              <p>{claim.message}</p>
            </div>
            {claim.status === "pending" && (
              ["verified", "awaiting_claim_review"].includes(item.status) ||
              (item.type === "lost" && item.status === "lost_reported")
            ) ? (
              <div className="claim-actions">
                <button className="button button-light" type="button" disabled={busy} onClick={() => onAction(item.id, "claim", { claimId: claim.id, status: "declined" })}>Reject</button>
                {item.type === "found" ? (
                  <button className="button button-dark" type="button" disabled={busy} onClick={() => onAction(item.id, "claim", { claimId: claim.id, status: "approved" })}>Approve for pickup</button>
                ) : null}
              </div>
            ) : null}
          </div>
        ))}
      </div>
    </article>
  );
}

function StaffDashboardPage() {
  const navigate = useNavigate();
  const [token, setToken] = useState(() => sessionStorage.getItem(staffTokenKey) || "");
  const [username, setUsername] = useState("");
  const [status, setStatus] = useState("active");
  const [items, setItems] = useState([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [busyItem, setBusyItem] = useState(null);

  useEffect(() => {
    let active = true;
    async function loadDashboard() {
      if (!token) {
        navigate("/staff/login", { replace: true });
        return;
      }
      try {
        const session = await staffRequest("/staff/auth/session", token);
        const result = await staffRequest(`/staff/items?status=${encodeURIComponent(status)}`, token);
        if (active) {
          setUsername(session.username);
          setItems(result.items);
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
      }
    }
    setLoading(true);
    loadDashboard();
    return () => { active = false; };
  }, [token, status, navigate]);

  async function performAction(itemId, action, body = {}) {
    setBusyItem(itemId);
    setError("");
    const endpoint = action === "claim"
      ? `/staff/items/${itemId}/claims/${body.claimId}`
      : `/staff/items/${itemId}/${action}`;
    try {
      await staffRequest(endpoint, token, {
        method: "PATCH",
        ...(action === "receive" || action === "claim" ? { body: JSON.stringify(action === "receive" ? body : { status: body.status }) } : {}),
      });
      const result = await staffRequest(`/staff/items?status=${encodeURIComponent(status)}`, token);
      setItems(result.items);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusyItem(null);
    }
  }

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

  return (
    <main className="feature-page page-width">
      <PageIntro label="Staff operations" description="Receive found items, verify details, and review claims before approving pickup.">
        Staff dashboard
      </PageIntro>
      <div className="staff-dashboard-toolbar">
        <span>Signed in as {username || "staff"}</span>
        <label>Filter by status
          <select value={status} onChange={(event) => setStatus(event.target.value)}>
            <option value="active">All active</option>
            {Object.entries(itemStatusLabels).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
            <option value="all">All reports</option>
          </select>
        </label>
        <button className="button button-light" type="button" onClick={logout}>Sign out</button>
      </div>
      <ErrorMessage>{error}</ErrorMessage>
      {loading ? <p className="empty-state">Loading reports…</p> : null}
      {!loading && !items.length ? <div className="empty-state"><b>No reports in this view.</b></div> : null}
      <div className="managed-list">
        {items.map((item) => (
          <StaffItemCard key={item.id} item={item} busy={busyItem === item.id} onAction={performAction} />
        ))}
      </div>
    </main>
  );
}

function ScrollButtons() {
  const [canUp, setCanUp] = useState(false);
  const [canDown, setCanDown] = useState(false);

  useEffect(() => {
    function update() {
      const { scrollY, innerHeight } = window;
      const max = document.documentElement.scrollHeight - innerHeight;
      setCanUp(scrollY > 120);
      setCanDown(max > 120 && scrollY < max - 120);
    }
    update();
    window.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    const observer = new ResizeObserver(update);
    observer.observe(document.body);
    return () => {
      window.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
      observer.disconnect();
    };
  }, []);

  const scrollTo = (top) => window.scrollTo({ top, behavior: "smooth" });

  return (
    <div className="scroll-buttons" aria-label="Page scroll controls">
      <button className="scroll-button" type="button" disabled={!canUp} onClick={() => scrollTo(0)} aria-label="Scroll to top">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 15 6-6 6 6" /></svg>
      </button>
      <button className="scroll-button" type="button" disabled={!canDown} onClick={() => scrollTo(document.documentElement.scrollHeight)} aria-label="Scroll to bottom">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
      </button>
    </div>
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
  return (
    <>
      <Header />
      <Routes>
        <Route path="/" element={<HomePage />} />
        <Route path="/browse" element={<BrowsePage />} />
        <Route path="/report" element={<RequireFirebaseSignIn><ReportPage /></RequireFirebaseSignIn>} />
        <Route path="/manage" element={<ManagePage />} />
        <Route path="/sign-in" element={<SignInPage />} />
        <Route path="/auth/complete" element={<EmailLinkCompletePage />} />
        <Route path="/staff/login" element={<StaffLoginPage />} />
        <Route path="/staff" element={<StaffDashboardPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
      <Footer />
      <ScrollButtons />
    </>
  );
}