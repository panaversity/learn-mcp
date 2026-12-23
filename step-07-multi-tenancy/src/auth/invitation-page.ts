// Step 07: minimal, dependency-free, self-contained HTML page for accepting an organization invitation in a browser.
//
// There is no frontend framework in this step; this is the smallest page that reuses the EXISTING Better Auth
// endpoints. It changes nothing about auth: acceptance still requires a signed-in session, a pending non-expired
// invitation, a matching (and, per config, verified) email, and no org/user id can be injected. The server sends
// no email; the invitation id arrives in the link. No secret, token or connection string is ever rendered.
import { ACCEPT_INVITATION_PAGE } from "./invitations.js";

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** Render the acceptance page. `invitationId` (from ?id= or ?invitationId=) is the only value injected; it is escaped. */
export function renderAcceptInvitationPage(invitationId: string | null): string {
  const id = invitationId ? esc(invitationId) : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Accept invitation</title>
<style>
  body{font-family:system-ui,sans-serif;max-width:34rem;margin:3rem auto;padding:0 1rem;color:#111}
  button{font-size:1rem;padding:.55rem 1rem;cursor:pointer}
  .msg{margin:1rem 0;padding:.75rem 1rem;border-radius:.4rem;border:1px solid #ccc;white-space:pre-wrap}
  .ok{border-color:#2a7;background:#eefaf1}.err{border-color:#c33;background:#fdeeee}.muted{color:#555}
  code{background:#f4f4f4;padding:.1rem .3rem;border-radius:.25rem}
</style>
</head>
<body>
<h1>Accept your invitation</h1>
<p class="muted">You must be <strong>signed in</strong> with the email address this invitation was sent to, and your
email must be <strong>verified</strong>. No company or user can be chosen here; this accepts only the invitation
named in the link.</p>

<div id="state" class="msg muted">Checking your session…</div>

<form id="accept" hidden>
  <p>Invitation id: <code id="invId">${id}</code></p>
  <button type="submit" id="acceptBtn">Accept invitation</button>
</form>

<noscript><div class="msg err">JavaScript is required to accept the invitation. You can also POST
<code>invitationId</code> to <code>${ACCEPT_INVITATION_PAGE}</code> with your session cookie.</div></noscript>

<script>
(function () {
  var params = new URLSearchParams(window.location.search);
  var invitationId = params.get("id") || params.get("invitationId") || ${id ? `"${id}"` : "null"};
  var stateEl = document.getElementById("state");
  var form = document.getElementById("accept");
  var invEl = document.getElementById("invId");
  var base = ""; // same origin
  var callback = window.location.pathname + window.location.search;

  function show(kind, text) { stateEl.className = "msg " + kind; stateEl.textContent = text; }

  if (!invitationId) { show("err", "Missing invitation id. Open the full invitation link."); return; }
  if (invEl) invEl.textContent = invitationId;

  fetch(base + "/api/auth/get-session", { credentials: "same-origin" })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (session) {
      if (!session || !session.user) {
        show("err", "You are not signed in. Sign in with the invited email, then return to this page.");
        var link = document.createElement("a");
        link.href = base + "/sign-in?callbackURL=" + encodeURIComponent(callback);
        link.textContent = "Go to sign in";
        stateEl.appendChild(document.createElement("br"));
        stateEl.appendChild(link);
        return;
      }
      show("muted", "Signed in as " + session.user.email + ".");
      form.hidden = false;
    })
    .catch(function () { show("err", "Could not check your session. Try again."); });

  form.addEventListener("submit", function (ev) {
    ev.preventDefault();
    var btn = document.getElementById("acceptBtn");
    if (btn) btn.disabled = true;
    show("muted", "Accepting…");
    fetch(base + "${ACCEPT_INVITATION_PAGE}", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ invitationId: invitationId })
    })
      .then(function (r) { return r.json().then(function (b) { return { status: r.status, body: b }; }); })
      .then(function (res) {
        if (res.body && res.body.ok) {
          show("ok", "You have joined the company. Reconnect your MCP client and select the company.");
          form.hidden = true;
        } else {
          var msg = (res.body && res.body.message) ? res.body.message : "Could not accept invitation.";
          var code = (res.body && res.body.code) ? (" [" + res.body.code + "]") : "";
          show("err", msg + code);
          if (btn) btn.disabled = false;
        }
      })
      .catch(function () { show("err", "Network error. Try again."); if (btn) btn.disabled = false; });
  });
})();
</script>
</body>
</html>`;
}
