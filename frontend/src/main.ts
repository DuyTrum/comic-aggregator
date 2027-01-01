import { bootstrapApplication } from '@angular/platform-browser';
import { appConfig } from './app/app.config';
import { AppComponent } from './app/app.component';
import { isNativeMobile } from './app/config';

bootstrapApplication(AppComponent, appConfig)
  .then(() => {
    // Register lightweight PWA Service Worker on web/mobile browsers (skip inside Capacitor APK & file://)
    if (
      !isNativeMobile() &&
      typeof window !== 'undefined' &&
      'serviceWorker' in navigator &&
      (window.location.protocol === 'https:' || window.location.hostname === 'localhost')
    ) {
      window.addEventListener('load', () => {
        navigator.serviceWorker.register('/sw.js').catch(() => {});
      });
    }
  })
  .catch((err) => console.error(err));
