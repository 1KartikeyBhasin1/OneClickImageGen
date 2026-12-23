# Admin-only authentication for a Prometrix agent

How to put an agent behind Prometrix sign-in so that **only Prometrix app admins**
can use it. This is the scheme the Visibility Report Generator uses
(`prometrix/auth.py`, `prometrix/server.py`, `prometrix/ui/_app.js`). Follow it
to add the same gate to another agent.

---

## 1. The rule

The agent does not own identity. Prometrix issues the JWT. The agent asks
Prometrix one question, and then applies one rule of its own:

1. **Who is this token, and may this tenant use this agent?** The agent calls
   `GET https://prometrix.ai/api/v1/users/me` with the browser's bearer token and
   its `Referer`.
2. **Is this user an app admin?** The agent admits the user only if
   `"is_app_admin": true`.

> **Do not use `role`.** Every tenant owner is `"role": "Admin"` of their own
> tenant, so `role` says nothing about access to this agent. Only
> `is_app_admin` separates a Prometrix admin from a customer.

Two real `/users/me` responses:

```jsonc
// Allowed: Prometrix app admin
{ "full_name": "Aakash", "role": "Admin", "is_app_admin": true,  "tenant_id": "a405…", ... }

// Refused: a customer's tenant admin
{ "full_name": "Info Kreohealth", "role": "Admin", "is_app_admin": false, "tenant_id": "e615…", ... }
```

The full response has these fields: `id`, `full_name`, `email`, `role`,
`avatar_initials`, `tenant_id`, `is_verified`, `is_app_admin`, `created_at`,
`agent_id`, `agent_plan_code`, `agent_plan_name`, `agent_access_source`.
Read only the fields you need, and ignore unknown ones, so that a new field
from Prometrix does not break parsing.

---

## 2. Outcomes

| Situation | Agent answers | Browser does |
|---|---|---|
| `STATUS=development` | Static dev user (with `is_app_admin: true`); Prometrix is not called | Works with no token |
| No `Authorization: Bearer` header | `401 {"code": "unauthenticated"}` + `WWW-Authenticate: Bearer` | Refreshes once, then goes to `https://prometrix.ai/dashboard` |
| Prometrix `200`, `is_app_admin: true` | Request proceeds | Normal |
| Prometrix `200`, `is_app_admin: false` | `403 {"code": "admin_required"}` | Goes to `https://prometrix.ai/` |
| Prometrix `403` | `403 {"code": "agent_access_denied"}` | Goes to `https://prometrix.ai/dashboard` |
| Prometrix any other status | `401 {"code": "unauthenticated"}` | Refreshes once, then goes to the dashboard |
| Prometrix unreachable or timed out | `401 {"code": "unauthenticated"}` | Refreshes once, then goes to the dashboard |

Authentication **fails closed**: if Prometrix is down, nobody gets in.

---

## 3. Backend

### 3.1 Settings

```ini
# Exactly "development" skips auth and serves the static dev user.
# Any other value, including a typo or an empty string, enforces auth.
STATUS=development

PROMETRIX_AUTH_URL=https://prometrix.ai/api/v1/users/me
AUTH_CACHE_TTL_SECONDS=60
# Sent when the browser sends no Referer. Its FIRST PATH SEGMENT must be this
# agent's slug as registered in Prometrix.
PROMETRIX_AGENT_REFERER=https://prometrix.ai/<agent-slug>

DEV_USER_ID=
DEV_USER_NAME=
DEV_USER_EMAIL=
DEV_USER_ROLE=Admin
DEV_USER_INITIALS=
DEV_TENANT_ID=
```

Only the exact value `development` (compared after trimming and lowercasing) may
turn on the bypass. Then a misspelled `STATUS` on a server enforces auth instead
of opening the agent to everyone. Log a loud warning at startup whenever the
bypass is on.

### 3.2 Validation (framework-agnostic)

This is the core logic, in Python with `httpx`. It does not depend on a web
framework: it takes the request headers and either returns a user or raises
`AuthError(status, body)`.

