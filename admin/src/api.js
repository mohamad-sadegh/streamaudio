export const SESSION_LOST_EVENT = "sa:session-lost";

function csrfToken() {
  const match = document.cookie.match(/(?:^|; )sa_csrf=([^;]*)/);
  return match ? decodeURIComponent(match[1]) : "";
}

function notifyIfSessionLost(path, status) {
  if (status !== 401) return;
  if (path.startsWith("/api/auth/login") || path.startsWith("/api/auth/me")) return;
  window.dispatchEvent(new Event(SESSION_LOST_EVENT));
}

function parseApiError(data, status) {
  const detail = data?.detail;
  const detailText = Array.isArray(detail)
    ? detail.map((d) => d?.msg || d).join("، ")
    : detail;
  const err = new Error(
    data?.error || detailText || `درخواست ناموفق بود (${status})`,
  );
  err.status = status;
  err.data = data;
  return err;
}

export async function api(path, options = {}) {
  const headers = {
    ...(options.body ? { "Content-Type": "application/json" } : {}),
    ...(options.headers || {}),
  };

  const method = (options.method || "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") {
    headers["X-CSRF-Token"] = csrfToken();
  }

  const res = await fetch(path, {
    ...options,
    headers,
    credentials: "include",
    body: options.body ? JSON.stringify(options.body) : undefined,
  });

  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }

  if (!res.ok) {
    notifyIfSessionLost(path, res.status);
    throw parseApiError(data, res.status);
  }

  return data;
}

/** Multipart upload (FormData). Do not set Content-Type — browser sets boundary. */
export async function apiForm(path, formData, options = {}) {
  const headers = { ...(options.headers || {}) };
  const method = (options.method || "POST").toUpperCase();
  if (method !== "GET" && method !== "HEAD") {
    headers["X-CSRF-Token"] = csrfToken();
  }

  const res = await fetch(path, {
    ...options,
    method,
    headers,
    credentials: "include",
    body: formData,
  });

  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }

  if (!res.ok) {
    notifyIfSessionLost(path, res.status);
    throw parseApiError(data, res.status);
  }

  return data;
}

function auditQuery(params = {}) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    search.set(key, String(value));
  }
  const qs = search.toString();
  return qs ? `?${qs}` : "";
}

export const Auth = {
  me: () => api("/api/auth/me"),
  login: (username, password) =>
    api("/api/auth/login", { method: "POST", body: { username, password } }),
  logout: () => api("/api/auth/logout", { method: "POST", body: {} }),
};

export const Publishers = {
  list: () => api("/api/publishers"),
  get: (id) => api(`/api/publishers/${id}`),
  create: (username, label) =>
    api("/api/publishers", { method: "POST", body: { username, label } }),
  update: (id, patch) =>
    api(`/api/publishers/${id}`, { method: "PATCH", body: patch }),
  setInputs: (id, inputs) =>
    api(`/api/publishers/${id}/inputs`, {
      method: "PUT",
      body: { inputs },
    }),
  setInputDesiredMode: (id, slot, mode) =>
    api(`/api/publishers/${id}/inputs/${slot}/desired-mode`, {
      method: "POST",
      body: { mode },
    }),
  setInputListenLevels: (id, slot, levels) =>
    api(`/api/publishers/${id}/inputs/${slot}/listen-levels`, {
      method: "POST",
      body: levels,
    }),
  setDesiredMode: (id, mode) =>
    api(`/api/publishers/${id}/desired-mode`, {
      method: "POST",
      body: { mode },
    }),
  setVideo: (id, { enabled, facing } = {}) =>
    api(`/api/publishers/${id}/video`, {
      method: "POST",
      body: {
        enabled: Boolean(enabled),
        ...(facing != null ? { facing } : {}),
      },
    }),
  rotate: (id) =>
    api(`/api/publishers/${id}/rotate-secret`, { method: "POST", body: {} }),
  remove: (id) => api(`/api/publishers/${id}`, { method: "DELETE" }),
  listenToken: (id, slot, kind = "audio") =>
    api(`/api/streams/${id}/listen-token`, {
      method: "POST",
      body:
        kind === "video"
          ? { kind: "video" }
          : slot == null
            ? {}
            : { slot },
    }),
  setRecordingSchedule: (id, body) =>
    api(`/api/publishers/${id}/recording-schedule`, {
      method: "PUT",
      body,
    }),
  setUploadSchedule: (id, body) =>
    api(`/api/publishers/${id}/upload-schedule`, {
      method: "PUT",
      body,
    }),
  listFiles: (id) => api(`/api/publishers/${id}/files`),
  listLibrary: () => api("/api/files"),
  downloadFileUrl: (id, fileId, play = false) =>
    `/api/publishers/${id}/files/${fileId}/download${play ? "?play=1" : ""}`,
  deleteFile: (id, fileId) =>
    api(`/api/publishers/${id}/files/${fileId}`, { method: "DELETE" }),
  deleteFiles: (id, fileIds) =>
    api(`/api/publishers/${id}/files/delete`, {
      method: "POST",
      body: { fileIds },
    }),
  syncFiles: (id) =>
    api(`/api/publishers/${id}/files/sync`, { method: "POST", body: {} }),
  fetchFiles: (id, filenames) =>
    api(`/api/publishers/${id}/files/fetch`, {
      method: "POST",
      body: { filenames },
    }),
};

export const Users = {
  list: () => api("/api/users"),
  create: (username, password) =>
    api("/api/users", { method: "POST", body: { username, password } }),
  update: (id, patch) => api(`/api/users/${id}`, { method: "PATCH", body: patch }),
  remove: (id) => api(`/api/users/${id}`, { method: "DELETE" }),
};

export const Roles = {
  list: () => api("/api/roles"),
};

export const Audit = {
  logs: (params) => api(`/api/audit/logs${auditQuery(params)}`),
  logins: (params) => api(`/api/audit/logins${auditQuery(params)}`),
  sessions: (params) => api(`/api/audit/sessions${auditQuery(params)}`),
  devices: (params) => api(`/api/audit/devices${auditQuery(params)}`),
};

export const Stt = {
  status: () => api("/api/stt/status"),
  list: (limit = 100) => api(`/api/stt/transcripts?limit=${limit}`),
  remove: (id) => api(`/api/stt/transcripts/${id}`, { method: "DELETE" }),
  transcribe: ({
    blob,
    filename,
    source = "file",
    persist = true,
    durationMs,
  }) => {
    const form = new FormData();
    const name = filename || (source === "mic" ? "mic.webm" : "audio.webm");
    form.append("audio", blob, name);
    form.append("source", source);
    form.append("persist", persist ? "true" : "false");
    if (filename) form.append("filename", filename);
    if (durationMs != null && Number.isFinite(durationMs)) {
      form.append("duration_ms", String(Math.round(durationMs)));
    }
    return apiForm("/api/stt/transcribe", form);
  },
};
