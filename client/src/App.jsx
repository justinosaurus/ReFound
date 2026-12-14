import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link, Navigate, NavLink, Route, Routes, useLocation, useNavigate, useSearchParams } from "react-router-dom";

import { localAuthorizationHeader, useAuth } from "./auth/AuthContext.jsx";
import "./features.css";

const apiUrl = (import.meta.env.VITE_API_URL || "/api").replace(/\/$/, "");
const managedItemsKey = "refound-managed-items";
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
  lost_reported: "Lost, reported",
  with_finder: "With finder",
  received_by_staff: "Received by staff",
  verified: "Verified",
  awaiting_claim_review: "Awaiting claim review",
  approved_for_pickup: "Approved for pickup",
};

function ModalDialog({
  children,
  id,
  ariaLabel,
  ariaLabelledby,
  ariaDescribedby,
  panelClassName = "",
  backdropClassName = "",
  onDismiss,
}) {
  const panelRef = useRef(null);
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;

  useEffect(() => {
    const trigger = document.activeElement;
    const appRoot = document.getElementById("root");
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    if (appRoot) appRoot.inert = true;

    const focusableSelector = [
      "a[href]",
      "button:not([disabled])",
      "input:not([disabled])",
      "select:not([disabled])",
      "textarea:not([disabled])",
      '[tabindex]:not([tabindex="-1"])',
    ].join(",");

    function handleKeyDown(event) {
      if (event.key === "Escape") {
        event.preventDefault();
        dismissRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const focusable = [...(panelRef.current?.querySelectorAll(focusableSelector) || [])]
        .filter((element) => !element.hasAttribute("hidden") && element.offsetParent !== null);
      if (!focusable.length) {
        event.preventDefault();
        panelRef.current?.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener("keydown", handleKeyDown);
    const focusTarget = panelRef.current?.querySelector("[data-autofocus], [autofocus]") || panelRef.current?.querySelector(focusableSelector) || panelRef.current;
    focusTarget?.focus();

    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = previousOverflow;
      if (appRoot) appRoot.inert = false;
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
    };
  }, [ariaLabelledby]);

  return createPortal(
    <div
      className={`modal-backdrop ${backdropClassName}`.trim()}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onDismiss();
      }}
    >
      <section
        ref={panelRef}
        id={id}
        className={`modal-panel ${panelClassName}`.trim()}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledby}
        aria-describedby={ariaDescribedby}
        tabIndex="-1"
      >
        {children}
      </section>
    </div>,
    document.body,
  );
}

