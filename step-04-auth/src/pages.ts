function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const BASE_STYLES = `
  * { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100vh;
    font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
    background: #0f172a;
    color: #e2e8f0;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 24px;
  }
  .card {
    width: 100%;
    max-width: 420px;
    background: #1e293b;
    border: 1px solid #334155;
    border-radius: 12px;
    padding: 24px;
    box-shadow: 0 20px 40px rgba(0, 0, 0, 0.35);
  }
  h1 { margin: 0 0 8px; font-size: 20px; color: #f8fafc; }
  p { margin: 0 0 16px; color: #94a3b8; font-size: 14px; line-height: 1.5; }
  label { display: block; font-size: 13px; margin: 12px 0 6px; color: #cbd5e1; }
  input, select {
    width: 100%;
    padding: 10px 12px;
    border-radius: 8px;
    border: 1px solid #475569;
    background: #0f172a;
    color: #f8fafc;
    font-size: 14px;
  }
  .tabs { display: flex; gap: 8px; margin-bottom: 16px; }
  .tab {
    flex: 1;
    padding: 8px;
    border-radius: 8px;
    border: 1px solid #334155;
    background: #0f172a;
    color: #cbd5e1;
    cursor: pointer;
    font-weight: 600;
  }
  .tab.active { background: #2563eb; border-color: #2563eb; color: #fff; }
  .btn-row { display: flex; gap: 10px; margin-top: 18px; }
  button.primary {
    width: 100%;
    padding: 10px 14px;
    border-radius: 8px;
    border: none;
    background: #2563eb;
    color: #fff;
    font-size: 14px;
    font-weight: 600;
    cursor: pointer;
    margin-top: 16px;
  }
  .btn-row button { margin-top: 0; flex: 1; }
  button.secondary {
    padding: 10px 14px;
    border-radius: 8px;
    border: 1px solid #475569;
    background: transparent;
    color: #cbd5e1;
    font-size: 14px;
    font-weight: 600;
    cursor: pointer;
  }
  .error {
    margin-top: 12px;
    padding: 10px 12px;
    border-radius: 8px;
    background: rgba(239, 68, 68, 0.15);
    border: 1px solid #ef4444;
    color: #fecaca;
    font-size: 13px;
    display: none;
  }
  .meta {
    background: #0f172a;
    border: 1px solid #334155;
    border-radius: 8px;
    padding: 12px;
    font-size: 13px;
    margin-bottom: 14px;
  }
  .meta div { margin-bottom: 4px; }
  .meta div:last-child { margin-bottom: 0; }
`;

export function renderLoginPage(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Sign in — Stockroom MCP</title>
  <style>${BASE_STYLES}</style>
</head>
<body>
  <main class="card">
    <h1>Stockroom Notes MCP</h1>
    <p>Sign in or create an account to connect your AI client to your company's notes.</p>

    <div class="tabs">
      <button type="button" id="tab-signin" class="tab active">Sign in</button>
      <button type="button" id="tab-signup" class="tab">Create account</button>
    </div>

    <form id="auth-form">
      <div id="name-group" style="display:none;">
        <label for="name">Full name</label>
        <input id="name" name="name" type="text" autocomplete="name" placeholder="Fatima Ali" />
      </div>

      <label for="email">Work email</label>
      <input id="email" name="email" type="email" required autocomplete="email" placeholder="you@company.com" />

      <label for="password">Password</label>
      <input id="password" name="password" type="password" required minlength="8" autocomplete="current-password" placeholder="At least 8 characters" />

      <button type="submit" id="submit-btn" class="primary">Sign in</button>
      <div id="error-box" class="error"></div>
    </form>
  </main>

  <script>
    const tabSignin = document.getElementById("tab-signin");
    const tabSignup = document.getElementById("tab-signup");
    const nameGroup = document.getElementById("name-group");
    const submitBtn = document.getElementById("submit-btn");
    const errorBox = document.getElementById("error-box");
    const form = document.getElementById("auth-form");
    let mode = "signin";

    function setMode(next) {
      mode = next;
      tabSignin.classList.toggle("active", mode === "signin");
      tabSignup.classList.toggle("active", mode === "signup");
      nameGroup.style.display = mode === "signup" ? "block" : "none";
      submitBtn.textContent = mode === "signup" ? "Create account & continue" : "Sign in";
      errorBox.style.display = "none";
    }

    tabSignin.addEventListener("click", () => setMode("signin"));
    tabSignup.addEventListener("click", () => setMode("signup"));

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      errorBox.style.display = "none";
      submitBtn.disabled = true;

      const email = document.getElementById("email").value.trim();
      const password = document.getElementById("password").value;
      const name = document.getElementById("name").value.trim();

      const endpoint = mode === "signup"
        ? "/api/auth/sign-up/email"
        : "/api/auth/sign-in/email";

      const oauthQuery = window.location.search.startsWith("?")
        ? window.location.search.slice(1)
        : window.location.search;

      const payload = mode === "signup"
        ? { email, password, name: name || email.split("@")[0], ...(oauthQuery ? { oauth_query: oauthQuery } : {}) }
        : { email, password, ...(oauthQuery ? { oauth_query: oauthQuery } : {}) };

      try {
        const res = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify(payload),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.message || data.error_description || "Authentication failed.");
        }

        const nextUrl = data.url || data.uri;
        if (nextUrl) {
          window.location.href = nextUrl;
          return;
        }

        if (oauthQuery) {
          const clean = new URLSearchParams(oauthQuery);
          for (const key of ["sig", "exp", "ba_iat", "ba_param", "ba_pl"]) {
            clean.delete(key);
          }
          window.location.href = "/api/auth/oauth2/authorize?" + clean.toString();
        } else {
          window.location.href = "/";
        }
      } catch (err) {
        errorBox.textContent = err.message || "Unable to sign in.";
        errorBox.style.display = "block";
        submitBtn.disabled = false;
      }
    });
  </script>
