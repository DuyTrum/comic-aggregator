import { Injectable, signal, computed } from '@angular/core';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { LocalNotifications } from '@capacitor/local-notifications';
import { isNativeMobile } from '../config';
import { ComicService, Chapter } from './comic.service';
import { HistoryService } from './history.service';
import { AuthService } from './auth.service';

export interface ComicUpdateNotification {
  id: string;
  comicId: string;
  comicTitle: string;
  comicCover: string;
  source: string;
  latestChapterId: string;
  latestChapterTitle: string;
  lastReadChapterTitle?: string;
  unreadNewCount: number;
  detectedAt: string;
  read: boolean;
}

const NOTIF_STORAGE_KEY = 'comaggref_update_notifications';
const SEEN_CHAPTERS_KEY = 'comaggref_seen_latest_chapters';
const AUTO_CHECK_KEY = 'comaggref_auto_update_enabled';

@Injectable({
  providedIn: 'root'
})
export class NotificationService {
  notifications = signal<ComicUpdateNotification[]>(this.loadStoredNotifications());
  unreadCount = computed(() => this.notifications().filter((n) => !n.read).length);

  isChecking = signal<boolean>(false);
  lastCheckedAt = signal<Date | null>(null);
  autoCheckEnabled = signal<boolean>(this.loadAutoCheckPref());
  latestToast = signal<ComicUpdateNotification | null>(null);
  osPermission = signal<string>(
    typeof Notification !== 'undefined' ? Notification.permission : 'unsupported'
  );

  private pollTimer: any = null;
  private toastTimer: any = null;

  constructor(
    private comicService: ComicService,
    private historyService: HistoryService,
    private authService: AuthService,
    private router: Router
  ) {
    this.initNativeNotifications();
    this.startBackgroundScheduler();
  }

  private async initNativeNotifications(): Promise<void> {
    if (!isNativeMobile()) return;
    try {
      const status = await LocalNotifications.checkPermissions();
      this.osPermission.set(status.display === 'granted' ? 'granted' : status.display);
      LocalNotifications.addListener('localNotificationActionPerformed', (action) => {
        const extra = action.notification?.extra;
        if (extra?.comicId && extra?.latestChapterId) {
          this.router.navigate(['/read', extra.comicId, extra.latestChapterId]);
        }
      });
    } catch {
      // ignore
    }
  }

