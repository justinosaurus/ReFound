// Minimal Firebase Auth client (email + password only) using the Identity Toolkit REST API.
// Firebase stores ONLY the email and password. Usernames, names, roles and sessions stay in MySQL.
// Requires Node 18+ (global fetch) and FIREBASE_API_KEY in server/.env.
const endpointBase = "https://identitytoolkit.googleapis.com/v1/accounts";

function firebaseError(code, status) {
  const error = new Error("Email verification service is unavailable.");
  error.firebaseCode = code;
  error.status = 502;

  if (code === "EMAIL_EXISTS") {
    error.message = "An account already uses this email. Sign in instead.";
    error.status = 409;
  } else if (code === "WEAK_PASSWORD") {
    error.message = "Password must be at least 6 characters.";
    error.status = 400;
  } else if (["INVALID_LOGIN_CREDENTIALS", "INVALID_PASSWORD", "EMAIL_NOT_FOUND", "INVALID_EMAIL"].includes(code)) {
    error.message = "Username, email, or password is incorrect.";
    error.status = 401;
    error.badCredentials = true;
  } else if (code === "TOO_MANY_ATTEMPTS_TRY_LATER") {
    error.message = "Too many attempts. Try again later.";
    error.status = 429;
  } else if (code === "USER_DISABLED") {
    error.message = "This account has been disabled.";
    error.status = 403;
  }
  return error;
}

async function call(endpoint, body) {
  const apiKey = process.env.FIREBASE_API_KEY;
  if (!apiKey) throw new Error("FIREBASE_API_KEY is not set in server/.env.");

  const response = await fetch(`${endpointBase}:${endpoint}?key=${encodeURIComponent(apiKey)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const code = String(data?.error?.message || "UNKNOWN").split(" ")[0];
    throw firebaseError(code, response.status);
  }
  return data;
}

// Creates the Firebase user. Returns { uid, idToken }.
async function signUp(email, password) {
  const data = await call("signUp", { email, password, returnSecureToken: true });
  return { uid: data.localId, idToken: data.idToken };
}

// Checks email + password. Returns { uid, idToken }. Throws error.badCredentials on a wrong login.
async function signIn(email, password) {
  const data = await call("signInWithPassword", { email, password, returnSecureToken: true });
  return { uid: data.localId, idToken: data.idToken };
}

function frontendUrl() {
  return (process.env.FRONTEND_URL || "http://localhost:5173").replace(/\/$/, "");
}

// Sends an email-action request with a "continue" link back to the app. If Firebase rejects the
// continue URL (domain not under Authentication > Settings > Authorized domains), the email is
// still sent, just without the link back to the app.
async function sendActionEmail(body, continueUrl) {
  try {
    await call("sendOobCode", { ...body, continueUrl });
  } catch (error) {
    if (!["UNAUTHORIZED_DOMAIN", "INVALID_CONTINUE_URI", "MISSING_CONTINUE_URI"].includes(error.firebaseCode)) {
      throw error;
    }
    console.warn(`Firebase rejected continue URL ${continueUrl} (${error.firebaseCode}). Add its domain to Authorized domains.`);
    await call("sendOobCode", body);
  }
}

async function sendVerificationEmail(idToken) {
  await sendActionEmail(
    { requestType: "VERIFY_EMAIL", idToken },
    process.env.FIREBASE_VERIFY_CONTINUE_URL || `${frontendUrl()}/sign-in?verified=1`,
  );
}

// Firebase owns the password, so resetting it there is all that is needed (nothing to sync to MySQL).
async function sendPasswordReset(email) {
  await sendActionEmail(
    { requestType: "PASSWORD_RESET", email },
    process.env.FIREBASE_RESET_CONTINUE_URL || `${frontendUrl()}/sign-in?reset=1`,
  );
}

async function isEmailVerified(idToken) {
  const data = await call("lookup", { idToken });
  return Boolean(data.users?.[0]?.emailVerified);
}

// Best-effort cleanup if the database insert fails after the Firebase user was created.
async function deleteUser(idToken) {
  try {
    await call("delete", { idToken });
  } catch (error) {
    console.error("Could not clean up Firebase user.", error.firebaseCode || error.message);
  }
}

module.exports = { signUp, signIn, sendVerificationEmail, sendPasswordReset, isEmailVerified, deleteUser };