function todayDate() {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

async function apiRequest(path, options = {}) {
  const response = await fetch(`${apiUrl}${path}`, {
    ...options,
    credentials: "include",
    headers: {
      ...(options.body && !(options.body instanceof FormData) ? { "Content-Type": "application/json" } : {}),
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

function guestChatHeaders(managementToken) {
  return managementToken ? { "X-Management-Token": managementToken } : {};
}

// ----- Live chat updates (Server-Sent Events over fetch, so auth headers can be sent) -----
const chatEventListeners = new Set();
let chatEventStream = null;

function chatEventHeaders() {
  let tokens = [];
  try {
    tokens = Object.values(JSON.parse(localStorage.getItem(managedItemsKey) || "{}"))
      .filter((token) => typeof token === "string")
      .slice(0, 20);
  } catch {
    tokens = [];
  }
  return { ...localAuthorizationHeader(), ...(tokens.length ? { "X-Management-Tokens": tokens.join(",") } : {}) };
}

function emitChatEvent(event) {
  chatEventListeners.forEach((listener) => {
    try {
      listener(event);
    } catch {
      // one failing listener must not block the others
    }
  });
}

function stopChatEventStream() {
  if (!chatEventStream) return;
  chatEventStream.stopped = true;
  chatEventStream.controller.abort();
  chatEventStream = null;
}

function startChatEventStream() {
  if (chatEventStream || !chatEventListeners.size || document.visibilityState !== "visible") return;
  const headers = chatEventHeaders();
  const stream = { stopped: false, controller: new AbortController(), signature: JSON.stringify(headers) };
  chatEventStream = stream;
  (async () => {
    let delay = 1000;
    while (!stream.stopped) {
      try {
        const response = await fetch(`${apiUrl}/chat/events`, {
          credentials: "include",
          headers: { Accept: "text/event-stream", ...headers },
          signal: stream.controller.signal,
        });
        if (!response.ok || !response.body) throw new Error("Live updates are unavailable.");
        delay = 1000;
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split("\n\n");
          buffer = frames.pop();
          for (const frame of frames) {
            const line = frame.split("\n").find((entry) => entry.startsWith("data:"));
            if (!line) continue;
            try {
              emitChatEvent(JSON.parse(line.slice(5)));
            } catch {
              // ignore malformed frames
            }
          }
        }
      } catch {
        if (stream.stopped) return;
      }
      if (stream.stopped) return;
      // Reconnect with backoff; regular polling keeps the page fresh meanwhile.
      await new Promise((resolve) => window.setTimeout(resolve, delay));
      delay = Math.min(delay * 2, 15000);
    }
  })();
}

function refreshChatEventIdentity() {
  if (chatEventStream && chatEventStream.signature !== JSON.stringify(chatEventHeaders())) {
    stopChatEventStream();
    startChatEventStream();
  }
}

function subscribeToChatEvents(listener) {
  chatEventListeners.add(listener);
  refreshChatEventIdentity();
  startChatEventStream();
  return () => {
    chatEventListeners.delete(listener);
    if (!chatEventListeners.size) stopChatEventStream();
  };
}

if (typeof document !== "undefined") {
  // Hidden tabs release their connection; returning to the tab reconnects and refreshes at once.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") startChatEventStream();
    else stopChatEventStream();
  });
}

function subscribeToVisibleInterval(callback, intervalMs, { live = false } = {}) {
  let active = true;
  let refreshing = false;
  let pending = false;
  async function refresh(fromEvent = false) {
    if (!active || document.visibilityState !== "visible") return;
    if (refreshing) {
      // A live update that lands mid-refresh must not be lost: run once more afterwards.
      if (fromEvent) pending = true;
      return;
    }
    refreshing = true;
    try {
      await callback();
    } finally {
      refreshing = false;
    }
    if (pending && active) {
      pending = false;
      refresh(true);
    }
  }
  const intervalId = window.setInterval(() => {
    if (live) refreshChatEventIdentity();
    refresh();
  }, intervalMs);
  const onVisible = () => { refresh(); };
  document.addEventListener("visibilitychange", onVisible);
  const stopLive = live ? subscribeToChatEvents(() => { refresh(true); }) : null;
  return () => {
    active = false;
    window.clearInterval(intervalId);
    document.removeEventListener("visibilitychange", onVisible);
    if (stopLive) stopLive();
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

function formatEventDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Not provided";
  const label = date.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
  const days = Math.floor((Date.now() - date.getTime()) / 86400000);
  if (days < 0) return label;
  if (days === 0) return `${label} · today`;
  if (days === 1) return `${label} · yesterday`;
  if (days <= 30) return `${label} · ${days} days ago`;
  return label;
}

function ItemDetails({ item }) {
  return (
    <div className="item-meta">
      <span><b>Location</b>{item.location}</span>
      <span><b>Date</b>{formatEventDate(item.event_date)}</span>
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

function UiIcon({ name }) {
  const paths = {
    browse: <><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></>,
    report: <><path d="M12 5v14M5 12h14" /><circle cx="12" cy="12" r="9" /></>,
    manage: <><path d="M7 3h10v18H7z" /><path d="M10 7h4M10 11h4M10 15h2" /></>,
    chats: <><path d="M21 15a4 4 0 0 1-4 4H8l-5 3V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4Z" /><path d="M8 10h8M8 14h5" /></>,
    edit: <><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4Z" /></>,
    check: <path d="m5 12 4 4L19 6" />,
    remove: <><path d="M4 7h16M9 7V4h6v3M7 7l1 14h8l1-14M10 11v6M14 11v6" /></>,
    flag: <><path d="M5 21V4" /><path d="M5 5h11l-2 4 2 4H5" /></>,
    block: <><circle cx="12" cy="12" r="9" /><path d="m5.6 5.6 12.8 12.8" /></>,
    hide: <><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /><path d="m3 3 18 18" /></>,
    undo: <><path d="M9 7 4 12l5 5" /><path d="M4 12h9a6 6 0 0 1 6 6" /></>,
    close: <><path d="m6 6 12 12M18 6 6 18" /></>,
    back: <path d="m15 18-6-6 6-6" />,
    chat: <><path d="M21 15a4 4 0 0 1-4 4H8l-5 3V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4Z" /><path d="M8 11h8M8 15h5" /></>,
    plus: <path d="M12 5v14M5 12h14" />,
    shield: <path d="M12 3 4 7v5c0 5 3.5 8.5 8 10 4.5-1.5 8-5 8-10V7l-8-4Z" />,
    expand: <><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" /></>,
    alert: <><circle cx="12" cy="12" r="9" /><path d="M12 8v4M12 16h.01" /></>,
  };

  return (
    <svg className="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[name]}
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
      ["type", "category", "sort"].forEach((key) => { if (params.get(key)) next.set(key, params.get(key)); });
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
      <button className="button button-gold icon-button header-search-button" type="submit" aria-label="Search" title="Search"><UiIcon name="browse" /></button>
    </form>
  );
}

function useUnreadChatCount() {
  const [unreadChatCount, setUnreadChatCount] = useState(0);
  const [chatNotification, setChatNotification] = useState(null);
  const previousUnreadChatCount = useRef(null);

  useEffect(() => {
    let active = true;
    let refreshing = false;
    async function loadChatNotifications() {
      if (refreshing) return;
      refreshing = true;
      try {
        const result = await apiRequest("/chat/conversations", { headers: guestChatHeaders() });
        const saved = JSON.parse(localStorage.getItem(managedItemsKey) || "{}");
        const legacyResults = await Promise.all(Object.entries(saved).map(async ([, managementToken]) => {
          try {
            const legacy = await apiRequest("/chat/conversations", {
              headers: guestChatHeaders(managementToken),
            });
            return legacy.conversations;
          } catch {
            return [];
          }
        }));
        const conversations = [...result.conversations, ...legacyResults.flat()];
        const unreadCount = conversations.reduce((total, conversation) => total + Number(conversation.unread_count || 0), 0);
        if (!active) return;
        if (previousUnreadChatCount.current !== null && unreadCount > previousUnreadChatCount.current) {
          const unreadConversation = conversations.find((conversation) => Number(conversation.unread_count) > 0);
          if (unreadConversation) setChatNotification({ conversation: unreadConversation, addedCount: unreadCount - previousUnreadChatCount.current });
        } else if (previousUnreadChatCount.current === null && unreadCount > 0) {
          const unreadConversation = conversations.find((conversation) => Number(conversation.unread_count) > 0);
          if (unreadConversation) setChatNotification({ conversation: unreadConversation, addedCount: unreadCount });
        }
        previousUnreadChatCount.current = unreadCount;
        setUnreadChatCount(unreadCount);
      } catch {
        // The chats page surfaces API errors; notification polling retries on the next interval.
      } finally {
        refreshing = false;
      }
    }
    loadChatNotifications();
    const stopRefreshing = subscribeToVisibleInterval(loadChatNotifications, 10000, { live: true });
    return () => {
      active = false;
      stopRefreshing();
    };
  }, []);

  useEffect(() => {
    if (!chatNotification) return undefined;
    const timer = window.setTimeout(() => setChatNotification(null), 5000);
    return () => window.clearTimeout(timer);
  }, [chatNotification]);

  return { unreadChatCount, chatNotification, dismissChatNotification: () => setChatNotification(null) };
}

function Header({ unreadChatCount, chatNotification, dismissChatNotification }) {
  const { user, signOut } = useAuth();
  const [authError, setAuthError] = useState("");
  const [accountOpen, setAccountOpen] = useState(false);

  async function handleSignOut() {
    setAuthError("");
    try {
      await signOut();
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
          <NavLink to="/browse"><UiIcon name="browse" /><span>Browse</span></NavLink>
          <NavLink to="/report"><UiIcon name="report" /><span>Report</span></NavLink>
          <NavLink to="/manage"><UiIcon name="manage" /><span>My Reports</span></NavLink>
          <NavLink to="/chats">
            <UiIcon name="chats" />
            <span className="chat-nav-label">Chats{unreadChatCount ? <span className="chat-unread-badge" aria-label={`${unreadChatCount} unread chat messages`}>{unreadChatCount > 99 ? "99+" : unreadChatCount}</span> : null}</span>
          </NavLink>
        </nav>
        <div className="header-auth">
          {user
            ? (
              <button className="account-trigger account-pill" type="button" aria-label="Open account menu" aria-expanded={accountOpen} aria-controls="account-drawer" onClick={() => setAccountOpen(!accountOpen)}>
                <AccountIcon />
                <span className="account-pill-name">{user.username}</span>
                {user.role === "staff" ? <span className="account-role-dot" aria-label="Staff" title="Staff" /> : null}
              </button>
            )
            : <Link className="header-auth-button" to="/sign-in">Sign in</Link>}
        </div>
        <Link className="nav-cta" to="/report?type=lost">Report an Item <ArrowIcon /></Link>
      </div>
      {user && accountOpen ? (
        <ModalDialog
          id="account-drawer"
          ariaLabel="Account menu"
          panelClassName="account-drawer"
          backdropClassName="account-modal-backdrop"
          onDismiss={() => setAccountOpen(false)}
        >
          <div className="account-drawer-heading">
            <h2>Account</h2>
            <button className="account-close" type="button" aria-label="Close account menu" title="Close" onClick={() => setAccountOpen(false)}><UiIcon name="close" /></button>
          </div>
          <div className="account-summary">
            <AccountIcon />
            <div>
              <b>{user.username}</b>
              <span>{user.email || "Staff account"}</span>
            </div>
          </div>
          {user.role === "staff" ? <Link className="button button-light account-sign-out" to="/staff">Moderation dashboard</Link> : null}
          <button className="button button-dark account-sign-out" type="button" onClick={handleSignOut}>Sign out</button>
        </ModalDialog>
      ) : null}
      {authError ? <p className="form-message error-message page-width" role="alert">{authError}</p> : null}
      {chatNotification ? (
        <div className="success-toast chat-notification-toast" role="status" aria-live="polite">
          <span className="success-toast-icon" aria-hidden="true">💬</span>
          <Link className="chat-notification-link" to={`/chats?conversation=${encodeURIComponent(chatNotification.conversation.id)}`} onClick={dismissChatNotification}>
            <b>{chatNotification.conversation.last_message_sender || chatNotification.conversation.participant_name}</b>
            <span>{chatNotification.conversation.last_message || (chatNotification.conversation.last_message_photo ? "Shared a photo" : `${chatNotification.addedCount} new ${chatNotification.addedCount === 1 ? "message" : "messages"}`)}</span>
          </Link>
          <button className="success-toast-close" type="button" aria-label="Dismiss chat notification" onClick={dismissChatNotification}>×</button>
        </div>
      ) : null}
    </header>
  );
}

function MobileBottomNav({ unreadChatCount }) {
  const { user } = useAuth();
  return (
    <nav className="mobile-bottom-nav" aria-label="Mobile navigation">
      <NavLink to="/browse" className={({ isActive }) => `mobile-nav-item${isActive ? " active" : ""}`}>
        <span className="mobile-nav-pill"><UiIcon name="browse" /></span>
        <span>Browse</span>
      </NavLink>
      <NavLink to="/report" className={({ isActive }) => `mobile-nav-item${isActive ? " active" : ""}`}>
        <span className="mobile-nav-pill"><UiIcon name="report" /></span>
        <span>Report</span>
      </NavLink>
      <NavLink to="/manage" className={({ isActive }) => `mobile-nav-item${isActive ? " active" : ""}`}>
        <span className="mobile-nav-pill"><UiIcon name="manage" /></span>
        <span>My Reports</span>
      </NavLink>
      <NavLink to="/chats" className={({ isActive }) => `mobile-nav-item${isActive ? " active" : ""}`}>
        <span className="mobile-nav-pill">
          <UiIcon name="chats" />
          {unreadChatCount ? <span className="mobile-nav-badge" aria-label={`${unreadChatCount} unread chat messages`}>{unreadChatCount > 99 ? "99+" : unreadChatCount}</span> : null}
        </span>
        <span>Chats</span>
      </NavLink>
      {user?.role === "staff" ? (
        <NavLink to="/staff" className={({ isActive }) => `mobile-nav-item${isActive ? " active" : ""}`}>
          <span className="mobile-nav-pill"><UiIcon name="shield" /></span>
          <span>Staff</span>
        </NavLink>
      ) : null}
    </nav>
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
  const highlightedReportId = params.get("report");
  const [error, setError] = useState("");
  const [tab, setTab] = useState("all");
  const ownedIds = useOwnedItemIds();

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

  const othersItems = items.filter((item) => !ownedIds.has(String(item.id)));
  const counts = countByType(othersItems);
  const shown = othersItems.filter((item) => tab === "all" || item.type === tab).slice(0, 6);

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

function RegistrationProfileFields({ firstName, lastName, onFirstNameChange, onLastNameChange }) {
  return (
    <>
      <label>First name
        <input autoComplete="given-name" placeholder="First name" required maxLength="80" value={firstName} onChange={(event) => onFirstNameChange(event.target.value)} />
      </label>
      <label>Last name
        <input autoComplete="family-name" placeholder="Last name" required maxLength="80" value={lastName} onChange={(event) => onLastNameChange(event.target.value)} />
      </label>
    </>
  );
}

function ModerationAccountDetails({ profile, label }) {
  return (
    <section className="moderation-account-details">
      <b>{label}</b>
      {profile ? (
        <>
          <span>Name: {[profile.firstName, profile.lastName].filter(Boolean).join(" ") || "Not provided"}</span>
          <span>Email: {profile.email || "Not available"}</span>
        </>
      ) : <span>No linked account profile.</span>}
    </section>
  );
}

function MailIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="m3 7 9 6 9-6" />
    </svg>
  );
}

function VerifyEmailScreen({ email, identifier, password, mode, sent, onBack }) {
  const { login, resendVerification } = useAuth();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState(
    mode === "registered" && !sent ? "We couldn’t send the email automatically. Use “Resend email” below." : "",
  );
  const [checking, setChecking] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [stopped, setStopped] = useState(false);
  const busy = useRef(false);
  const active = useRef(true);
  const startedAt = useRef(Date.now());
  const checkRef = useRef(null);

  // Tries to sign in. Once the email is verified this succeeds, the session is created, and the
  // page redirects. The password only lives in this component's memory and is never stored.
  async function check(manual) {
    if (busy.current || (stopped && !manual)) return;
    busy.current = true;
    if (manual) {
      setChecking(true);
      setError("");
    }
    try {
      await login(identifier, password);
    } catch (checkError) {
      if (!active.current) return;
      if (checkError.code === "email_not_verified") {
        if (manual) setNotice("Not verified yet. Open the link in your email, then come back here.");
      } else {
        setError(checkError.message || "Could not check your verification status.");
        setStopped(true);
      }
    } finally {
      busy.current = false;
      if (active.current) setChecking(false);
    }
  }
  checkRef.current = check;

  useEffect(() => {
    active.current = true;
    function tick() {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - startedAt.current > 20 * 60 * 1000) return;
      checkRef.current(false);
    }
    const interval = setInterval(tick, 5000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      active.current = false;
      clearInterval(interval);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);

  useEffect(() => {
    if (cooldown <= 0) return undefined;
    const timer = setTimeout(() => setCooldown((seconds) => seconds - 1), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);

  async function resend() {
    setError("");
    setNotice("");
    setCooldown(30);
    try {
      const result = await resendVerification(identifier, password);
      if (result.alreadyVerified) {
        setNotice("Your email is already verified. Signing you in…");
        check(true);
      } else {
        setNotice("Verification email sent again. Check your inbox and spam folder.");
      }
    } catch (resendError) {
      setCooldown(0);
      setError(resendError.message || "Could not resend the verification email.");
    }
  }

  return (
    <section className="feature-form auth-status" aria-live="polite">
      <div className="auth-status-icon"><MailIcon /></div>
      <h2>Check your email</h2>
      <p>
        {mode === "registered" ? "We sent a verification link to " : "Your email address isn’t verified yet. We sent a link to "}
        <b>{email}</b>.
      </p>
      <ol className="auth-steps">
        <li>Open the verification email (check your spam folder too).</li>
        <li>Select the verification link.</li>
        <li>Come back to this page. You’ll be signed in automatically.</li>
      </ol>
      {!stopped ? <p className="auth-waiting"><span className="auth-spinner" aria-hidden="true" /> Waiting for verification…</p> : null}
      <ErrorMessage>{error}</ErrorMessage>
      {notice ? <p className="form-message success-message" role="status">{notice}</p> : null}
      <div className="auth-status-actions">
        <button className="button button-dark" type="button" disabled={checking} onClick={() => check(true)}>
          {checking ? "Checking…" : "I’ve verified my email"}
        </button>
        <button className="button button-light" type="button" disabled={cooldown > 0} onClick={resend}>
          {cooldown > 0 ? `Resend email (${cooldown}s)` : "Resend email"}
        </button>
        <button className="text-button" type="button" onClick={onBack}>Back to sign in</button>
      </div>
      <p>Closed this page? Verify your email, then sign in again.</p>
    </section>
  );
}

function SignInPage() {
  const { user, loading, error: stateError, login, register, requestPasswordReset } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [view, setView] = useState("signin"); // signin | register | forgot | forgot-sent | verify
  const [verification, setVerification] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [guestConfirmationOpen, setGuestConfirmationOpen] = useState(false);
  const [identifier, setIdentifier] = useState("");
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState(() => {
    const params = new URLSearchParams(location.search);
    if (params.get("verified")) return "Your email is verified. Sign in to continue.";
    if (params.get("reset")) return "Your password was updated. Sign in with your new password.";
    return "";
  });
  const requestedDestination = location.state?.from;
  const destination = user?.role === "staff"
    ? "/staff"
    : requestedDestination
      ? `${requestedDestination.pathname || "/browse"}${requestedDestination.search || ""}${requestedDestination.hash || ""}`
      : "/browse";

  useEffect(() => {
    if (!loading && user) navigate(destination, { replace: true });
  }, [destination, loading, navigate, user]);

  function switchView(nextView) {
    setView(nextView);
    setConfirmPassword("");
    setError("");
    setNotice("");
  }

  async function submitPassword(event) {
    event.preventDefault();
    setError("");
    setNotice("");
    setSubmitting(true);
    try {
      if (view === "register") {
        if (password !== confirmPassword) {
          setError("Passwords do not match.");
          return;
        }
        const registration = await register({
          username: username.trim(),
          email: email.trim(),
          password,
          firstName: firstName.trim(),
          lastName: lastName.trim(),
        });
        // Registration doesn't sign the user in; they verify their email on a dedicated screen.
        const registeredEmail = registration.email || email.trim();
        setVerification({ email: registeredEmail, identifier: registeredEmail, mode: "registered", sent: registration.verificationEmailSent });
        setConfirmPassword("");
        setView("verify");
        return;
      }
      const authenticatedUser = await login(identifier.trim(), password);
      const returnTo = authenticatedUser.role === "staff"
        ? "/staff"
        : requestedDestination
          ? `${requestedDestination.pathname || "/browse"}${requestedDestination.search || ""}${requestedDestination.hash || ""}`
          : "/browse";
      navigate(returnTo, { replace: true });
    } catch (authError) {
      if (authError.code === "email_not_verified") {
        setVerification({
          email: authError.email || identifier.trim(),
          identifier: identifier.trim(),
          mode: "unverified",
          sent: true,
        });
        setView("verify");
      } else {
        setError(authError.message || "Authentication failed. Please try again.");
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function submitForgotPassword(event) {
    event.preventDefault();
    setError("");
    setSubmitting(true);
    try {
      await requestPasswordReset(identifier.trim());
      setView("forgot-sent");
    } catch (resetError) {
      setError(resetError.message || "Could not send the reset email. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  const registering = view === "register";
  const intro = {
    signin: ["Sign in to ReFound", "Sign in to post reports and manage your listings."],
    register: ["Create your account", "Create an account to post reports and manage your listings. We’ll email you a link to verify your address."],
    forgot: ["Reset your password", "Enter your username or email and we’ll send you a link to choose a new password."],
    "forgot-sent": ["Check your email", "Follow the link we sent to choose a new password."],
    verify: ["Verify your email", "One quick step before you can sign in."],
  }[view];

  return (
    <main className="feature-page page-width">
      <div className="auth-brand-header">
        <img className="auth-brand-logo" src="/zppsu-logo.png" alt="Zamboanga Peninsula Polytechnic State University" />
        <div>
          <b>ReFound</b>
          <span>ZPPSU Campus Lost &amp; Found</span>
        </div>
      </div>
      <PageIntro label="Account" description={intro[1]}>{intro[0]}</PageIntro>

      {view === "verify" && verification ? (
        <VerifyEmailScreen
          email={verification.email}
          identifier={verification.identifier}
          password={password}
          mode={verification.mode}
          sent={verification.sent}
          onBack={() => { setPassword(""); setVerification(null); switchView("signin"); }}
        />
      ) : null}

      {view === "forgot" ? (
        <section className="feature-form auth-form">
          <ErrorMessage>{error}</ErrorMessage>
          <form onSubmit={submitForgotPassword}>
            <label>Username or email address
              <input autoComplete="username" placeholder="Username or email address" required maxLength="254" value={identifier} onChange={(event) => setIdentifier(event.target.value)} />
            </label>
            <button className="button button-dark" type="submit" disabled={submitting}>
              {submitting ? "Sending…" : "Send reset link"}
            </button>
            <button className="text-button" type="button" onClick={() => switchView("signin")}>Back to sign in</button>
          </form>
        </section>
      ) : null}

      {view === "forgot-sent" ? (
        <section className="feature-form auth-status" aria-live="polite">
          <div className="auth-status-icon"><MailIcon /></div>
          <h2>Check your email</h2>
          <p>If an account matches <b>{identifier.trim()}</b>, we’ve sent a link to reset its password. It may take a minute to arrive, so check your spam folder too.</p>
          <div className="auth-status-actions">
            <button className="button button-dark" type="button" onClick={() => switchView("signin")}>Back to sign in</button>
            <button className="text-button" type="button" onClick={() => switchView("forgot")}>Use a different username or email</button>
          </div>
        </section>
      ) : null}

      {view === "signin" || view === "register" ? (
        <section className="feature-form auth-form">
          <div className="auth-tabs" role="tablist" aria-label="Account">
            <button className="auth-tab" type="button" role="tab" aria-selected={!registering} onClick={() => switchView("signin")}>Sign in</button>
            <button className="auth-tab" type="button" role="tab" aria-selected={registering} onClick={() => switchView("register")}>Create account</button>
          </div>
          <ErrorMessage>{stateError || error}</ErrorMessage>
          {notice ? <p className="form-message success-message" role="status">{notice}</p> : null}
          <form onSubmit={submitPassword}>
            {registering ? (
              <>
                <label>Username
                  <input
                    autoComplete="username"
                    placeholder="Choose a username"
                    required
                    minLength="3"
                    maxLength="30"
                    pattern="[A-Za-z0-9_.-]+"
                    title="Use 3 to 30 letters, numbers, dots, underscores, or hyphens."
                    value={username}
                    onChange={(event) => setUsername(event.target.value)}
                  />
                </label>
                <label>Email address
                  <input type="email" autoComplete="email" placeholder="example@email.com" required maxLength="254" value={email} onChange={(event) => setEmail(event.target.value)} />
                </label>
                <RegistrationProfileFields
                  firstName={firstName}
                  lastName={lastName}
                  onFirstNameChange={setFirstName}
                  onLastNameChange={setLastName}
                />
                <p className="privacy-note">Your name is visible only to the moderation team and won’t appear on public listings.</p>
              </>
            ) : (
              <label>Username or email address
                <input autoComplete="username" placeholder="Username or email address" required maxLength="254" value={identifier} onChange={(event) => setIdentifier(event.target.value)} />
              </label>
            )}
            <label>Password
              <span className="password-field">
                <input type={showPassword ? "text" : "password"} autoComplete={registering ? "new-password" : "current-password"} placeholder="Password" required minLength="6" maxLength="128" value={password} onChange={(event) => setPassword(event.target.value)} />
                <button className="password-toggle" type="button" onClick={() => setShowPassword((visible) => !visible)} aria-label={showPassword ? "Hide password" : "Show password"} aria-pressed={showPassword} title={showPassword ? "Hide password" : "Show password"}>
                  <EyeIcon off={showPassword} />
                </button>
              </span>
            </label>
            {registering ? (
              <label>Confirm password
                <span className="password-field">
                  <input type={showConfirmPassword ? "text" : "password"} autoComplete="new-password" placeholder="Confirm password" required minLength="6" maxLength="128" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} />
                  <button className="password-toggle" type="button" onClick={() => setShowConfirmPassword((visible) => !visible)} aria-label={showConfirmPassword ? "Hide password" : "Show password"} aria-pressed={showConfirmPassword} title={showConfirmPassword ? "Hide password" : "Show password"}>
                    <EyeIcon off={showConfirmPassword} />
                  </button>
                </span>
              </label>
            ) : null}
            <button className="button button-dark" type="submit" disabled={loading || submitting}>
              {submitting ? "Please wait…" : registering ? "Create account" : "Sign in"}
            </button>
            {!registering ? (
              <button className="text-button" type="button" onClick={() => switchView("forgot")}>Forgot password?</button>
            ) : null}
          </form>
        </section>
      ) : null}

      {!loading && !user && (view === "signin" || view === "register") ? (
        <div className="guest-entry-actions">
          <button className="button button-light" type="button" onClick={() => setGuestConfirmationOpen(true)}>Continue as a guest</button>
        </div>
      ) : null}
      {guestConfirmationOpen ? (
        <ModalDialog
          ariaLabelledby="guest-confirm-title"
          ariaDescribedby="guest-confirm-description"
          panelClassName="feature-form confirmation-dialog"
          onDismiss={() => setGuestConfirmationOpen(false)}
        >
          <h2 id="guest-confirm-title">Continue without an account?</h2>
          <p id="guest-confirm-description">As a guest, you can browse listings and use guest chat, but you can’t submit or manage reports. Guest chats may be lost if you clear browser data or switch devices.</p>
          <div className="confirmation-actions">
            <button className="button button-light" type="button" data-autofocus onClick={() => setGuestConfirmationOpen(false)}>Cancel</button>
            <button className="button button-dark" type="button" onClick={() => navigate("/browse")}>Continue as a guest</button>
          </div>
        </ModalDialog>
      ) : null}
    </main>
  );
}

function RequireAccountSignIn({ children }) {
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

const tabDefs = [["all", "All Items"], ["lost", "Lost"], ["found", "Found"]];

function useOwnedItemIds() {
  const { user, loading: authLoading } = useAuth();
  const [ownedIds, setOwnedIds] = useState(() => new Set());

  useEffect(() => {
    if (authLoading) return undefined;
    let active = true;
    async function loadOwned() {
      const ids = new Set();
      try {
        const saved = JSON.parse(localStorage.getItem(managedItemsKey) || "{}");
        Object.keys(saved).forEach((id) => ids.add(String(id)));
      } catch {
        // ignore unreadable saved reports
      }
      if (user) {
        try {
          const owned = await apiRequest("/manage/owned");
          owned.items.forEach((entry) => ids.add(String(entry.item.id)));
        } catch {
          // fall back to the ids saved in this browser
        }
      }
      if (active) setOwnedIds(ids);
    }
    loadOwned();
    const stopRefreshing = subscribeToVisibleInterval(loadOwned, 15000);
    return () => {
      active = false;
      stopRefreshing();
    };
  }, [user, authLoading]);

  return ownedIds;
}

function countByType(list) {
  return {
    all: list.length,
    lost: list.filter((item) => item.type === "lost").length,
    found: list.filter((item) => item.type === "found").length,
  };
}

function ItemTabs({ value, onChange, counts, panelId }) {
  const tabRefs = useRef([]);

  function handleKeyDown(event, index) {
    let nextIndex;
    if (event.key === "ArrowRight") nextIndex = (index + 1) % tabDefs.length;
    if (event.key === "ArrowLeft") nextIndex = (index - 1 + tabDefs.length) % tabDefs.length;
    if (event.key === "Home") nextIndex = 0;
    if (event.key === "End") nextIndex = tabDefs.length - 1;
    if (nextIndex === undefined) return;
    event.preventDefault();
    const [nextKey] = tabDefs[nextIndex];
    onChange(nextKey);
    tabRefs.current[nextIndex]?.focus();
  }

  return (
    <div className="tab-bar" role="tablist" aria-label="Report type">
      {tabDefs.map(([key, label], index) => (
        <button
          key={key}
          ref={(element) => { tabRefs.current[index] = element; }}
          type="button"
          role="tab"
          id={`tab-${key}`}
          aria-selected={value === key}
          tabIndex={value === key ? 0 : -1}
          aria-controls={panelId}
          className={`tab tab-${key}${value === key ? " active" : ""}`}
          onClick={() => onChange(key)}
          onKeyDown={(event) => handleKeyDown(event, index)}
        >
          <span>{label}</span>
          {counts ? <span className="tab-count">{counts[key]}</span> : null}
        </button>
      ))}
    </div>
  );
}

function ItemCardSkeleton() {
  return (
    <div className="item-card item-card-skeleton" aria-hidden="true">
      <span className="skeleton-line short" />
      <span className="skeleton-block" />
      <span className="skeleton-line title" />
      <span className="skeleton-line" />
      <span className="skeleton-line medium" />
      <span className="skeleton-button" />
    </div>
  );
}

function formatRelativeTimestamp(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Recently";
  const diffMs = Date.now() - date.getTime();
  const minutes = Math.floor(diffMs / 60000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return "Yesterday";
  if (days <= 30) return `${days}d ago`;
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function ItemDetailModal({ item, onClose, onMessageOwner, startingChat, chatError }) {
  const [imageZoomed, setImageZoomed] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [reportReason, setReportReason] = useState("");
  const [reportError, setReportError] = useState("");
  const [reportMessage, setReportMessage] = useState("");
  const [sendingReport, setSendingReport] = useState(false);

  async function submitReport(event) {
    event.preventDefault();
    setReportError("");
    setReportMessage("");
    setSendingReport(true);
    try {
      await apiRequest(`/items/${item.id}/report`, {
        method: "POST",
        body: JSON.stringify({ reason: reportReason }),
      });
      setReportReason("");
      setReportOpen(false);
      setReportMessage("Listing reported for moderator review.");
    } catch (requestError) {
      setReportError(requestError.message);
    } finally {
      setSendingReport(false);
    }
  }

  return (
    <ModalDialog
      id={`item-detail-${item.id}`}
      ariaLabelledby={`item-detail-title-${item.id}`}
      panelClassName="item-detail-modal"
      backdropClassName="item-detail-backdrop"
      onDismiss={onClose}
    >
      <div className="item-detail-header">
        <div className="item-card-tags">
          <span className={`item-type ${item.type}`}>{item.type}</span>
          <span className="item-category-chip">{item.category}</span>
          <span className="item-time-chip">{formatRelativeTimestamp(item.created_at || item.event_date)}</span>
        </div>
        <button className="account-close" type="button" aria-label="Close item details" onClick={onClose}>
          <UiIcon name="close" />
        </button>
      </div>

      <div className="item-detail-body">
        {item.photo_url ? (
          <button
            type="button"
            className={`item-detail-hero-btn${imageZoomed ? " zoomed" : ""}`}
            onClick={() => setImageZoomed((prev) => !prev)}
            aria-label={imageZoomed ? "Shrink photo" : "Expand photo"}
            aria-expanded={imageZoomed}
          >
            <img className="item-detail-hero" src={itemPhotoUrl(item.photo_url)} alt={`Photo of ${item.title}`} />
            <span className="item-detail-zoom-pill">
              <UiIcon name="expand" />
              {imageZoomed ? "Fit view" : "Tap to expand"}
            </span>
          </button>
        ) : null}

        <h2 id={`item-detail-title-${item.id}`}>{item.title}</h2>
        <p className="item-detail-description">{item.description}</p>
        <ItemDetails item={item} />

        <div className="privacy-boundary-banner" role="note">
          <UiIcon name="shield" />
          <div>
            <b>Privacy boundary</b>
            <p>
              Public contact is visible to all visitors. Or start a private chat below.
              {item.public_name || item.public_contact ? (
                <span className="privacy-contact-line">
                  Posted by <b>{item.public_name || "Listing Owner"}</b>
                  {item.public_contact ? ` · ${item.public_contact}` : ""}
                </span>
              ) : null}
            </p>
          </div>
        </div>

        <ErrorMessage>{chatError}</ErrorMessage>
        <SuccessMessage>{reportMessage}</SuccessMessage>

        <div className="item-detail-secondary-actions">
          <button
            className="text-button report-toggle"
            type="button"
            aria-expanded={reportOpen}
            onClick={() => setReportOpen((prev) => !prev)}
          >
            <UiIcon name="flag" />
            {reportOpen ? "Cancel listing report" : "Report listing"}
          </button>
          {reportOpen ? (
            <form className="listing-report-form" onSubmit={submitReport}>
              <label>
                Reason for report
                <textarea
                  value={reportReason}
                  onChange={(event) => setReportReason(event.target.value)}
                  maxLength="1000"
                  rows="2"
                  required
                  placeholder="Tell moderators what needs review"
                />
              </label>
              <button className="button button-light" type="submit" disabled={sendingReport}>
                {sendingReport ? "Sending…" : "Send report"}
              </button>
              <ErrorMessage>{reportError}</ErrorMessage>
            </form>
          ) : null}
        </div>
      </div>

      <div className="item-detail-sticky-cta">
        <button
          className="button button-dark"
          type="button"
          onClick={onMessageOwner}
          disabled={startingChat}
          aria-busy={startingChat}
        >
          <UiIcon name="chat" />
          {startingChat ? "Opening chat…" : "Message Owner"}
        </button>
      </div>
    </ModalDialog>
  );
}

function ItemCard({ item }) {
  const { user } = useAuth();
  const [chatError, setChatError] = useState("");
  const navigate = useNavigate();
  const [listingReportReason, setListingReportReason] = useState("");
  const [listingReportError, setListingReportError] = useState("");
  const [listingReportMessage, setListingReportMessage] = useState("");
  const [reportListingOpen, setReportListingOpen] = useState(false);
  const [guestChatOpen, setGuestChatOpen] = useState(false);
  const [detailOpen, setDetailOpen] = useState(false);
  const [startingChat, setStartingChat] = useState(false);
  const [sendingReport, setSendingReport] = useState(false);
  const [descriptionExpanded, setDescriptionExpanded] = useState(false);
  const longDescription = (item.description || "").length > 140;

  async function startChat() {
    if (startingChat) return;
    setChatError("");
    setStartingChat(true);
    try {
      const result = await apiRequest("/chat/conversations", {
        method: "POST",
        body: JSON.stringify({ itemId: item.id }),
        headers: guestChatHeaders(),
      });
      navigate(`/chats?conversation=${encodeURIComponent(result.conversationId)}`);
    } catch (requestError) {
      setChatError(/not found/i.test(requestError.message)
        ? "This listing is no longer available. It may have just been resolved or removed."
        : requestError.message);
      setStartingChat(false);
    }
  }

  function beginChat() {
    if (!user && !localStorage.getItem("refound-guest-chat-explained")) {
      setGuestChatOpen(true);
      return;
    }
    startChat();
  }

  function confirmGuestChat() {
    localStorage.setItem("refound-guest-chat-explained", "true");
    setGuestChatOpen(false);
    startChat();
  }

  async function reportListing(event) {
    event.preventDefault();
    setListingReportError("");
    setListingReportMessage("");
    setSendingReport(true);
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
    } finally {
      setSendingReport(false);
    }
  }

  return (
    <article className="item-card">
      <div className="item-card-top">
        <div className="item-card-tags">
          <span className={`item-type ${item.type}`}>{item.type}</span>
          <span className="item-category-chip">{item.category}</span>
          {item.status !== "open" ? <span className={`status-badge ${item.status}`}>{itemStatusLabels[item.status] || item.status}</span> : null}
        </div>
        <span className="item-time-chip">{formatRelativeTimestamp(item.created_at || item.event_date)}</span>
      </div>
      {item.photo_url ? (
        <button
          className="item-photo-button"
          type="button"
          onClick={() => setDetailOpen(true)}
          aria-label={`View details and photo of ${item.title}`}
        >
          <img className="item-photo" src={itemPhotoUrl(item.photo_url)} alt={`Photo of ${item.title}`} loading="lazy" />
        </button>
      ) : null}
      <h2>
        <button className="item-title-trigger" type="button" onClick={() => setDetailOpen(true)}>
          {item.title}
        </button>
      </h2>
      <p className={`item-description${longDescription && !descriptionExpanded ? " clamped" : ""}`}>{item.description}</p>
      {longDescription ? (
        <button className="text-button read-more" type="button" aria-expanded={descriptionExpanded} onClick={() => setDescriptionExpanded((open) => !open)}>
          {descriptionExpanded ? "Show less" : "Read more"}
        </button>
      ) : null}
      <ItemDetails item={item} />
      {item.public_name || item.public_contact ? (
        <p className="public-contact-note">
          <b>Posted by:</b> {item.public_name}{item.public_contact ? ` · ${item.public_contact}` : ""}
        </p>
      ) : null}
      <div className="item-footer">
        <div className="item-actions item-actions-split">
          <button className="button button-light" type="button" onClick={() => setDetailOpen(true)}>View details</button>
          <button className="button button-dark" type="button" onClick={beginChat} disabled={startingChat} aria-busy={startingChat}>{startingChat ? "Opening…" : "Message Owner"}</button>
        </div>
        <ErrorMessage>{chatError}</ErrorMessage>
        <button className="text-button report-toggle" type="button" aria-expanded={reportListingOpen} onClick={() => setReportListingOpen((open) => !open)}>
          {reportListingOpen ? "Cancel listing report" : "Report listing"}
        </button>
        {reportListingOpen ? (
          <form className="listing-report-form" onSubmit={reportListing}>
            <label>Reason for report<textarea value={listingReportReason} onChange={(event) => setListingReportReason(event.target.value)} maxLength="1000" rows="2" required placeholder="Tell moderators what needs review" /></label>
            <button className="button button-light" type="submit" disabled={sendingReport}>{sendingReport ? "Sending…" : "Send report"}</button>
            <ErrorMessage>{listingReportError}</ErrorMessage>
          </form>
        ) : null}
        <SuccessMessage>{listingReportMessage}</SuccessMessage>
      </div>
      {detailOpen ? (
        <ItemDetailModal
          item={item}
          onClose={() => setDetailOpen(false)}
          onMessageOwner={beginChat}
          startingChat={startingChat}
          chatError={chatError}
        />
      ) : null}
      {guestChatOpen ? (
        <ModalDialog
          ariaLabelledby={`guest-chat-title-${item.id}`}
          ariaDescribedby={`guest-chat-description-${item.id}`}
          panelClassName="feature-form confirmation-dialog"
          onDismiss={() => setGuestChatOpen(false)}
        >
          <h2 id={`guest-chat-title-${item.id}`}>Chat privately as a guest?</h2>
          <p id={`guest-chat-description-${item.id}`}>This chat is private to you and the listing owner. Guest access is saved in this browser, so clearing browser data or switching devices may remove it. Don’t share sensitive personal details.</p>
          <div className="confirmation-actions">
            <button className="button button-light" type="button" data-autofocus onClick={() => setGuestChatOpen(false)}>Cancel</button>
            <button className="button button-dark" type="button" onClick={confirmGuestChat}>Start chat</button>
          </div>
        </ModalDialog>
      ) : null}
    </article>
  );
}

function BrowsePage() {
  const [params, setParams] = useSearchParams();
  const type = ["lost", "found"].includes(params.get("type")) ? params.get("type") : "all";
  const query = (params.get("q") || "").trim();
  const category = categories.includes(params.get("category")) ? params.get("category") : "all";
  const sort = params.get("sort") === "oldest" ? "oldest" : "newest";
  const [searchValue, setSearchValue] = useState(query);
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [retryKey, setRetryKey] = useState(0);
  const ownedIds = useOwnedItemIds();

  useEffect(() => setSearchValue(query), [query]);

  useEffect(() => {
    const trimmed = searchValue.trim();
    if (trimmed === query) return undefined;
    const timer = window.setTimeout(() => {
      const next = new URLSearchParams(params);
      if (!trimmed) next.delete("q");
      else next.set("q", trimmed);
      setParams(next, { replace: true });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [searchValue, query, params, setParams]);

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
  }, [query, retryKey]);

  function setParam(key, value) {
    const next = new URLSearchParams(params);
    if (!value || value === "all") next.delete(key);
    else next.set(key, value);
    setParams(next, { replace: true });
  }

  function submitSearch(event) {
    event.preventDefault();
    setParam("q", searchValue.trim());
  }

  const othersItems = items.filter((item) => !ownedIds.has(String(item.id)));
  const hiddenOwnCount = items.length - othersItems.length;
  const counts = countByType(othersItems);
  const visible = othersItems
    .filter((item) => (type === "all" || item.type === type) && (category === "all" || item.category === category))
    .sort((first, second) => {
      const diff = new Date(second.event_date) - new Date(first.event_date);
      return sort === "newest" ? diff : -diff;
    });
  const filtered = Boolean(query) || type !== "all" || category !== "all";
  const typeLabel = type === "all" ? "" : `${type} `;

  return (
    <main className="feature-page page-width">
      <PageIntro label="Browse reports" description="Search or filter the list, then start a private chat with the listing owner.">
        Browse lost<br />and found items
      </PageIntro>

      <section className="browse-toolbar" aria-labelledby="browse-toolbar-title">
        <div className="browse-toolbar-heading">
          <div>
            <h2 id="browse-toolbar-title">Find an item</h2>
          </div>
        </div>
        <form className="browse-search" role="search" onSubmit={submitSearch}>
          <label className="search-field">
            <span>Search</span>
            <input type="search" value={searchValue} onChange={(event) => setSearchValue(event.target.value)} placeholder="Item, location, or category" maxLength="100" />
          </label>
          <button className="button button-dark" type="submit">Search</button>
        </form>
        <div className="category-chips-wrap">
          <div className="category-chips" role="group" aria-label="Filter by category">
            <button
              type="button"
              className={`category-chip${category === "all" ? " active" : ""}`}
              aria-pressed={category === "all"}
              onClick={() => setParam("category", "all")}
            >
              All categories
            </button>
            {categories.map((name) => (
              <button
                key={name}
                type="button"
                className={`category-chip${category === name ? " active" : ""}`}
                aria-pressed={category === name}
                onClick={() => setParam("category", name)}
              >
                {name}
              </button>
            ))}
          </div>
        </div>
        <div className="browse-filter-grid">
          <label>
            <span>Item type</span>
            <select value={type} onChange={(event) => setParam("type", event.target.value)}>
              <option value="all">All items</option>
              <option value="lost">Lost items</option>
              <option value="found">Found items</option>
            </select>
          </label>
          <label>
            <span>Sort</span>
            <select value={sort} onChange={(event) => setParam("sort", event.target.value)}>
              <option value="newest">Newest first</option>
              <option value="oldest">Oldest first</option>
            </select>
          </label>
        </div>
      </section>

      <ItemTabs value={type} onChange={(next) => setParam("type", next)} counts={counts} panelId="items-panel" />

      <div className="results-bar" role="status" aria-live="polite">
        <span>
          {loading ? "Loading reports…" : `${visible.length} ${typeLabel}${visible.length === 1 ? "report" : "reports"}`}
          {query ? <> for “<b>{query}</b>”</> : null}
          {category !== "all" ? <> in <b>{category}</b></> : null}
        </span>
        {filtered ? (
          <button className="text-button" type="button" onClick={() => setParams({}, { replace: true })}>Clear search &amp; filters</button>
        ) : null}
      </div>

      {!loading && hiddenOwnCount > 0 ? (
        <p className="own-listings-note">
          {hiddenOwnCount === 1 ? "1 of your own reports isn’t" : `${hiddenOwnCount} of your own reports aren’t`} shown here. <Link className="text-link" to="/manage">Manage in Your Reports</Link>
        </p>
      ) : null}

      <ErrorMessage>{error}</ErrorMessage>
      {error ? <button className="button button-light retry-button" type="button" onClick={() => setRetryKey((key) => key + 1)}>Try loading again</button> : null}
      <div role="tabpanel" id="items-panel" aria-labelledby={`tab-${type}`} aria-busy={loading}>
        {loading && !items.length && !error ? (
          <div className="item-grid">
            {[0, 1, 2].map((key) => <ItemCardSkeleton key={key} />)}
          </div>
        ) : null}
        {!loading && !error && !visible.length ? (
          <div className="empty-state">
            <b>No {typeLabel}reports found.</b>
            <span>{filtered ? "Try a different search or clear the filters." : "Nothing has been posted here yet."}</span>
            {filtered ? <button className="button button-dark" type="button" onClick={() => setParams({}, { replace: true })}>Clear search &amp; filters</button> : null}
            <Link className="text-link" to={type === "found" ? "/report?type=found" : "/report?type=lost"}>Report an item</Link>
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
  const { user } = useAuth();
  const [searchParams] = useSearchParams();
  const [type, setType] = useState(() => searchParams.get("type") === "found" ? "found" : "lost");
  const [step, setStep] = useState(0);
  const [photo, setPhoto] = useState(null);
  const [photoPreview, setPhotoPreview] = useState("");
  const [photoError, setPhotoError] = useState("");
  const [error, setError] = useState("");
  const [created, setCreated] = useState(null);
  const [reviewData, setReviewData] = useState(null);
  const [toastMessage, setToastMessage] = useState("");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  const cameraRequest = useRef(0);
  const formElement = useRef(null);
  const photoInput = useRef(null);
  const cameraFallbackInput = useRef(null);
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
      cameraFallbackInput.current?.click();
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
      if (step === 1) {
        const form = new FormData(formElement);
        setReviewData({
          category: form.get("category"),
          title: form.get("title"),
          description: form.get("description"),
          location: form.get("location"),
          eventDate: form.get("eventDate"),
          publicContact: form.get("publicContact"),
        });
      }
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
      setReviewData(null);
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
              <input ref={photoInput} name="photo" type="file" accept="image/jpeg,image/png,image/webp" aria-labelledby="photo-upload-label" aria-describedby={`photo-upload-help${photoError ? " photo-error" : ""}`} aria-invalid={Boolean(photoError)} onChange={choosePhoto} />
            </label>
            <button className="button button-light photo-camera-button" type="button" onClick={openCamera}>Take a photo with camera</button>
            <input ref={cameraFallbackInput} className="sr-only" type="file" accept="image/*" capture="environment" tabIndex={-1} aria-hidden="true" onChange={choosePhoto} />
            {cameraOpen ? (
              <ModalDialog ariaLabel="Camera" panelClassName="camera-panel" backdropClassName="camera-modal-backdrop" onDismiss={closeCamera}>
                <video ref={videoElement} autoPlay playsInline muted aria-label="Live camera preview" onLoadedMetadata={() => setCameraReady(true)} />
                <div className="camera-actions">
                  <button className="button button-dark" type="button" onClick={capturePhoto} disabled={!cameraReady}>Capture photo</button>
                  <button className="button button-light" type="button" onClick={closeCamera}>Close camera</button>
                </div>
              </ModalDialog>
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
          <h2 className="form-wide report-step-title" id="report-step-public">Review your report</h2>
          <p className="form-wide report-step-description">Check the listing and the identity information that will be public.</p>
          <dl className="report-review form-wide">
            <div><dt>Report type</dt><dd>{type === "lost" ? "Lost item" : "Found item"}</dd></div>
            <div><dt>Item</dt><dd>{reviewData?.title}</dd></div>
            <div><dt>Category</dt><dd>{reviewData?.category}</dd></div>
            <div><dt>Description</dt><dd>{reviewData?.description}</dd></div>
            <div><dt>Location</dt><dd>{reviewData?.location}</dd></div>
            <div><dt>Date</dt><dd>{reviewData?.eventDate}</dd></div>
            <div><dt>Public username</dt><dd>{user?.username}</dd></div>
            <div><dt>Public contact</dt><dd>{reviewData?.publicContact || "Not provided"}</dd></div>
          </dl>
          <label className="form-wide">Public contact method <span className="optional-label">(optional)</span><input name="publicContact" maxLength="254" placeholder="For example, a public username or campus contact" value={reviewData?.publicContact || ""} onChange={(event) => setReviewData((current) => ({ ...current, publicContact: event.target.value }))} /></label>
          <p className="privacy-note form-wide">Your username and optional public contact are visible to anyone who can view the listing. Your account email is never published.</p>
        </section>
        <div className="report-step-actions">
          {step > 0 ? <button className="button button-light" type="button" onClick={() => setStep((currentStep) => currentStep - 1)}>Back</button> : <span />}
          {step < 2
            ? <button className="button button-dark" type="button" onClick={continueReport}>Continue <ArrowIcon /></button>
            : <button className="button button-dark" type="submit" disabled={saving}>{saving ? "Submitting…" : "Submit for moderator review"} <ArrowIcon /></button>}
        </div>
        <ErrorMessage>{error}</ErrorMessage>
      </form>
      {confirmOpen ? (
        <ModalDialog
          ariaLabelledby="report-confirm-title"
          ariaDescribedby="report-confirm-description"
          panelClassName="feature-form confirmation-dialog"
          onDismiss={() => setConfirmOpen(false)}
        >
          <h2 id="report-confirm-title">Submit this report?</h2>
          <p id="report-confirm-description">Your {type} item report will remain pending until a moderator reviews it. The public details shown in the review will be visible when approved.</p>
          <div className="confirmation-actions">
            <button className="button button-light" type="button" data-autofocus onClick={() => setConfirmOpen(false)}>Go back</button>
            <button className="button button-dark" type="button" onClick={publishReport} disabled={saving}>{saving ? "Submitting…" : "Submit for moderator review"}</button>
          </div>
        </ModalDialog>
      ) : null}
      {created ? (
        <section className="result-panel" aria-live="polite">
          <SuccessMessage>Your report is pending moderator review.</SuccessMessage>
          <p className="privacy-note">Match suggestions will be available after moderator approval.</p>
          <Link className="text-link" to={`/manage?report=${encodeURIComponent(created.id)}`}>View this report in My Reports <ArrowIcon /></Link>
        </section>
      ) : null}
      <SuccessToast message={toastMessage} onClose={setToastMessage} />
    </main>
  );
}

function ManagedReport({ report, onRemoved }) {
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
    if (action === "remove" && !window.confirm("Permanently delete this listing? Its chats will also be deleted for everyone. This cannot be undone.")) return;
    if (action === "resolve" && !window.confirm("Mark this listing as resolved? It will be hidden from public listings, and anyone chatting with you will see that it’s resolved. Chats stay open, and you can reopen the listing later.")) return;
    setError("");
    setMessage("");
    setSaving(true);
    try {
      const deleting = action === "remove";
      const result = await apiRequest(deleting ? `/manage/${item.id}` : `/manage/${item.id}/${action}`, {
        method: deleting ? "DELETE" : "PATCH",
        headers: report.managementToken ? { "X-Management-Token": report.managementToken } : {},
      });
      if (deleting) {
        if (report.managementToken) {
          const saved = JSON.parse(localStorage.getItem(managedItemsKey) || "{}");
          delete saved[item.id];
          localStorage.setItem(managedItemsKey, JSON.stringify(saved));
        }
        onRemoved(item.id);
        return;
      }
      const { item: updated } = result;
      setItem((current) => ({ ...current, ...updated }));
      setMessage(action === "resolve"
        ? "Your listing is marked resolved. You can reopen it later."
        : action === "reopen"
          ? "Your listing is open again."
          : "Your listing has been removed.");
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <article className="managed-card" id={`report-${item.id}`} tabIndex="-1">
      <div className="managed-heading">
        <div>
          <span className={`item-type ${item.type}`}>{item.type}</span>
          <h2>{item.title}</h2>
          <p>{item.category} · {itemStatusLabels[item.status] || item.status} · {itemStatusLabels[item.moderation_status] || item.moderation_status}</p>
        </div>
        <div className="owner-listing-actions">
          {["open", "resolved"].includes(item.status) && item.moderation_status !== "removed" ? (
            <button className="button button-light" type="button" disabled={saving} onClick={() => { setEditing((current) => !current); setError(""); setMessage(""); }}>
              {editing ? "Cancel edit" : "Edit report"}
            </button>
          ) : null}
          {item.status === "open" && item.moderation_status === "published" ? (
            <button className="button button-dark" type="button" disabled={saving} onClick={() => changeOwnerStatus("resolve")}>Mark resolved</button>
          ) : null}
          {item.status === "resolved" && item.moderation_status === "published" ? (
            <button className="button button-dark" type="button" disabled={saving} onClick={() => changeOwnerStatus("reopen")}>Reopen listing</button>
          ) : null}
          {item.moderation_status !== "removed" ? (
            <button className="button button-light" type="button" disabled={saving} onClick={() => changeOwnerStatus("remove")}>Delete listing</button>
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
          <label>Public contact method<input name="publicContact" maxLength="254" defaultValue={item.public_contact || ""} /></label>
          <p className="edit-report-note">Photos and private contact details can’t be changed here. Edits are reviewed before appearing on the listing.</p>
          <ErrorMessage>{error}</ErrorMessage>
          <div className="edit-report-actions">
            <button className="button button-light" type="button" onClick={() => setEditing(false)} disabled={saving}>Cancel</button>
            {item.status === "resolved" ? (
              <button className="button button-light" type="button" disabled={saving} onClick={() => changeOwnerStatus("reopen")}>Mark unresolved</button>
            ) : null}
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
  const [params] = useSearchParams();
  const highlightedReportId = params.get("report");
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

  useEffect(() => {
    if (loading || !highlightedReportId) return;
    const frame = window.requestAnimationFrame(() => {
      document.getElementById(`report-${highlightedReportId}`)?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [highlightedReportId, loading, reports]);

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
        {reports.map((report) => (
          <ManagedReport
            key={report.item.id}
            report={report}
            onRemoved={(id) => setReports((current) => current.filter((entry) => entry.item.id !== id))}
          />
        ))}
      </div>
    </main>
  );
}

function ChatConversation({ conversation, onChanged, relatedChatCount = 1 }) {
  const { user } = useAuth();
  const [messages, setMessages] = useState([]);
  const messagesEndRef = useRef(null);
  const shouldScrollToLatest = useRef(true);
  const messageLoadSequence = useRef(0);
  const videoElement = useRef(null);
  const cameraStream = useRef(null);
  const cameraRequest = useRef(0);
  const cameraFallbackInput = useRef(null);
  const [message, setMessage] = useState("");
  const [photo, setPhoto] = useState(null);
  const [photoError, setPhotoError] = useState("");
  const [photoPreview, setPhotoPreview] = useState("");
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [reportChatOpen, setReportChatOpen] = useState(false);
  const [blockConfirmOpen, setBlockConfirmOpen] = useState(false);
  const [resolveConfirmOpen, setResolveConfirmOpen] = useState(false);
  const [reportReason, setReportReason] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);

  async function loadMessages() {
    const requestId = ++messageLoadSequence.current;
    setError("");
    try {
      const result = await apiRequest(`/chat/conversations/${conversation.id}/messages`, {
        headers: guestChatHeaders(conversation.managementToken),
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
    }, 3000, { live: true });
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
      cameraFallbackInput.current?.click();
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
        headers: guestChatHeaders(conversation.managementToken),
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
        headers: guestChatHeaders(conversation.managementToken),
      });
      setNotice(action === "report"
        ? "Chat reported to moderators."
        : action === "resolve"
          ? "The listing is marked as resolved."
          : action === "reopen"
            ? "The listing is open again."
          : "This conversation was blocked.");
      setReportReason("");
      setReportChatOpen(false);
      setBlockConfirmOpen(false);
      setResolveConfirmOpen(false);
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
            <p>{conversation.public_name ? `Listed by ${conversation.public_name}` : "Listing owner"}</p>
          </div>
          {conversation.participant_role === "listing owner" && conversation.item_status === "open" ? (
            <button
              className="button button-dark chat-quick-resolve"
              type="button"
              disabled={saving}
              onClick={() => { setError(""); setNotice(""); setResolveConfirmOpen(true); }}
            >
              Mark resolved
            </button>
          ) : null}
          {conversation.participant_role === "listing owner" && conversation.item_status === "resolved" ? (
            <button
              className="button button-dark icon-action-button chat-quick-resolve"
              type="button"
              disabled={saving}
              aria-label="Reopen listing"
              title="Reopen listing"
              onClick={() => performChatAction("reopen")}
            >
              <UiIcon name="undo" />
            </button>
          ) : null}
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
        {conversation.status === "reported" ? (
          <div className="chat-moderation-banner" role="status">
            <UiIcon name="alert" />
            <div>
              <b>Pending Moderation</b>
              <span>This conversation has been reported and is awaiting moderator review.</span>
            </div>
          </div>
        ) : null}
        {!user ? (
          <div className="guest-session-banner" role="note">
            <span>You’re chatting as a guest. Access is saved only in this browser.</span>
            <Link className="text-link" to="/sign-in">Sign in to keep chats</Link>
          </div>
        ) : null}
        {conversation.item_status === "resolved" ? (
          <div className="chat-resolved-banner" role="status">
            <div>
              <b>{conversation.participant_role === "listing owner" ? "You marked this listing as resolved" : "The owner marked this item as resolved"}</b>
              <span>
                {conversation.participant_role === "listing owner"
                  ? "It’s hidden from public listings. This chat stays open so you can arrange a handover."
                  : "You can still message to arrange a handover."}
              </span>
            </div>
            {conversation.participant_role === "listing owner" ? (
              <button className="button button-light" type="button" disabled={saving} onClick={() => performChatAction("reopen")}>Reopen listing</button>
            ) : null}
          </div>
        ) : null}
        <div className="chat-thread-messages" aria-live="polite">
          {!messages.length ? <p className="chat-empty">No messages yet. Send a message to start the conversation.</p> : null}
          {messages.map((entry) => (
            <p className={`chat-message ${entry.is_own ? "chat-message-own" : "chat-message-other"}`} key={entry.id}>
              <b>{entry.is_own ? "You" : entry.sender_kind === "management" ? "Listing owner" : entry.sender_kind === "guest" ? "Guest" : entry.sender_username || "Account"}</b>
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
                <button className="text-button icon-action-button" type="button" onClick={() => setPhoto(null)} aria-label="Remove attached photo" title="Remove attached photo"><UiIcon name="remove" /></button>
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
              <input ref={cameraFallbackInput} className="sr-only" type="file" accept="image/*" capture="environment" tabIndex={-1} aria-hidden="true" onChange={choosePhoto} />
              <label className="sr-only" htmlFor={`chat-message-${conversation.id}`}>Message</label>
              <textarea id={`chat-message-${conversation.id}`} value={message} onChange={(event) => setMessage(event.target.value)} maxLength="2000" rows="1" placeholder={conversation.item_status === "resolved" ? "Item resolved. Message to arrange handover…" : "Write a message…"} />
              <button className="button button-dark chat-send-button" type="submit" disabled={saving || (!message.trim() && !photo)} aria-label={saving ? "Sending message" : "Send message"} title={saving ? "Sending message" : "Send message"}>
                <SendIcon />
              </button>
            </form>
            {cameraOpen ? (
              <ModalDialog ariaLabel="Chat camera" panelClassName="camera-panel" backdropClassName="camera-modal-backdrop" onDismiss={closeCamera}>
                <video ref={videoElement} autoPlay playsInline muted aria-label="Live camera preview" onLoadedMetadata={() => setCameraReady(true)} />
                <div className="camera-actions">
                  <button className="button button-dark" type="button" onClick={capturePhoto} disabled={!cameraReady}>Capture photo</button>
                  <button className="button button-light" type="button" onClick={closeCamera}>Close camera</button>
                </div>
              </ModalDialog>
            ) : null}
          </footer>
        ) : (
          <div className="chat-blocked-note">
            <b>This conversation is blocked.</b>
            <span>You can’t send more messages. Return to all chats or browse another listing.</span>
            <Link className="button button-light" to="/chats">Back to all chats</Link>
          </div>
        )}
      </section>
      {settingsOpen ? (
        <ModalDialog
          id={`chat-details-${conversation.id}`}
          ariaLabelledby={reportChatOpen ? `chat-report-title-${conversation.id}` : `chat-details-title-${conversation.id}`}
          panelClassName="chat-details-sidebar"
          backdropClassName="chat-details-overlay"
          onDismiss={() => {
            if (reportChatOpen) closeReportDialog();
            else setSettingsOpen(false);
          }}
        >
            {reportChatOpen ? (
              <section className="chat-report-sidebar-view">
                <div className="chat-details-sidebar-header">
                  <button className="chat-details-back" type="button" onClick={closeReportDialog} aria-label="Back to details" title="Back to details">
                    <UiIcon name="back" /> <span>Back to details</span>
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
                  <button className="chat-details-back" type="button" onClick={() => setSettingsOpen(false)} aria-label="Back to chat" title="Back to chat">
                    <UiIcon name="back" /> <span>Back to chat</span>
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
                {conversation.status !== "blocked" || (conversation.participant_role === "listing owner" && ["open", "resolved"].includes(conversation.item_status)) ? (
                  <section className="chat-details-options" aria-labelledby={`chat-options-title-${conversation.id}`}>
                    <h3 id={`chat-options-title-${conversation.id}`}>Conversation options</h3>
                    <div className="chat-details-actions">
                      {conversation.status !== "blocked" ? (
                        <>
                          <button
                            className="button button-light icon-text-button"
                            type="button"
                            disabled={saving}
                            onClick={() => { setError(""); setNotice(""); setReportReason(""); setReportChatOpen(true); }}
                          >
                            <UiIcon name="flag" /> Report chat
                          </button>
                          <button className="button button-light icon-text-button" type="button" disabled={saving} onClick={() => { setError(""); setNotice(""); setBlockConfirmOpen(true); }}><UiIcon name="block" /> Block participant</button>
                        </>
                      ) : null}
                      {blockConfirmOpen ? (
                        <div className="chat-action-confirmation" role="group" aria-label="Confirm blocking participant">
                          <b>Block this participant?</b>
                          <span>You and this participant will no longer be able to send messages in this conversation.</span>
                          <div className="chat-details-actions">
                            <button className="button button-light" type="button" disabled={saving} onClick={() => setBlockConfirmOpen(false)}>Cancel</button>
                            <button className="button button-dark" type="button" disabled={saving} onClick={() => performChatAction("block")}>{saving ? "Blocking…" : "Confirm block"}</button>
                          </div>
                        </div>
                      ) : null}
                      {conversation.participant_role === "listing owner" && conversation.item_status === "open" ? (
                        <>
                          <p className="chat-resolution-note">Resolving changes this listing’s status for everyone and ends owner-side resolution actions.</p>
                          <button
                            className="button button-dark"
                            type="button"
                            disabled={saving}
                            onClick={() => {
                              setError("");
                              setNotice("");
                              setSettingsOpen(false);
                              setResolveConfirmOpen(true);
                            }}
                          >
                            Mark item as resolved
                          </button>
                        </>
                      ) : null}
                      {conversation.participant_role === "listing owner" && conversation.item_status === "resolved" ? (
                        <button
                          className="button button-dark icon-text-button"
                          type="button"
                          disabled={saving}
                          onClick={() => performChatAction("reopen")}
                        >
                          <UiIcon name="undo" /> Reopen listing
                        </button>
                      ) : null}
                    </div>
                  </section>
                ) : <p className="privacy-note">This conversation is blocked.</p>}
                <ErrorMessage>{error}</ErrorMessage>
                <SuccessMessage>{notice}</SuccessMessage>
              </>
            )}
        </ModalDialog>
      ) : null}
      {resolveConfirmOpen ? (
        <ModalDialog
          id={`chat-resolve-${conversation.id}`}
          ariaLabelledby={`chat-resolve-title-${conversation.id}`}
          ariaDescribedby={`chat-resolve-description-${conversation.id}`}
          panelClassName="chat-resolution-dialog"
          onDismiss={() => { if (!saving) setResolveConfirmOpen(false); }}
        >
          <h2 id={`chat-resolve-title-${conversation.id}`}>Mark this item as resolved?</h2>
          <p id={`chat-resolve-description-${conversation.id}`}>
            It will be hidden from public listings.{" "}
            {relatedChatCount > 1
              ? `${relatedChatCount} chats are open on this listing, and everyone chatting with you will see that it’s resolved.`
              : "The person you’re chatting with will see that it’s resolved."}{" "}
            Chats stay open, and you can reopen the listing later.
          </p>
          <ErrorMessage>{error}</ErrorMessage>
          <div className="chat-details-actions">
            <button className="button button-light" type="button" disabled={saving} onClick={() => setResolveConfirmOpen(false)}>Cancel</button>
            <button className="button button-dark" type="button" disabled={saving} onClick={() => performChatAction("resolve")}>
              {saving ? "Marking resolved…" : "Confirm resolution"}
            </button>
          </div>
        </ModalDialog>
      ) : null}
    </main>
  );
}

function ChatsPage() {
  const { user } = useAuth();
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
        const result = await apiRequest("/chat/conversations", { headers: guestChatHeaders() });
        const saved = JSON.parse(localStorage.getItem(managedItemsKey) || "{}");
        const legacyResults = await Promise.all(Object.entries(saved).map(async ([, managementToken]) => {
          try {
            const result = await apiRequest("/chat/conversations", {
              headers: guestChatHeaders(managementToken),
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
    const stopRefreshing = subscribeToVisibleInterval(loadConversations, 10000, { live: true });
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
      const relatedChatCount = conversations.filter((entry) => String(entry.item_id) === String(conversation.item_id)).length;
      return <ChatConversation conversation={conversation} relatedChatCount={relatedChatCount} onChanged={() => setRefreshKey((current) => current + 1)} />;
    }
    return (
      <main className="chat-page-fullscreen">
        <div className="chat-missing-thread">
          <p>{error || "This conversation is unavailable. It may have been blocked, removed, or opened from another browser. Return to Chats to see conversations available to you."}</p>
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
      {!user ? (
        <div className="guest-session-banner guest-session-banner-card" role="note">
          <div>
            <b>Guest chat session</b>
            <span>Guest chats are saved in this browser only and may be lost if you clear site data or switch devices.</span>
          </div>
          <Link className="button button-light" to="/sign-in">Sign in</Link>
        </div>
      ) : null}
      <ErrorMessage>{error}</ErrorMessage>
      {loading ? <p className="empty-state">Loading your chats…</p> : null}
      {!loading && !conversations.length ? <div className="empty-state"><b>No conversations yet.</b><Link className="text-link" to="/browse">Browse listings <ArrowIcon /></Link></div> : null}
      <div className="chat-inbox-list">
        {conversations.map((conversation) => (
          <Link className={`chat-inbox-item${conversation.unread_count ? " chat-inbox-item-unread" : ""}${conversation.item_status === "resolved" ? " chat-inbox-item-resolved" : ""}`} key={conversation.id} to={`/chats?conversation=${encodeURIComponent(conversation.id)}`}>
            <ChatThumbnail item={conversation} className="chat-inbox-thumbnail" />
            <span className="chat-inbox-content">
              <span className="chat-inbox-item-heading">
                <b>{conversation.title}</b>
                <span className="chat-inbox-badges">
                  <span className={`item-type ${conversation.type}`}>{conversation.type}</span>
                  {conversation.item_status === "resolved" ? <span className="status-badge resolved chat-resolved-badge"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>Resolved</span> : null}
                </span>
              </span>
              <span className="chat-inbox-participant">{conversation.participant_name}</span>
              <span className="chat-inbox-meta">Last activity {new Date(conversation.updated_at).toLocaleString()}</span>
              {conversation.unread_count ? <span className="chat-unread-label">{conversation.unread_count} unread {conversation.unread_count === 1 ? "message" : "messages"}</span> : null}
            </span>
          </Link>
        ))}
      </div>
    </main>
  );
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

function listingVisibility(moderationStatus, availability) {
  if (moderationStatus === "pending_review") return { tone: "pending", text: "Awaiting review. Not visible to the public yet." };
  if (moderationStatus === "rejected") return { tone: "blocked", text: "Disapproved. Not visible to the public." };
  if (moderationStatus === "removed") return { tone: "blocked", text: "Removed by the owner. Not visible to the public." };
  if (moderationStatus === "hidden") return { tone: "hidden", text: "Hidden by staff. Not visible to the public." };
  if (moderationStatus === "published" && availability === "resolved") {
    return { tone: "resolved", text: "Approved, but the owner marked it resolved. No longer in public listings." };
  }
  if (moderationStatus === "published") return { tone: "live", text: "Live. Visible in public listings." };
  return { tone: "hidden", text: "Status unknown." };
}

function ListingStatusPanel({ moderationStatus, availability }) {
  const visibility = listingVisibility(moderationStatus, availability);
  return (
    <div className={`listing-status-panel tone-${visibility.tone}`} role="group" aria-label="Listing status">
      <div className="listing-status-pills">
        <span>
          <small>Moderation</small>
          <span className={`status-badge ${moderationStatus}`}>{itemStatusLabels[moderationStatus] || moderationStatus}</span>
        </span>
        {availability ? (
          <span>
            <small>Item</small>
            <span className={`status-badge ${availability}`}>{itemStatusLabels[availability] || availability}</span>
          </span>
        ) : null}
      </div>
      <p className="listing-visibility">{visibility.text}</p>
    </div>
  );
}

function ListingModerationCard({ item, onChanged }) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [pendingAction, setPendingAction] = useState(null);
  const actions = item.moderation_status === "pending_review"
    ? [["approve", "Approve listing"], ["reject", "Disapprove listing"]]
    : item.moderation_status === "published"
      ? [["hide", "Hide from public"]]
      : item.moderation_status === "rejected" || item.moderation_status === "hidden"
        ? [["approve", "Approve and publish"]]
        : [];
  const reasonPrompts = {
    hide: { question: "Why are you hiding this listing?", confirm: "Hide listing" },
    reject: { question: "Why are you disapproving this listing?", confirm: "Disapprove listing" },
  };

  async function moderate(action) {
    if (action !== "approve" && !reason.trim()) {
      setError("Enter a reason for this moderation action.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      await apiRequest(`/staff/items/${item.id}/moderation`, {
        method: "PATCH",
        body: JSON.stringify({ action, reason }),
      });
      setReason("");
      setPendingAction(null);
      const nextMessage = `Listing ${action === "approve" ? "approved" : action === "hide" ? "hidden" : "rejected"}.`;
      setMessage(nextMessage);
      onChanged(nextMessage);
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
          <h2>{item.title}</h2>
          <p>{item.category}</p>
        </div>
      </div>
      <ListingStatusPanel moderationStatus={item.moderation_status} availability={item.status} />
      <ItemDetails item={item} />
      <p>{item.description}</p>
      <ItemPhoto item={item} />
      <ModerationAccountDetails profile={item.ownerProfile} label="Listing owner" />
      {item.owner_uid ? <p className="private-contact">Account ID: <code>{item.owner_uid}</code></p> : <p className="private-contact">Legacy listing without a linked account.</p>}
      {item.moderation_reason ? <p className="form-message error-message">Reason recorded for the current status: {item.moderation_reason}</p> : null}
      <div className="staff-actions" role="group" aria-label="Listing actions">
        <div className="staff-action-bar">
          {actions.map(([action, label]) => (
            <button
              className={`button staff-action ${action === "approve" ? "button-dark" : "button-light staff-action-caution"}`}
              key={action}
              type="button"
              disabled={saving}
              aria-expanded={action === "approve" ? undefined : pendingAction === action}
              onClick={() => {
                setError("");
                if (action === "approve") moderate("approve");
                else setPendingAction((current) => (current === action ? null : action));
              }}
            >
              <UiIcon name={action === "approve" ? "check" : action === "hide" ? "hide" : "block"} />
              {label}
            </button>
          ))}
        </div>
        {pendingAction ? (
          <form className="staff-reason-form" onSubmit={(event) => { event.preventDefault(); moderate(pendingAction); }}>
            <label>
              <span>{reasonPrompts[pendingAction].question}</span>
              <textarea value={reason} onChange={(event) => setReason(event.target.value)} maxLength="1000" rows="3" required autoFocus />
              <small>Required. Saved in the moderation log and may be shown to the listing owner. {reason.length}/1000</small>
            </label>
            <div className="edit-report-actions">
              <button className="button button-light" type="button" disabled={saving} onClick={() => { setPendingAction(null); setReason(""); setError(""); }}>Cancel</button>
              <button className="button button-dark" type="submit" disabled={saving || !reason.trim()}>{saving ? "Saving…" : reasonPrompts[pendingAction].confirm}</button>
            </div>
          </form>
        ) : null}
      </div>
      <ErrorMessage>{error}</ErrorMessage>
      <SuccessMessage>{message}</SuccessMessage>
    </article>
  );
}

function RevisionModerationCard({ revision, onChanged }) {
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [rejectOpen, setRejectOpen] = useState(false);
  const [reason, setReason] = useState("");

  async function moderate(action) {
    if (action === "reject" && !reason.trim()) {
      setError("Enter a reason for rejecting this edit.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      await apiRequest(`/staff/revisions/${revision.id}/moderation`, {
        method: "PATCH",
        body: JSON.stringify({ action, reason: action === "reject" ? reason.trim() : undefined }),
      });
      setReason("");
      setRejectOpen(false);
      const nextMessage = `Edit ${action === "approve" ? "approved" : "rejected"}.`;
      setMessage(nextMessage);
      onChanged(nextMessage);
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
      <ModerationAccountDetails profile={revision.ownerProfile} label="Listing owner" />
      {revision.owner_uid ? <p className="private-contact">Account ID: <code>{revision.owner_uid}</code></p> : null}
      <div className="staff-actions">
        <p className="staff-action-hint">Approving publishes these changes to the live listing. Rejecting keeps the current listing unchanged.</p>
        <div className="staff-action-bar">
          <button className="button button-dark staff-action" type="button" disabled={saving} onClick={() => moderate("approve")}>
            <UiIcon name="check" />
            {saving && !rejectOpen ? "Approving…" : "Approve edit"}
          </button>
          <button
            className="button button-light staff-action staff-action-caution"
            type="button"
            disabled={saving}
            aria-expanded={rejectOpen}
            onClick={() => { setError(""); setRejectOpen((open) => !open); }}
          >
            <UiIcon name="block" />
            Reject edit
          </button>
        </div>
        {rejectOpen ? (
          <form className="staff-reason-form" onSubmit={(event) => { event.preventDefault(); moderate("reject"); }}>
            <label>
              <span>Why are you rejecting this edit?</span>
              <textarea value={reason} onChange={(event) => setReason(event.target.value)} maxLength="1000" rows="3" required autoFocus />
              <small>Required. Shown to the listing owner so they know what to update. {reason.length}/1000</small>
            </label>
            <div className="edit-report-actions">
              <button className="button button-light" type="button" disabled={saving} onClick={() => { setRejectOpen(false); setReason(""); setError(""); }}>Cancel</button>
              <button className="button button-dark" type="submit" disabled={saving || !reason.trim()}>{saving ? "Rejecting…" : "Confirm rejection"}</button>
            </div>
          </form>
        ) : null}
      </div>
      <ErrorMessage>{error}</ErrorMessage>
      <SuccessMessage>{message}</SuccessMessage>
    </article>
  );
}

function ChatReportCard({ report, onChanged }) {
  const [messages, setMessages] = useState(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");

  async function viewConversation() {
    setError("");
    try {
      const result = await apiRequest(`/chat/moderation/conversations/${report.conversation_id}`);
      setMessages(result.messages);
    } catch (requestError) {
      setError(requestError.message);
    }
  }

  async function closeReport(action) {
    setSaving(true);
    setError("");
    try {
      await apiRequest(`/chat/moderation/reports/${report.id}`, {
        method: "PATCH",
        body: JSON.stringify({ action }),
      });
      setMessages(null);
      const nextMessage = `Chat report ${action === "reviewed" ? "marked reviewed" : "dismissed"}.`;
      setMessage(nextMessage);
      onChanged(nextMessage);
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
      <ModerationAccountDetails profile={report.ownerProfile} label="Listing owner" />
      <ModerationAccountDetails profile={report.reporterProfile} label="Reported by" />
      {report.participantProfiles?.filter((profile) => profile.uid !== report.owner_uid && profile.uid !== report.reporter_uid).map((profile) => (
        <ModerationAccountDetails key={profile.uid} profile={profile} label="Conversation account" />
      ))}
      {messages === null ? (
        <button className="button button-light" type="button" onClick={viewConversation}>View reported conversation</button>
      ) : (
        <div className="reported-chat-messages">
          {messages.map((message) => (
            <p key={message.id}>
              <b>{message.sender_username || message.sender_kind}:</b> {message.message}
              {message.photo_url ? <img src={itemPhotoUrl(message.photo_url)} alt="Photo shared in chat" loading="lazy" /> : null}
            </p>
          ))}
          <div className="staff-actions">
            <p className="staff-action-hint"><b>Dismiss</b> if the report isn’t valid. <b>Mark reviewed</b> once you’ve read the chat and taken any action needed.</p>
            <div className="staff-action-bar">
              <button className="button button-light staff-action" type="button" disabled={saving} onClick={() => closeReport("dismissed")}><UiIcon name="close" />Dismiss report</button>
              <button className="button button-dark staff-action" type="button" disabled={saving} onClick={() => closeReport("reviewed")}><UiIcon name="check" />Mark reviewed</button>
            </div>
          </div>
        </div>
      )}
      <ErrorMessage>{error}</ErrorMessage>
      <SuccessMessage>{message}</SuccessMessage>
    </article>
  );
}

function ListingReportCard({ report, onChanged }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  async function closeReport(action) {
    setSaving(true);
    setError("");
    try {
      await apiRequest(`/staff/listing-reports/${report.id}`, {
        method: "PATCH",
        body: JSON.stringify({ action }),
      });
      const nextMessage = `Listing report ${action === "reviewed" ? "marked reviewed" : "dismissed"}.`;
      setMessage(nextMessage);
      onChanged(nextMessage);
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
          <h2>{report.title}</h2>
          <p>{report.category} · Reported {new Date(report.created_at).toLocaleString()}</p>
        </div>
      </div>
      <ListingStatusPanel moderationStatus={report.moderation_status} availability={report.item_status} />
      <ItemDetails item={report} />
      <p>{report.description}</p>
      <ItemPhoto item={report} />
      <p><b>Report reason:</b> {report.reason}</p>
      <ModerationAccountDetails profile={report.ownerProfile} label="Listing owner" />
      <ModerationAccountDetails profile={report.reporterProfile} label="Reported by" />
      <div className="staff-actions">
        <p className="staff-action-hint"><b>Dismiss</b> if the report isn’t valid. <b>Mark reviewed</b> once you’ve checked the listing and taken any action needed (use the Pending listings tab to hide it).</p>
        <div className="staff-action-bar">
          <button className="button button-light staff-action" type="button" disabled={saving} onClick={() => closeReport("dismissed")}><UiIcon name="close" />Dismiss report</button>
          <button className="button button-dark staff-action" type="button" disabled={saving} onClick={() => closeReport("reviewed")}><UiIcon name="check" />Mark reviewed</button>
        </div>
      </div>
      <ErrorMessage>{error}</ErrorMessage>
      <SuccessMessage>{message}</SuccessMessage>
    </article>
  );
}

function StaffDashboardPage() {
  const navigate = useNavigate();
  const { user, loading: authLoading, signOut } = useAuth();
  const [tab, setTab] = useState("listings");
  const [listingStatus, setListingStatus] = useState("pending_review");
  const [availabilityFilter, setAvailabilityFilter] = useState("all");
  const [items, setItems] = useState([]);
  const [revisions, setRevisions] = useState([]);
  const [listingReports, setListingReports] = useState([]);
  const [reports, setReports] = useState([]);
  const [summary, setSummary] = useState({
    pendingListings: 0,
    pendingEdits: 0,
    listingReports: 0,
    chatReports: 0,
  });
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);
  const [actionNotice, setActionNotice] = useState("");

  useEffect(() => {
    let active = true;
    let refreshing = false;
    async function loadDashboard(showLoading = true) {
      if (refreshing) return;
      if (!authLoading && (!user || user.role !== "staff")) {
        navigate("/sign-in", { replace: true });
        return;
      }
      if (authLoading) return;
      refreshing = true;
      if (showLoading) setLoading(true);
      try {
        const summaryResult = await apiRequest("/staff/summary");
        if (active) setSummary(summaryResult.summary);
        if (tab === "listings") {
          const result = await apiRequest(`/staff/items?status=${encodeURIComponent(listingStatus)}`);
          if (active) setItems(result.items);
        } else if (tab === "edits") {
          const result = await apiRequest("/staff/revisions");
          if (active) setRevisions(result.revisions);
        } else if (tab === "chats") {
          const result = await apiRequest("/chat/moderation/reports");
          if (active) setReports(result.reports);
        } else if (tab === "listingReports") {
          const result = await apiRequest("/staff/listing-reports");
          if (active) setListingReports(result.reports);
        }
        if (active) {
          setError("");
        }
      } catch (requestError) {
        if (active) {
          setError(requestError.message);
          if (requestError.message === "Sign in is required." || requestError.message === "Staff access is required.") {
            navigate("/sign-in", { replace: true });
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
  }, [authLoading, user, tab, listingStatus, refreshKey, navigate]);

  async function logout() {
    try {
      await signOut();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      navigate("/sign-in", { replace: true });
    }
  }

  const visibleListings = items.filter((item) => availabilityFilter === "all" || item.status === availabilityFilter);
  const refresh = (message = "") => {
    if (message) setActionNotice(message);
    setRefreshKey((current) => current + 1);
  };
  const dashboardTiles = [
    {
      key: "listings",
      label: "Pending Items",
      count: summary.pendingListings,
      description: "New reports waiting for approval",
      icon: "check",
    },
    {
      key: "edits",
      label: "Pending Revisions",
      count: summary.pendingEdits,
      description: "Owner changes awaiting review",
      icon: "edit",
    },
    {
      key: "listingReports",
      label: "Listing Reports",
      count: summary.listingReports,
      description: "Reported listings to investigate",
      icon: "flag",
    },
    {
      key: "chats",
      label: "Chat Reports",
      count: summary.chatReports,
      description: "Conversations needing attention",
      icon: "chats",
    },
  ];

  return (
    <main className="feature-page page-width">
      <PageIntro label="Administration" description="Review submissions, investigate reports, and keep the ReFound community safe.">
        Admin dashboard
      </PageIntro>
      <div className="staff-dashboard-toolbar">
        <div>
          <span className="staff-dashboard-role">Staff workspace</span>
          <b>Welcome, {user?.username || "admin"}</b>
        </div>
        <button className="button button-light" type="button" onClick={logout}>Sign out</button>
      </div>
      <section className="admin-tile-grid" aria-label="Moderation overview">
        {dashboardTiles.map((tile) => (
          <button
            className={`admin-dashboard-tile${tab === tile.key ? " active" : ""}`}
            type="button"
            aria-pressed={tab === tile.key}
            aria-label={`${tile.label}: ${tile.count}`}
            key={tile.key}
            onClick={() => setTab(tile.key)}
          >
            <span className="admin-tile-icon" aria-hidden="true"><UiIcon name={tile.icon} /></span>
            <span className="admin-tile-content">
              <span className="admin-tile-label">{tile.label}</span>
              <strong>{tile.count}</strong>
              <span className="admin-tile-description">{tile.description}</span>
            </span>
            <span className="admin-tile-arrow" aria-hidden="true">→</span>
          </button>
        ))}
      </section>
      <div className="admin-queue-heading">
        <div>
          <span className="eyebrow">Moderation queue</span>
          <h2>{dashboardTiles.find((tile) => tile.key === tab)?.label}</h2>
        </div>
      </div>
      {tab === "listings" ? (
        <div className="moderation-filters">
        <label className="moderation-filter">Moderation status
          <select value={listingStatus} onChange={(event) => setListingStatus(event.target.value)}>
            <option value="pending_review">Pending review</option>
            <option value="published">Published</option>
            <option value="rejected">Rejected</option>
            <option value="hidden">Hidden</option>
            <option value="removed">Removed</option>
            <option value="all">All listings</option>
          </select>
        </label>
        <label className="moderation-filter">Item status
          <select value={availabilityFilter} onChange={(event) => setAvailabilityFilter(event.target.value)}>
            <option value="all">Open and resolved</option>
            <option value="open">Open only</option>
            <option value="resolved">Resolved only</option>
          </select>
        </label>
        </div>
      ) : null}
      <ErrorMessage>{error}</ErrorMessage>
      <SuccessMessage>{actionNotice}</SuccessMessage>
      {loading ? <p className="empty-state">Loading moderation queue…</p> : null}
      {!loading && tab === "listings" ? (
        <div className="managed-list">
          {!visibleListings.length ? <div className="empty-state"><b>No listings in this queue.</b>{items.length ? <span>{items.length} hidden by the Item status filter.</span> : null}</div> : null}
          {visibleListings.map((item) => <ListingModerationCard key={item.id} item={item} onChanged={refresh} />)}
        </div>
      ) : null}
      {!loading && tab === "edits" ? (
        <div className="managed-list">
          {!revisions.length ? <div className="empty-state"><b>No pending edits.</b></div> : null}
          {revisions.map((revision) => <RevisionModerationCard key={revision.id} revision={revision} onChanged={refresh} />)}
        </div>
      ) : null}
      {!loading && tab === "chats" ? (
        <div className="managed-list">
          {!reports.length ? <div className="empty-state"><b>No open chat reports.</b></div> : null}
          {reports.map((report) => <ChatReportCard key={report.id} report={report} onChanged={refresh} />)}
        </div>
      ) : null}
      {!loading && tab === "listingReports" ? (
        <div className="managed-list">
          {!listingReports.length ? <div className="empty-state"><b>No open listing reports.</b></div> : null}
          {listingReports.map((report) => <ListingReportCard key={report.id} report={report} onChanged={refresh} />)}
        </div>
      ) : null}
    </main>
  );
}

function Footer() {
  return <footer className="site-footer"><div className="page-width footer-inner"><Link className="brand" to="/"><span className="brand-mark"></span><span>ReFound</span></Link><span className="footer-meta">Zamboanga Peninsula Polytechnic State University · Lost and found</span></div></footer>;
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
  const showMobileFab = !isFullScreenChat && !["/report", "/sign-in", "/staff"].includes(location.pathname);
  const { unreadChatCount, chatNotification, dismissChatNotification } = useUnreadChatCount();

  useEffect(() => {
    if (!isFullScreenChat) return undefined;

    const viewport = window.visualViewport;
    let frame = 0;
    function updateChatViewport() {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        const height = viewport?.height || window.innerHeight;
        const top = viewport?.offsetTop || 0;
        document.documentElement.style.setProperty("--chat-visual-height", `${height}px`);
        document.documentElement.style.setProperty("--chat-visual-top", `${top}px`);
      });
    }

    updateChatViewport();
    viewport?.addEventListener("resize", updateChatViewport);
    viewport?.addEventListener("scroll", updateChatViewport);
    window.addEventListener("resize", updateChatViewport);
    return () => {
      window.cancelAnimationFrame(frame);
      viewport?.removeEventListener("resize", updateChatViewport);
      viewport?.removeEventListener("scroll", updateChatViewport);
      window.removeEventListener("resize", updateChatViewport);
      document.documentElement.style.removeProperty("--chat-visual-height");
      document.documentElement.style.removeProperty("--chat-visual-top");
    };
  }, [isFullScreenChat]);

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
      {!isFullScreenChat ? (
        <Header
          unreadChatCount={unreadChatCount}
          chatNotification={chatNotification}
          dismissChatNotification={dismissChatNotification}
        />
      ) : null}
      <Routes>
        <Route path="/" element={<BrowsePage />} />
        <Route path="/browse" element={<BrowsePage />} />
        <Route path="/report" element={<RequireAccountSignIn><ReportPage /></RequireAccountSignIn>} />
        <Route path="/manage" element={<ManagePage />} />
        <Route path="/chats" element={<ChatsPage />} />
        <Route path="/sign-in" element={<SignInPage />} />
        <Route path="/staff/login" element={<Navigate to="/sign-in" replace />} />
        <Route path="/staff" element={<StaffDashboardPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
      {showMobileFab ? (
        <Link className="mobile-fab" to="/report?type=lost" aria-label="Report Item">
          <UiIcon name="plus" />
          <span>Report Item</span>
        </Link>
      ) : null}
      {!isFullScreenChat ? <MobileBottomNav unreadChatCount={unreadChatCount} /> : null}
      {!isFullScreenChat ? <Footer /> : null}
    </>
  );
}
