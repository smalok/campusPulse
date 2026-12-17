import { auth } from './firebase.ts';

// Strictly held in JS memory (never stored in localStorage or sessionStorage)
let inMemorySessionToken: string | null = null;

export function setMemorySessionToken(token: string | null): void {
  inMemorySessionToken = token;
}

export function getMemorySessionToken(): string | null {
  return inMemorySessionToken;
}

export function clearCampusPulseViewCache(): void {
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < window.sessionStorage.length; i += 1) {
      const key = window.sessionStorage.key(i);
      if (key && key.startsWith('campuspulse:')) {
        keysToRemove.push(key);
      }
    }
    for (const key of keysToRemove) {
      window.sessionStorage.removeItem(key);
    }
  } catch {
    // Ignore when sessionStorage is unavailable
  }
}

async function resolveBearerToken(): Promise<string | null> {
  if (inMemorySessionToken) {
    return inMemorySessionToken;
  }
  await auth.authStateReady();
  const user = auth.currentUser;
  if (user) {
    return user.getIdToken();
  }
  return null;
}

export async function apiRequest<T>(
  url: string,
  init: RequestInit = {},
  requireAuthHeader = true,
  notifyUnauthorized = true,
): Promise<T> {
  const headers = new Headers(init.headers);

  if (requireAuthHeader && !headers.has('Authorization')) {
    const token = await resolveBearerToken();
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }
  }

  if (typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(url, {
    ...init,
    credentials: 'include',
    cache: 'no-store',
    headers,
  });

  if (!response.ok) {
    if (response.status === 401 && requireAuthHeader && notifyUnauthorized) {
      setMemorySessionToken(null);
      window.dispatchEvent(new CustomEvent('cp-session-expired'));
    }
    let errorMessage = `Request failed (${response.status})`;
    try {
      const payload = (await response.json()) as { error?: string };
      if (payload.error) errorMessage = payload.error;
    } catch {
      // Fallback to HTTP status
    }
    throw new Error(errorMessage);
  }

  return (await response.json()) as T;
}

export async function downloadEventExcelReport(
  eventId: number,
  fallbackFilename: string,
): Promise<string> {
  const token = await resolveBearerToken();
  const headers = new Headers();
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const response = await fetch(`/api/admin/events/${eventId}/export-excel`, {
    method: 'GET',
    credentials: 'include',
    cache: 'no-store',
    headers,
  });

  if (!response.ok) {
    if (response.status === 401) {
      setMemorySessionToken(null);
      window.dispatchEvent(new CustomEvent('cp-session-expired'));
    }
    let message = 'Unable to generate Excel report.';
    try {
      const data = (await response.json()) as { error?: string };
      if (data.error) message = data.error;
    } catch {
      // Ignore parse failure
    }
    throw new Error(message);
  }

  const disposition = response.headers.get('Content-Disposition') || '';
  const match = disposition.match(/filename="?([^"]+)"?/i);
  const filename = match ? match[1] : fallbackFilename;

  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);

  return filename;
}
