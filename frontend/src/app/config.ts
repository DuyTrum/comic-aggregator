import { isDevMode } from '@angular/core';
import { Capacitor } from '@capacitor/core';

const CUSTOM_API_URL_KEY = 'comaggref_api_url';
export const DEFAULT_CLOUD_API_URL = 'https://comic-aggregator-node.onrender.com';

export function isNativeMobile(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export function getCustomApiUrl(): string {
  if (typeof localStorage === 'undefined') return '';
  return (localStorage.getItem(CUSTOM_API_URL_KEY) || '').trim().replace(/\/$/, '');
}

export function setCustomApiUrl(url: string): void {
  if (typeof localStorage === 'undefined') return;
  const cleaned = (url || '').trim().replace(/\/$/, '');
  if (cleaned) {
    localStorage.setItem(CUSTOM_API_URL_KEY, cleaned);
  } else {
    localStorage.removeItem(CUSTOM_API_URL_KEY);
  }
}

export function getApiBaseUrl(): string {
  const custom = getCustomApiUrl();
  if (custom) return custom;

  // On Android/iOS Capacitor native app, localhost refers to the phone's WebView, NOT a PC backend
  if (isNativeMobile()) {
    return DEFAULT_CLOUD_API_URL;
  }

  const isLocal =
    typeof window !== 'undefined' &&
    (window.location.hostname === 'localhost' ||
      window.location.hostname === '127.0.0.1' ||
      window.location.protocol === 'file:');

  return (isDevMode() || isLocal ? 'http://localhost:8080' : DEFAULT_CLOUD_API_URL).replace(/\/$/, '');
}

export const API_BASE_URL = getApiBaseUrl();
