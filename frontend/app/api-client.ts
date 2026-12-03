export function resolveApiBaseUrl(configuredUrl: string | undefined, production: boolean) {
  const normalizedUrl = configuredUrl?.trim().replace(/\/+$/, '') ?? '';
  if (!normalizedUrl) {
    throw new Error('The API URL is not configured. Set NEXT_PUBLIC_API_URL to the deployed HTTPS API origin and rebuild the frontend.');
  }
  try {
    const url = new URL(normalizedUrl);
    const localHttp = !production
      && url.protocol === 'http:'
      && ['localhost', '127.0.0.1'].includes(url.hostname);
    if (!['https:', ...(localHttp ? ['http:'] : [])].includes(url.protocol)
      || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
      throw new Error();
    }
    return url.origin;
  } catch {
    throw new Error('NEXT_PUBLIC_API_URL must be an HTTPS API origin in production, without a path, query, or credentials.');
  }
}

export function getApiBaseUrl() {
  return resolveApiBaseUrl(process.env.NEXT_PUBLIC_API_URL, process.env.NODE_ENV === 'production');
}

export function getSocketBaseUrl() {
  const socketUrl = process.env.NEXT_PUBLIC_SOCKET_URL?.trim();
  return socketUrl
    ? resolveApiBaseUrl(socketUrl, process.env.NODE_ENV === 'production')
    : getApiBaseUrl();
}

function storedToken() {
  if (typeof window === 'undefined') return undefined;
  return localStorage.getItem('laundryMapAdminToken')
    ?? localStorage.getItem('laundryMapToken')
    ?? undefined;
}

function isAuthenticationRequest(path: string) {
  return /^\/api\/auth\/(login|register)(?:\/|$)/.test(path);
}

function notifySessionExpired() {
  if (typeof window === 'undefined') return;
  localStorage.removeItem('laundryMapToken');
  localStorage.removeItem('laundryMapUser');
  localStorage.removeItem('laundryMapAdminToken');
  window.dispatchEvent(new Event('laundry-map:session-expired'));
}

export async function fetchApi(path: string, init?: RequestInit): Promise<Response> {
  const apiUrl = getApiBaseUrl();
  const url = new URL(path, `${apiUrl}/`);
  if (url.origin !== apiUrl || !path.startsWith('/')) {
    throw new Error('API requests must use a path on the configured API origin.');
  }
  const headers = new Headers(init?.headers);
  const token = storedToken();
  if (token && !headers.has('Authorization') && !isAuthenticationRequest(path)) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (init?.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  try {
    const response = await fetch(url, {
      ...init,
      headers,
      credentials: init?.credentials ?? 'include',
    });
    if (response.status === 401 && !isAuthenticationRequest(path)) notifySessionExpired();
    return response;
  } catch (error) {
    if (error instanceof TypeError) {
      throw new Error(`Could not reach the Laundry Map API at ${apiUrl}. Check that the API is healthy, NEXT_PUBLIC_API_URL is correct, and this frontend origin is allowed by the API CORS configuration.`, { cause: error });
    }
    throw error;
  }
}

export async function apiJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetchApi(path, init);
  const contentType = response.headers.get('content-type') ?? '';
  const payload: unknown = contentType.includes('application/json')
    ? await response.json().catch(() => null)
    : null;
  if (!response.ok) {
    const message = typeof payload === 'object' && payload !== null && 'error' in payload && typeof payload.error === 'string'
      ? payload.error
      : `API request failed with status ${response.status}`;
    throw new Error(message);
  }
  if (payload === null) throw new Error('The API returned an invalid JSON response.');
  return payload as T;
}
