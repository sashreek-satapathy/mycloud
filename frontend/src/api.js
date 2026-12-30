// Same-origin client for the MyCloud FastAPI backend (see root README "API contract").

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function csrfToken() {
  const m = document.cookie.match(/(?:^|;\s*)mycloud_csrf=([^;]+)/);
  return m ? decodeURIComponent(m[1]) : "";
}

let onUnauthorized = () => {};
export function setUnauthorizedHandler(fn) {
  onUnauthorized = fn;
}

function detailText(data, status) {
  const d = data && typeof data === "object" ? data.detail : null;
  if (typeof d === "string" && d) return d;
  if (Array.isArray(d) && d.length) return "Some of the details you entered are not valid.";
  return `Request failed (${status})`;
}

async function request(method, url, json) {
  const headers = {};
  if (method !== "GET") headers["X-CSRF-Token"] = csrfToken();
  const init = { method, headers, credentials: "same-origin" };
  if (json !== undefined) {
    headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(json);
  }
  let res;
  try {
    res = await fetch(url, init);
  } catch {
    throw new ApiError(0, "Cannot reach the server. Check that MyCloud is running.");
  }
  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  if (!res.ok) {
    if (res.status === 401 && !url.endsWith("/auth/login")) onUnauthorized();
    throw new ApiError(res.status, detailText(data, res.status));
  }
  return data;
}

const q = (s) => encodeURIComponent(s);

export const api = {
  health: () => request("GET", "/api/health"),
  me: () => request("GET", "/api/auth/me"),
  login: (account_id, password) => request("POST", "/api/auth/login", { account_id, password }),
  logout: () => request("POST", "/api/auth/logout"),
  list: (path) => request("GET", `/api/files?path=${q(path)}`),
  search: (term) => request("GET", `/api/files/search?q=${q(term)}`),
  inspect: (paths) => request("POST", "/api/files/inspect", { paths }),
  remove: (paths) => request("POST", "/api/files/delete", { paths }),
  rename: (path, new_name) => request("POST", "/api/files/rename", { path, new_name }),
  move: (paths, destination) => request("POST", "/api/files/move", { paths, destination }),
  copy: (paths, destination) => request("POST", "/api/files/copy", { paths, destination }),
  trash: () => request("GET", "/api/trash"),
  restore: (id) => request("POST", `/api/trash/${q(id)}/restore`),
  purge: (id) => request("DELETE", `/api/trash/${q(id)}`),
  emptyTrash: () => request("DELETE", "/api/trash"),
  createFolder: (path) => request("POST", "/api/files/folders", { path }),
  share: (path, expires_in_hours) => request("POST", "/api/shares", { path, expires_in_hours }),
  users: () => request("GET", "/api/admin/users"),
  createUser: (password, quota_bytes) => request("POST", "/api/admin/users", { password, quota_bytes }),
  downloadUrl: (path) => `/api/files/download?path=${q(path)}`,
  previewUrl: (path) => `/api/files/preview?path=${q(path)}`,
  zipUrl: (paths) => `/api/files/zip?${paths.map((p) => `path=${q(p)}`).join("&")}`,
};

// ───────── Chunked, resumable upload ─────────
// Each chunk is its own small request (16 MiB by default), so a file of any size stays
// under Cloudflare's 100 MB request cap, and a dropped connection resumes where it stopped.

const MAX_RETRIES = 6;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function putChunk(uploadId, offset, blob, onSent) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", `/api/files/uploads/${encodeURIComponent(uploadId)}?offset=${offset}`);
    xhr.withCredentials = true;
    xhr.setRequestHeader("X-CSRF-Token", csrfToken());
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onSent?.(e.loaded);
    };
    xhr.onerror = () => reject(new ApiError(0, "Connection lost during upload."));
    xhr.ontimeout = () => reject(new ApiError(0, "Upload timed out."));
    xhr.onload = () => {
      let data = null;
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        /* non-JSON error body (for example from a proxy) */
      }
      if (xhr.status >= 200 && xhr.status < 300) return resolve(data);
      if (xhr.status === 401) onUnauthorized();
      reject(new ApiError(xhr.status, detailText(data, xhr.status)));
    };
    xhr.send(blob);
  });
}

export async function uploadFile(file, path, onProgress) {
  const start = await request("POST", "/api/files/uploads", {
    path,
    filename: file.name,
    size: file.size,
  });
  const id = start.upload_id;
  const chunkSize = start.chunk_size;
  let offset = 0;
  let failures = 0;
  onProgress?.(0);

  while (offset < file.size) {
    const end = Math.min(offset + chunkSize, file.size);
    try {
      await putChunk(id, offset, file.slice(offset, end), (sent) =>
        onProgress?.((offset + sent) / file.size)
      );
      offset = end;
      failures = 0;
      onProgress?.(offset / file.size);
    } catch (e) {
      // Client errors (quota, size, auth) will not fix themselves: stop and clean up.
      // 409 means our offset is stale, so we re-sync below like any transient failure.
      const fatal = e.status >= 400 && e.status < 500 && e.status !== 409 && e.status !== 408;
      if (fatal) {
        request("DELETE", `/api/files/uploads/${encodeURIComponent(id)}`).catch(() => {});
        throw e;
      }
      if (++failures > MAX_RETRIES) throw e;
      await sleep(Math.min(1000 * 2 ** failures, 15000));
      try {
        const st = await request("GET", `/api/files/uploads/${encodeURIComponent(id)}`);
        offset = st.received; // continue from whatever the server actually has
      } catch (e2) {
        if (e2.status >= 400 && e2.status < 500) throw e2;
      }
    }
  }
  onProgress?.(1);
  return request("POST", `/api/files/uploads/${encodeURIComponent(id)}/complete`);
}
