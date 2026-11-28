export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    public details: Record<string, unknown> = {},
  ) {
    super(code);
    this.name = 'ApiError';
  }
}

/** The server could not be reached (fetch failed, 5xx, or timeout). Safe to retry. */
export class NetworkError extends Error {
  constructor(message = 'Sin conexión con el servidor') {
    super(message);
    this.name = 'NetworkError';
  }
}

export const TOKEN_KEY = 'token';
export const TIMEOUT_MS = 8000;
/** Photos from a phone camera can be several MB. */
export const UPLOAD_TIMEOUT_MS = 60000;

let unauthorizedHandler: (() => void) | null = null;

/** Called when a request made with a token gets 401 (session expired or revoked). */
export function onUnauthorized(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

export function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

/** JSON request; a FormData body is sent as multipart (the browser sets the boundary). */
export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const token = getToken();
  const headers: Record<string, string> = {};
  const form = body instanceof FormData;
  if (body !== undefined && !form) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), form ? UPLOAD_TIMEOUT_MS : TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers,
      body: body === undefined ? undefined : form ? body : JSON.stringify(body),
      signal: controller.signal,
    });
  } catch {
    throw new NetworkError();
  } finally {
    clearTimeout(timer);
  }

  if (res.status >= 500) throw new NetworkError();

  let data: unknown = null;
  const text = await res.text().catch(() => '');
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }

  if (!res.ok) {
    const { error, ...details } = (data ?? {}) as { error?: unknown } & Record<string, unknown>;
    if (res.status === 401 && token) {
      try {
        localStorage.removeItem(TOKEN_KEY);
      } catch {
        /* ignore */
      }
      unauthorizedHandler?.();
    }
    throw new ApiError(res.status, typeof error === 'string' ? error : 'ERROR', details);
  }
  return data as T;
}