  private loadStoredNotifications(): ComicUpdateNotification[] {
    if (typeof localStorage === 'undefined') return [];
    try {
      const raw = localStorage.getItem(NOTIF_STORAGE_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  }

  private saveNotifications(list: ComicUpdateNotification[]): void {
    const trimmed = list.slice(0, 40);
    this.notifications.set(trimmed);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(NOTIF_STORAGE_KEY, JSON.stringify(trimmed));
    }
  }

  private loadSeenMap(): Record<string, string> {
    if (typeof localStorage === 'undefined') return {};
    try {
      const raw = localStorage.getItem(SEEN_CHAPTERS_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  }

  private saveSeenMap(map: Record<string, string>): void {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(SEEN_CHAPTERS_KEY, JSON.stringify(map));
    }
  }

  private loadAutoCheckPref(): boolean {
    if (typeof localStorage === 'undefined') return true;
    return localStorage.getItem(AUTO_CHECK_KEY) !== 'false';
  }

  toggleAutoCheck(): void {
    const next = !this.autoCheckEnabled();
    this.autoCheckEnabled.set(next);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(AUTO_CHECK_KEY, String(next));
    }
  }

  async requestOsPermission(): Promise<void> {
    if (isNativeMobile()) {
      try {
        const res = await LocalNotifications.requestPermissions();
        this.osPermission.set(res.display === 'granted' ? 'granted' : res.display);
      } catch {
        // ignore
      }
      return;
    }
    if (typeof Notification === 'undefined') return;
    try {
      const perm = await Notification.requestPermission();
      this.osPermission.set(perm);
    } catch {
      // ignore
    }
  }

  private startBackgroundScheduler(): void {
    if (typeof window === 'undefined') return;

    // Gentle initial check 7 seconds after opening the app so UI startup is 0-lag
    setTimeout(() => {
      if (this.autoCheckEnabled()) {
        this.checkForUpdates(true);
      }
    }, 7000);

    // Periodic background check every 15 minutes
    this.pollTimer = setInterval(() => {
      if (this.autoCheckEnabled()) {
        this.checkForUpdates(true);
      }
    }, 15 * 60 * 1000);
  }

  private parseChapterNumber(title?: string): number {
    if (!title) return 0;
    const match = title.match(/(?:chapter|chương|chap|\b)\s*(\d+(?:\.\d+)?)/i);
    return match ? parseFloat(match[1]) : 0;
  }

  private normalizeRouteComicId(source: string, comicId: string): string {
    if (!comicId) return '';
    return comicId.includes('::') ? comicId : `${source}::${comicId}`;
  }

  /**
   * Scans BOTH User Library (bookmarked comics) AND Reading History (actively reading comics)
   * for newly released chapters across all 7 sources.
   */
  async checkForUpdates(silent = false): Promise<number> {
    if (this.isChecking()) return 0;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return 0;
    this.isChecking.set(true);

    let newlyFoundCount = 0;
    const seenMap = this.loadSeenMap();
    const currentNotifs = [...this.notifications()];

    try {
      // Collect tracked targets from Reading History + Bookmarked Library
      const targets = new Map<
        string,
        {
          routeComicId: string;
          comicTitle: string;
          comicCover: string;
          source: string;
          lastReadTitle?: string;
        }
      >();

      // 1. From Reading History (top 10 most recently read comics)
      for (const h of this.historyService.history().slice(0, 10)) {
        const routeId = this.normalizeRouteComicId(h.source, h.comicId);
        if (routeId) {
          targets.set(routeId, {
            routeComicId: routeId,
            comicTitle: h.comicTitle,
            comicCover: h.comicCover,
            source: h.source,
            lastReadTitle: h.lastChapterTitle
          });
        }
      }

      // 2. From Library (if authenticated, run backend parallel update check too!)
      if (this.authService.isAuthenticated()) {
        try {
          const updatedBookmarks = await firstValueFrom(this.comicService.checkLibraryUpdates());
          for (const b of updatedBookmarks || []) {
            const routeId = this.normalizeRouteComicId(b.sourceName, b.comicIdOnSource);
            if (!b.latestChapterId || !b.latestChapterTitle) continue;

            const readNum = this.parseChapterNumber(b.lastReadChapterTitle);
            const latestNum = this.parseChapterNumber(b.latestChapterTitle);
            const hasUnread = b.unreadCount > 0 || (b.lastReadChapterTitle && latestNum > readNum);

            if (hasUnread && seenMap[routeId] !== b.latestChapterId) {
              seenMap[routeId] = b.latestChapterId;
              const notif: ComicUpdateNotification = {
                id: `${routeId}::${b.latestChapterId}`,
                comicId: routeId,
                comicTitle: b.comicTitle,
                comicCover: b.coverUrl,
                source: b.sourceName,
                latestChapterId: b.latestChapterId,
                latestChapterTitle: b.latestChapterTitle,
                lastReadChapterTitle: b.lastReadChapterTitle,
                unreadNewCount: b.unreadCount || 1,
                detectedAt: new Date().toISOString(),
                read: false
              };
              this.prependNotification(currentNotifs, notif);
              newlyFoundCount++;
            }

            // Remove from client polling list since checkLibraryUpdates already checked it
            targets.delete(routeId);
          }
        } catch {
          // Fallback to client-side chapter polling below
        }
      }

      // 3. Check remaining Reading History comics in gentle batches of 3 (works for guests & Android APK too!)
      const remaining = Array.from(targets.values());
      const batchSize = 3;
      for (let i = 0; i < remaining.length; i += batchSize) {
        const chunk = remaining.slice(i, i + batchSize);
        await Promise.all(
          chunk.map(async (t) => {
            try {
              const chapters: Chapter[] = await firstValueFrom(
                this.comicService.getChapters(t.routeComicId)
              );
              if (!chapters || chapters.length === 0) return;

              const sorted = [...chapters].sort(
                (a, b) => this.parseChapterNumber(b.title) - this.parseChapterNumber(a.title)
              );
              const latest = sorted[0];
              const latestNum = this.parseChapterNumber(latest.title);
              const readNum = this.parseChapterNumber(t.lastReadTitle);

              if (t.lastReadTitle && latestNum > readNum && seenMap[t.routeComicId] !== latest.id) {
                seenMap[t.routeComicId] = latest.id;
                const unreadNew = sorted.filter(
                  (c) => this.parseChapterNumber(c.title) > readNum
                ).length;

                const notif: ComicUpdateNotification = {
                  id: `${t.routeComicId}::${latest.id}`,
                  comicId: t.routeComicId,
                  comicTitle: t.comicTitle,
                  comicCover: t.comicCover,
                  source: t.source,
                  latestChapterId: latest.id,
                  latestChapterTitle: latest.title,
                  lastReadChapterTitle: t.lastReadTitle,
                  unreadNewCount: unreadNew || 1,
                  detectedAt: new Date().toISOString(),
                  read: false
                };
                this.prependNotification(currentNotifs, notif);
                newlyFoundCount++;
              }
            } catch {
              // ignore individual source timeout
            }
          })
        );
      }

      if (newlyFoundCount > 0) {
        this.saveSeenMap(seenMap);
        this.saveNotifications(currentNotifs);
        this.triggerAlerts(currentNotifs[0], newlyFoundCount);
      } else if (!silent) {
        this.saveSeenMap(seenMap);
      }

      this.lastCheckedAt.set(new Date());
    } finally {
      this.isChecking.set(false);
    }

    return newlyFoundCount;
  }

  private prependNotification(
    list: ComicUpdateNotification[],
    notif: ComicUpdateNotification
  ): void {
    const existingIdx = list.findIndex((x) => x.comicId === notif.comicId);
    if (existingIdx >= 0) {
      list.splice(existingIdx, 1);
    }
    list.unshift(notif);
  }

  private triggerAlerts(newest: ComicUpdateNotification, count: number): void {
    // 1. Show sleek in-app toast banner
    this.latestToast.set(newest);
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => this.latestToast.set(null), 6500);

    // 2. Fire Native Android Notification or Windows / Browser System Notification if permitted
    const title =
      count > 1
        ? `${newest.comicTitle} (+${count - 1} truyện khác có chương mới!)`
        : `Chương mới: ${newest.comicTitle}`;
    const body = `${newest.latestChapterTitle} trên ${newest.source} đã cập nhật! Bấm để đọc ngay.`;

    if (isNativeMobile()) {
      LocalNotifications.schedule({
        notifications: [
          {
            id: Math.floor(Date.now() % 2147483000),
            title,
            body,
            extra: {
              comicId: newest.comicId,
              latestChapterId: newest.latestChapterId
            }
          }
        ]
      }).catch(() => {});
      return;
    }

    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      try {
        const sysNotif = new Notification(title, {
          body,
          icon: 'icons/icon-192.png'
        });
        sysNotif.onclick = () => {
          window.focus();
          this.openNotification(newest);
          sysNotif.close();
        };
      } catch {
        // ignore if WebView blocks Notification constructor
      }
    }
  }

  dismissToast(): void {
    this.latestToast.set(null);
  }

  openNotification(item: ComicUpdateNotification): void {
    const updated = this.notifications().map((n) =>
      n.id === item.id ? { ...n, read: true } : n
    );
    this.saveNotifications(updated);
    this.dismissToast();
    this.router.navigate(['/read', item.comicId, item.latestChapterId]);
  }

  markAllAsRead(): void {
    const updated = this.notifications().map((n) => ({ ...n, read: true }));
    this.saveNotifications(updated);
  }

  clearAll(): void {
    this.saveNotifications([]);
  }
}
