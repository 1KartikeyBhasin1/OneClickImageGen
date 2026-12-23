/**
 * The cookie that carries the Prometrix access token to this server.
 *
 * The token lives in localStorage, where the Prometrix shell puts it, and
 * fetches send it as `Authorization: Bearer`. But a page load, an <img> and a
 * download link cannot set headers, so the browser also copies the token into
 * this cookie. The server accepts the cookie only on GET and HEAD: anything
 * that changes state must carry the header, which a cross-site form cannot.
 */
export const TOKEN_COOKIE = "prometrix_access_token";

export const PROMETRIX_ORIGIN = "https://prometrix.ai";