```python
import hashlib, threading, time
from dataclasses import dataclass
from typing import Any, Mapping
import httpx

class AuthError(Exception):
    def __init__(self, status: int, body: dict[str, Any]):
        super().__init__(body.get("error", ""))
        self.status, self.body = status, body

def _unauthorized(msg: str) -> AuthError:
    return AuthError(401, {"error": msg, "code": "unauthenticated"})

@dataclass(frozen=True)
class CurrentUser:
    id: str; full_name: str; email: str; role: str; avatar_initials: str
    tenant_id: str; is_verified: bool; is_app_admin: bool; created_at: str

    @classmethod
    def from_payload(cls, d: Mapping[str, Any]) -> "CurrentUser":
        return cls(id=str(d.get("id") or ""), full_name=str(d.get("full_name") or ""),
                   email=str(d.get("email") or ""), role=str(d.get("role") or ""),
                   avatar_initials=str(d.get("avatar_initials") or ""),
                   tenant_id=str(d.get("tenant_id") or ""),
                   is_verified=bool(d.get("is_verified")),
                   is_app_admin=bool(d.get("is_app_admin")),
                   created_at=str(d.get("created_at") or ""))

def bypass_active() -> bool:
    return SETTINGS.status.strip().lower() == "development"

def dev_user() -> CurrentUser:
    return CurrentUser(id=SETTINGS.dev_user_id, full_name=SETTINGS.dev_user_name,
                       email=SETTINGS.dev_user_email, role=SETTINGS.dev_user_role,
                       avatar_initials=SETTINGS.dev_user_initials,
                       tenant_id=SETTINGS.dev_tenant_id, is_verified=True,
                       is_app_admin=True, created_at="2026-01-01T00:00:00+00:00")

# {sha256(token|referer): (user, expires_at)}, per process, guarded by a lock.
_cache: dict[str, tuple[CurrentUser, float]] = {}
_lock = threading.Lock()
_PRUNE_AT = 1024

def _remember(key: str, user: CurrentUser) -> None:
    now = time.time()
    with _lock:
        if len(_cache) >= _PRUNE_AT:          # every refresh mints a new token
            for k in [k for k, (_, exp) in _cache.items() if exp <= now]:
                del _cache[k]
        _cache[key] = (user, now + SETTINGS.auth_cache_ttl_seconds)

def _validate(token: str, referer: str) -> CurrentUser:
    key = hashlib.sha256(f"{token}|{referer}".encode()).hexdigest()
    with _lock:
        hit = _cache.get(key)
    if hit and hit[1] > time.time():
        return hit[0]
    headers = {"Authorization": f"Bearer {token}"}
    if referer:
        headers["Referer"] = referer
    try:
        resp = httpx.get(SETTINGS.prometrix_auth_url, headers=headers, timeout=10.0)
    except httpx.RequestError as exc:
        raise _unauthorized("Authentication failed") from exc
    if resp.status_code == 403:
        raise AuthError(403, {"error": "You don't have access to this agent.",
                              "code": "agent_access_denied"})
    if resp.status_code != 200:
        raise _unauthorized("Authentication failed")
    try:
        user = CurrentUser.from_payload(resp.json())
    except ValueError as exc:
        raise _unauthorized("Authentication failed") from exc
    _remember(key, user)
    return user

def _bearer(headers: Mapping[str, str]) -> str:
    scheme, _, token = (headers.get("Authorization") or "").strip().partition(" ")
    return token.strip() if scheme.lower() == "bearer" else ""

def referer_of(headers: Mapping[str, str]) -> str:
    return (headers.get("Referer") or "").strip() or SETTINGS.prometrix_agent_referer

def current_user(headers: Mapping[str, str]) -> CurrentUser:
    if bypass_active():
        return dev_user()
    token = _bearer(headers)
    if not token:
        raise _unauthorized("Authentication required")
    return _validate(token, referer_of(headers))

def require_admin(headers: Mapping[str, str]) -> CurrentUser:
    user = current_user(headers)
    if not user.is_app_admin:                 # NOT user.role
        raise AuthError(403, {"error": "Only a Prometrix admin can use this agent.",
                              "code": "admin_required"})
    return user
```

