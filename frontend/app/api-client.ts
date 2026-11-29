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

export async function fetchApi(path: string, init?: RequestInit): Promise<Response> {
  const apiUrl = getApiBaseUrl();
  try {
    return await fetch(`${apiUrl}${path}`, init);
  } catch (error) {
    if (error instanceof TypeError) {
      throw new Error(`Could not reach the Laundry Map API at ${apiUrl}. Check that the API is healthy, NEXT_PUBLIC_API_URL is correct, and this frontend origin is allowed by the API CORS configuration.`);
    }
    throw error;
  }
}

export async function apiJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetchApi(path, init);
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = typeof payload.error === 'string' ? payload.error : `API request failed with status ${response.status}`;
    throw new Error(message);
  }
  return payload as T;
}