</body>
</html>`;
}

export function renderConsentPage(params: {
  userEmail: string;
  clientId: string;
  scope: string;
  organizations: Array<{ id: string; name: string; role: string }>;
  activeOrganizationId: string;
}): string {
  const orgOptions = params.organizations
    .map(
      (org) =>
        `<option value="${escapeHtml(org.id)}"${org.id === params.activeOrganizationId ? " selected" : ""}>${escapeHtml(org.name)} (${escapeHtml(org.role)})</option>`,
    )
    .join("");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Authorize Access — Stockroom MCP</title>
  <style>${BASE_STYLES}</style>
</head>
<body>
  <main class="card">
    <h1>Authorize MCP Client</h1>
    <p>Review the access details before connecting your AI assistant.</p>

    <div class="meta">
      <div><strong>Signed in as:</strong> ${escapeHtml(params.userEmail)}</div>
      <div><strong>Client:</strong> ${escapeHtml(params.clientId || "MCP Client")}</div>
      <div><strong>Scopes:</strong> ${escapeHtml(params.scope || "openid profile email notes:read notes:write")}</div>
    </div>

    <label for="org-select">Company workspace</label>
    <select id="org-select">${orgOptions}</select>

    <div class="btn-row">
      <button type="button" id="deny-btn" class="secondary">Deny</button>
      <button type="button" id="approve-btn" class="primary">Approve</button>
    </div>
    <div id="error-box" class="error"></div>
  </main>

  <script>
    const approveBtn = document.getElementById("approve-btn");
    const denyBtn = document.getElementById("deny-btn");
    const orgSelect = document.getElementById("org-select");
    const errorBox = document.getElementById("error-box");

    async function submitConsent(accept) {
      errorBox.style.display = "none";
      approveBtn.disabled = true;
      denyBtn.disabled = true;

      try {
        if (accept && orgSelect.value) {
          const activeRes = await fetch("/api/auth/organization/set-active", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "include",
            body: JSON.stringify({ organizationId: orgSelect.value }),
          });
          if (!activeRes.ok) {
            throw new Error("Could not switch active company.");
          }
        }

        const oauthQuery = window.location.search.startsWith("?")
          ? window.location.search.slice(1)
          : window.location.search;

        const res = await fetch("/api/auth/oauth2/consent", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ accept, oauth_query: oauthQuery }),
        });

        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.error_description || data.message || "Consent request failed.");
        }

        const nextUrl = data.url || data.uri;
        if (!nextUrl) {
          throw new Error("Missing redirect URL from authorization server.");
        }
        window.location.href = nextUrl;
      } catch (err) {
        errorBox.textContent = err.message || "Unable to complete authorization.";
        errorBox.style.display = "block";
        approveBtn.disabled = false;
        denyBtn.disabled = false;
      }
    }

    approveBtn.addEventListener("click", () => submitConsent(true));
    denyBtn.addEventListener("click", () => submitConsent(false));
  </script>
</body>
</html>`;
}