Why it is built this way:

- **The Referer is forwarded.** Prometrix reads the agent slug from the first
  path segment of the Referer and enforces per-agent access with it. Without the
  Referer, Prometrix cannot tell which agent is calling and skips that check.
  `PROMETRIX_AGENT_REFERER` covers requests that arrive without one (a stripped
  header, a WebSocket handshake).
- **The cache key hashes token and Referer together.** Access depends on both.
  A key on the token alone would let one agent's verdict leak into another.
- **The cache lasts 60 s.** A revoked token keeps working for up to that long.
  Lower `AUTH_CACHE_TTL_SECONDS` if that matters more than Prometrix load.
- **The cache uses a lock** because threaded servers handle requests in
  parallel. Asyncio code can drop the lock; use `httpx.AsyncClient` there.

### 3.3 Wiring it in

Gate **every data route**. Leave open only routes that carry no data: the page
shell, static JS/CSS and the favicon. Gate the health route too if it reveals
the database host or the queue size. Add `GET /api/me` so the frontend can
check access before it shows anything.

**Stdlib `http.server`** (the Visibility Report Generator's way):

```python
def _authorize(self):
    try:
        return auth.require_admin(self.headers)
    except auth.AuthError as exc:
        extra = {"WWW-Authenticate": "Bearer"} if exc.status == 401 else None
        self._send(exc.status, json.dumps(exc.body).encode(), "application/json", extra)
        return None

def _get(self):
    path = self._route()
    if path in ("/", "/index.html"): return self._send_page()
    if path.startswith("/ui/"):      return self._file(...)
    if not path.startswith("/api/"): return self._error(404, "not found")
    user = self._authorize()
    if user is None: return
    if path == "/api/me": return self._json(user.__dict__)
    ...

def _post(self):
    if self._authorize() is None: return
    ...
```

**FastAPI**: wrap the same functions in dependencies and keep the
`{"code": ...}` body shape the frontend expects:

```python
from fastapi import Depends, HTTPException, Request

def _http(exc: auth.AuthError) -> HTTPException:
    headers = {"WWW-Authenticate": "Bearer"} if exc.status == 401 else None
    return HTTPException(exc.status, detail=exc.body, headers=headers)

def get_admin(request: Request) -> auth.CurrentUser:
    try:
        return auth.require_admin(request.headers)
    except auth.AuthError as exc:
        raise _http(exc)

router = APIRouter(dependencies=[Depends(get_admin)])   # gate a whole router
```

FastAPI nests the body under `detail`, so the frontend reads
`body.detail.code` instead of `body.code` (see §4). The blocking `httpx.get`
call is fine in a plain `def` dependency. In an `async def` dependency, use
`httpx.AsyncClient` instead.

**WebSockets**: browsers cannot set headers on a handshake, so pass the token
as `?token=` and build a headers mapping from it before calling
`require_admin`. Also check the `Origin` header yourself, because CORS
middleware does not cover WebSockets.

---

## 4. Frontend

The Prometrix shell puts the tokens in `localStorage`
(`prometrix_access_token` and `prometrix_refresh_token`). The agent only reads
them, and writes them back after a refresh. There is no login form.

```js
const PROMETRIX_ORIGIN = "https://prometrix.ai";
const getToken = () => localStorage.getItem("prometrix_access_token") || "";
const getRefreshToken = () => localStorage.getItem("prometrix_refresh_token") || "";
const redirectToDashboard = () => { location.href = PROMETRIX_ORIGIN + "/dashboard"; };
const redirectToHome = () => { location.href = PROMETRIX_ORIGIN + "/"; };

// One refresh shared by every request that got a 401 at the same moment.
let refreshing = null;
function tryRefresh() {
  if (!refreshing) {
    refreshing = (async () => {
      const refresh_token = getRefreshToken();
      if (!refresh_token) throw new Error("No refresh token");
      const res = await fetch(PROMETRIX_ORIGIN + "/api/v1/auth/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refresh_token })
      });
      if (!res.ok) throw new Error("Refresh failed");
      const data = await res.json();
      localStorage.setItem("prometrix_access_token", data.access_token);
      if (data.refresh_token) localStorage.setItem("prometrix_refresh_token", data.refresh_token);
      return data.access_token;
    })().finally(() => { refreshing = null; });
  }
  return refreshing;
}

class AuthStop extends Error {}   // thrown after a redirect; callers stay quiet

async function authedFetch(input, options = {}, retried = false) {
  const headers = { ...(options.headers || {}) };
  const token = getToken();
  if (token) headers.Authorization = "Bearer " + token;
  const res = await fetch(input, { ...options, headers });
  if (res.status === 401) {
    if (!retried) {
      try { await tryRefresh(); } catch { redirectToDashboard(); throw new AuthStop(); }
      return authedFetch(input, options, true);
    }
    redirectToDashboard(); throw new AuthStop();
  }
  if (res.status === 403) {
    const body = await res.clone().json().catch(() => ({}));
    const code = body.code ?? body.detail?.code;          // stdlib vs FastAPI shape
    if (code === "agent_access_denied") { redirectToDashboard(); throw new AuthStop(); }
    if (code === "admin_required")      { redirectToHome();      throw new AuthStop(); }
  }
  return res;
}
```

Rules for the rest of the frontend:

- **Guard on boot.** Call `/api/me` before rendering or polling anything. If it
  throws `AuthStop`, stop: the browser is already being redirected.
- **Every request goes through `authedFetch`.** This includes polling, form
  posts and uploads.
- **Plain links and `location.href` cannot send the token.** A download link
  for a PDF or CSV that points at a gated route will get a 401. Fetch the file
  with `authedFetch` and hand it to the browser as a blob:

  ```js
  const res = await authedFetch(fileUrl);
  const name = (res.headers.get("Content-Disposition")?.match(/filename="([^"]+)"/) || [])[1] || "file";
  const href = URL.createObjectURL(await res.blob());
  const a = Object.assign(document.createElement("a"), { href, download: name });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 10000);
  ```

  Remember `e.preventDefault()` when the trigger is an `<a href="#">`.
- In `catch` blocks, ignore `AuthStop`, so that no error message flashes while
  the browser redirects.

---

## 5. Tests to carry over

Mock `httpx.get` and check each case:

- [ ] `is_app_admin: true` passes, and the token **and** the Referer reach Prometrix.
- [ ] With no Referer, `PROMETRIX_AGENT_REFERER` is sent.
- [ ] `role: "Admin"` with `is_app_admin: false` gives `403 admin_required`.
- [ ] With no token, the answer is `401`, and Prometrix is never called.
- [ ] Prometrix `403` gives `403 agent_access_denied`.
- [ ] Prometrix `500` and a connection error both give `401`.
- [ ] A second call with the same token and Referer is a cache hit; a different
      Referer is a cache miss.
- [ ] Only `development` bypasses; `staging`, an empty string and `devel` do not.
- [ ] Through the real server: the page shell is open, `/api/*` without a token
      gets 401, a non-admin gets 403 `admin_required`, and an admin gets `/api/me`.

---

## 6. Checklist for the new agent

1. Find the agent's slug in Prometrix. Set `PROMETRIX_AGENT_REFERER` to
   `https://prometrix.ai/<slug>`, and make sure the agent is served under
   `/<slug>/`, so the browser's own Referer carries the slug too.
2. Add the settings from §3.1. Keep `STATUS=development` locally and set
   `STATUS=production` on the server.
3. Add the validation module (§3.2) and gate every data route (§3.3). Add
   `/api/me`.
4. Swap every `fetch` in the frontend for `authedFetch`, add the boot guard, and
   convert file downloads to blobs (§4).
5. Allow `https://prometrix.ai` in the page's CSP `connect-src`, if it has one:
   the token refresh is a cross-origin call.
6. Port the tests (§5).
7. Check on the server with a real admin account and a real non-admin account.
   The admin sees the app; the non-admin lands on `https://prometrix.ai/`.
