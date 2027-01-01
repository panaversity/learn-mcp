const HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "content-security-policy":
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};

const STYLE =
  "<style>body{font-family:system-ui,sans-serif;max-width:380px;margin:48px auto;padding:0 16px}" +
  "input,button{width:100%;padding:10px;margin:6px 0;font-size:16px;box-sizing:border-box}" +
  ".err{color:#b00020}.ok{color:#146c2e}</style>";

// Posts to Better Auth. oauth_query is the signed query string of this page; Better Auth uses it to
// continue the authorization flow once the session exists (or the consent is answered).
const COMMON_SCRIPT =
  "const $ = (id) => document.getElementById(id);" +
  "const q = location.search.substring(1);" +
  "async function post(path, body) {" +
  "  const res = await fetch('/api/auth/' + path, { method: 'POST', credentials: 'same-origin'," +
  "    headers: { 'content-type': 'application/json' }, body: JSON.stringify(Object.assign({}, body, { oauth_query: q })) });" +
  "  let data = null; try { data = await res.json(); } catch (e) {}" +
  "  return { ok: res.ok, data: data };" +
  "}" +
  "function go(data) {" +
  "  const url = data && (data.url || data.redirect_uri || data.redirectURI);" +
  "  if (typeof url === 'string' && /^(https?:\\/\\/|\\/)/.test(url)) { location.href = url; return true; }" +
  "  return false;" +
  "}";

export function signInPage(): Response {
  const html =
    "<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'>" +
    "<title>Sign in to Stockroom</title>" + STYLE + "</head><body>" +
    "<h1 id='title'>Sign in</h1>" +
    "<form id='f'>" +
    "<input id='name' placeholder='Your name' autocomplete='name' hidden>" +
    "<input id='email' type='email' placeholder='Email' autocomplete='email' required>" +
    "<input id='password' type='password' placeholder='Password (8+ characters)' autocomplete='current-password' minlength='8' required>" +
    "<button id='submit' type='submit'>Sign in</button>" +
    "</form>" +
    "<p><a href='#' id='toggle'>Create an account</a></p>" +
    "<p id='msg' class='err' role='alert'></p>" +
    "<script>" + COMMON_SCRIPT +
    "let signUp = false;" +
    "$('toggle').onclick = (e) => { e.preventDefault(); signUp = !signUp;" +
    "  $('name').hidden = !signUp; $('name').required = signUp;" +
    "  $('title').textContent = signUp ? 'Create account' : 'Sign in';" +
    "  $('submit').textContent = signUp ? 'Create account' : 'Sign in';" +
    "  $('toggle').textContent = signUp ? 'I already have an account' : 'Create an account'; };" +
    "$('f').onsubmit = async (e) => { e.preventDefault(); $('msg').className = 'err'; $('msg').textContent = '';" +
    "  const body = { email: $('email').value, password: $('password').value };" +
    "  if (signUp) body.name = $('name').value;" +
    "  const r = await post(signUp ? 'sign-up/email' : 'sign-in/email', body);" +
    "  if (!r.ok) { $('msg').textContent = (r.data && r.data.message) || 'Something went wrong.'; return; }" +
    "  if (!go(r.data)) { $('msg').className = 'ok'; $('msg').textContent = 'Signed in. You can go back to the app.'; } };" +
    "</script></body></html>";
  return new Response(html, { headers: HEADERS });
}

export function consentPage(): Response {
  const html =
    "<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'>" +
    "<title>Allow access</title>" + STYLE + "</head><body>" +
    "<h1>Allow access?</h1>" +
    "<p>An app wants to use your Stockroom notes.</p>" +
    "<p>App address: <strong id='who'></strong></p>" +
    "<p>It asks for: <strong id='scopes'></strong></p>" +
    "<button id='allow'>Allow</button><button id='deny'>Deny</button>" +
    "<p id='msg' class='err' role='alert'></p>" +
    "<script>" + COMMON_SCRIPT +
    "const params = new URLSearchParams(location.search);" +
    "let host = params.get('client_id') || 'unknown app'; try { host = new URL(host).hostname; } catch (e) {}" +
    "$('who').textContent = host;" +
    "$('scopes').textContent = (params.get('scope') || '').split(' ').filter(Boolean).join(', ') || 'basic access';" +
    "async function answer(accept) { $('msg').textContent = '';" +
    "  const r = await post('oauth2/consent', { accept: accept });" +
    "  if (!r.ok) { $('msg').textContent = (r.data && r.data.message) || 'Something went wrong.'; return; }" +
    "  if (!go(r.data)) { $('msg').className = 'ok'; $('msg').textContent = 'Done. You can go back to the app.'; } }" +
    "$('allow').onclick = () => answer(true); $('deny').onclick = () => answer(false);" +
    "</script></body></html>";
  return new Response(html, { headers: HEADERS });
}