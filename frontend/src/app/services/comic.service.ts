import { Injectable, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import {
  Observable,
  of,
  from,
  forkJoin,
  tap,
  catchError,
  map,
  timeout,
  retry,
  firstValueFrom
} from 'rxjs';
import { AuthService } from './auth.service';
import { getApiBaseUrl, isNativeMobile } from '../config';
import { NativeScraperService } from './native-scraper.service';
import { OfflineStorageService } from './offline-storage.service';

export type RankingType = 'hot' | 'day' | 'week' | 'month' | 'views' | 'favorite';

export interface RankingsResponse {
  items: Comic[];
  type: RankingType;
  requestedSource: string;
  actualSource: string;
  fallbackUsed: boolean;
  fallbackReason?: string;
}

export interface Comic {
  id: string;
  title: string;
  source: string;
  coverUrl: string;
  description: string;
  author: string;
  status: string;
  tags: string[];
  originalUrl?: string;
  chapters?: Chapter[];
  views?: string;
  latestChapter?: string;
  isHot?: boolean;
  rank?: number;
}

export interface Chapter {
  id: string;
  title: string;
  comicId: string;
  source: string;
  publishDate?: string;
}

export interface ReadingProgress {
  comicId: string;
  source: string;
  chapterId: string;
  chapterTitle: string;
  scrollPosition: number;
  updatedAt?: string;
  tags?: string;
}

const DETAIL_CACHE_TTL_MS = 5 * 60 * 1000;
const PAGES_CACHE_TTL_MS = 15 * 60 * 1000;
const RANKINGS_CACHE_TTL_MS = 5 * 60 * 1000;

@Injectable({
  providedIn: 'root'
})
export class ComicService {
  private get baseUrl(): string {
    return getApiBaseUrl();
  }
  private get proxyUrl(): string {
    return `${this.baseUrl}/api/proxy`;
  }
  private get libraryUrl(): string {
    return `${this.baseUrl}/api/library`;
  }
  private get historyUrl(): string {
    return `${this.baseUrl}/api/history`;
  }
  private get downloadUrl(): string {
    return `${this.baseUrl}/api/download`;
  }

  // Fast in-memory caches so ComicDetail + Viewer NEVER double-fetch the same comic/chapter
  private detailCache = new Map<string, { detail: Comic & { chapters: Chapter[] }; ts: number }>();
  private pagesCache = new Map<string, { pages: string[]; ts: number }>();
  private rankingsCache = new Map<string, { data: RankingsResponse; ts: number }>();
  private warmedImages = new Set<string>();

  currentSource = signal<string>('TruyenQQ');
  totalUnreadCount = signal<number>(0);
  lastBrowseError = signal<string>('');
  lastBrowseErrorCode = signal<string>('');
  blockedSources = signal<string[]>([]);
  isCloudBackend = signal<boolean>(false);

  constructor(
    private http: HttpClient,
    private authService: AuthService,
    private nativeScraper: NativeScraperService,
    private offlineStorage: OfflineStorageService
  ) {}

  getExtensions(): Observable<any[]> {
    const filterExts = (list: any[]) =>
      (list || []).filter((e) => e && String(e.name || '').toLowerCase() !== 'mangadex');

    if (isNativeMobile() || !this.offlineStorage.isOnline()) {
      return of(filterExts(this.nativeScraper.getBuiltInExtensions()));
    }
    this.fetchSourcesStatus();
    return this.http.get<any[]>(`${this.baseUrl}/api/extensions`).pipe(
      timeout(6000),
      map(filterExts),
      catchError(() => of(filterExts(this.nativeScraper.getBuiltInExtensions())))
    );
  }

  fetchSourcesStatus(): void {
    if (isNativeMobile() || !this.offlineStorage.isOnline()) return;
    this.http
      .get<{ isCloudHost?: boolean; blockedSources?: string[] }>(`${this.proxyUrl}/sources-status`)
      .pipe(timeout(4000), catchError(() => of(null)))
      .subscribe((status) => {
        if (!status) return;
        this.isCloudBackend.set(Boolean(status.isCloudHost));
        if (Array.isArray(status.blockedSources)) {
          const merged = new Set([
            ...this.blockedSources().map((s) => s.toLowerCase()),
            ...status.blockedSources.map((s) => s.toLowerCase())
          ]);
          this.blockedSources.set(Array.from(merged));
        }
      });
  }

  isSourceBlocked(sourceName: string): boolean {
    if (!sourceName || isNativeMobile()) return false;
    return this.blockedSources().includes(sourceName.toLowerCase());
  }

  markSourceBlockedLocally(sourceName: string): void {
    if (!sourceName) return;
    const lower = sourceName.toLowerCase();
    const cur = this.blockedSources();
    if (!cur.includes(lower)) {
      this.blockedSources.set([...cur, lower]);
    }
  }

  clearSourceBlockedLocally(sourceName: string): void {
    if (!sourceName) return;
    const lower = sourceName.toLowerCase();
    const cur = this.blockedSources();
    if (cur.includes(lower)) {
      this.blockedSources.set(cur.filter((s) => s !== lower));
    }
  }

  private normalizeComicList(comics: Comic[], fallbackSource: string): Comic[] {
    return (comics || []).map((c, idx) => {
      const src = c.source || fallbackSource;
      return {
        ...c,
        source: src,
        id: c.id && c.id.includes('::') ? c.id : `${src}::${c.id}`,
        coverUrl: c.coverUrl ? this.getImageProxyUrl(c.coverUrl) : '',
        rank: c.rank ?? idx + 1
      };
    });
  }

  /**
   * Fetch Hot / Featured or Time-based Rankings (Day / Week / Month / Most Viewed)
   * with 5-minute in-memory cache and automatic fallback to TruyenQQ if a cloud source returns 403.
   */
  getRankings(type: RankingType = 'week', source?: string): Observable<RankingsResponse> {
    const requested = (source || this.currentSource() || 'TruyenQQ').trim();
    const effectiveSource = requested === 'ALL' ? 'TruyenQQ' : requested;
    const cacheKey = `${effectiveSource.toLowerCase()}::${type}`;

    const cached = this.rankingsCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < RANKINGS_CACHE_TTL_MS) {
      return of(cached.data);
    }

    if (!this.offlineStorage.isOnline()) {
      return of({
        items: [],
        type,
        requestedSource: effectiveSource,
        actualSource: effectiveSource,
        fallbackUsed: false
      });
    }

    if (isNativeMobile()) {
      return from(this.nativeScraper.getRankings(effectiveSource, type)).pipe(
        map((items) => {
          const resp: RankingsResponse = {
            items: this.normalizeComicList(items, effectiveSource),
            type,
            requestedSource: effectiveSource,
            actualSource: effectiveSource,
            fallbackUsed: false
          };
          this.rankingsCache.set(cacheKey, { data: resp, ts: Date.now() });
          return resp;
        }),
        catchError(() =>
          of({
            items: [],
            type,
            requestedSource: effectiveSource,
            actualSource: effectiveSource,
            fallbackUsed: false
          })
        )
      );
    }

    return this.http
      .post<RankingsResponse>(`${this.proxyUrl}/rankings`, {
        source: effectiveSource,
        type,
        allowFallback: true
      })
      .pipe(
        timeout(15000),
        map((res) => {
          const actual = res.actualSource || effectiveSource;
          if (res.fallbackUsed && res.fallbackReason === 'SOURCE_BLOCKED_403') {
            this.markSourceBlockedLocally(effectiveSource);
          } else if (!res.fallbackUsed) {
            this.clearSourceBlockedLocally(effectiveSource);
          }
          const normalized: RankingsResponse = {
            items: this.normalizeComicList(res.items || [], actual),
            type: res.type || type,
            requestedSource: res.requestedSource || effectiveSource,
            actualSource: actual,
            fallbackUsed: Boolean(res.fallbackUsed),
            fallbackReason: res.fallbackReason
          };
          this.rankingsCache.set(cacheKey, { data: normalized, ts: Date.now() });
          return normalized;
        }),
        catchError(() =>
          // Graceful fallback if cloud backend hasn't deployed /rankings yet: query browse with sortBy
          this.getComicsFromSource('TruyenQQ', '', { sortBy: type }, false).pipe(
            map((items) => ({
              items: items.map((c, idx) => ({ ...c, rank: idx + 1 })),
              type,
              requestedSource: effectiveSource,
              actualSource: 'TruyenQQ',
              fallbackUsed: effectiveSource.toLowerCase() !== 'truyenqq'
            })),
            catchError(() =>
              of({
                items: [],
                type,
                requestedSource: effectiveSource,
                actualSource: effectiveSource,
                fallbackUsed: false
              })
            )
          )
        )
      );
  }

  loadExtension(url: string): Observable<any> {
    return this.http.post(
      `${this.baseUrl}/api/extensions/load`,
      { url },
      { headers: this.authService.getAuthHeaders() }
    );
  }

  deleteExtension(id: string): Observable<any> {
    return this.http.delete(`${this.baseUrl}/api/extensions/${id}`, {
      headers: this.authService.getAuthHeaders()
    });
  }

  // Proxy wrapper for images to avoid CORS & hotlink blocking
  getImageProxyUrl(originalUrl: string): string {
    if (!originalUrl) return '';
    if (
      originalUrl.startsWith('http://localhost') ||
      originalUrl.startsWith('data:') ||
      originalUrl.startsWith('blob:') ||
      originalUrl.includes('/api/proxy/image') ||
      originalUrl.includes('/api/download/image')
    ) {
      return originalUrl;
    }
    // On native Android APK, SmartImgDirective loads images natively via CapacitorHttp with custom Referer
    if (isNativeMobile()) {
      return originalUrl;
    }
    return `${this.baseUrl}/api/proxy/image?url=${encodeURIComponent(originalUrl)}`;
  }

  // Fetch an image as a Blob (works on Web/PWA/Desktop via proxy and on Android via CapacitorHttp)
  async fetchImageAsBlob(originalUrl: string): Promise<Blob | null> {
    if (!originalUrl) return null;
    if (isNativeMobile() && this.nativeScraper.needsNativeImageFetch(originalUrl)) {
      return this.nativeScraper.fetchImageAsBlob(originalUrl);
    }
    try {
      const target = this.getImageProxyUrl(originalUrl);
      const resp = await fetch(target, { mode: 'cors', credentials: 'omit' });
      if (!resp.ok) return null;
      const blob = await resp.blob();
      return blob && blob.size > 0 ? blob : null;
    } catch {
      return null;
    }
  }

  /**
   * Proactively pre-warm image URLs in browser HTTP cache or Android blob cache
   * with bounded concurrency so scrolling & page flips are instant.
   */
  preloadImageUrls(urls: string[], concurrency = 4): void {
    if (typeof window === 'undefined' || !urls || urls.length === 0) return;

    const todo = urls.filter((u) => u && !u.startsWith('blob:') && !this.warmedImages.has(u));
    if (todo.length === 0) return;

    let idx = 0;
    const workers = Math.min(concurrency, todo.length);

    for (let w = 0; w < workers; w++) {
      const runNext = () => {
        if (idx >= todo.length) return;
        const url = todo[idx++];
        this.warmedImages.add(url);

        if (this.warmedImages.size > 600) {
          const first = this.warmedImages.values().next().value;
          if (first) this.warmedImages.delete(first);
        }

        if (isNativeMobile() && this.nativeScraper.needsNativeImageFetch(url)) {
          this.nativeScraper
            .loadImageAsBlobUrl(url)
            .catch(() => {})
            .finally(() => runNext());
          return;
        }

        const img = new Image();
        img.referrerPolicy = 'no-referrer';
        img.decoding = 'async';
        img.onload = () => runNext();
        img.onerror = () => {
          this.warmedImages.delete(url);
          runNext();
        };
        img.src = url;
      };
      runNext();
    }
  }

  // Browse list of comics (supports single source, 'ALL', and offline fallback)
  getComics(
    keyword?: string,
    filters?: { status?: string; genres?: string[]; sortBy?: string },
    allSourceNames?: string[]
  ): Observable<Comic[]> {
    this.lastBrowseError.set('');
    this.lastBrowseErrorCode.set('');

    if (!this.offlineStorage.isOnline()) {
      return from(this.getOfflineComicsAsList(keyword));
    }

    if (this.currentSource() === 'ALL') {
      const names =
        allSourceNames && allSourceNames.length > 0
          ? allSourceNames
          : this.nativeScraper.getBuiltInExtensions().map((e) => e.name);
      return this.getComicsAcrossSources(names, keyword, filters);
    }
    return this.getComicsFromSource(this.currentSource(), keyword, filters);
  }

  async getOfflineComicsAsList(keyword?: string): Promise<Comic[]> {
    const records = await this.offlineStorage.getAllOfflineComics();
    const q = (keyword || '').trim().toLowerCase();
    const filtered = q
      ? records.filter(
          (r) => r.title.toLowerCase().includes(q) || (r.author || '').toLowerCase().includes(q)
        )
      : records;

    const list: Comic[] = [];
    for (const r of filtered) {
      const coverUrl = await this.offlineStorage.getCoverDisplayUrl(r.comicId, r.coverUrl);
      list.push({
        id: r.comicId,
        title: r.title,
        source: r.source,
        coverUrl,
        description: r.description,
        author: r.author,
        status: r.status,
        tags: r.tags || [],
        originalUrl: r.originalUrl
      });
    }
    return list;
  }

  /**
   * Search a keyword simultaneously on every available source (used by AI matching & suggestions).
   */
  searchAllSources(keyword: string, sourceNames?: string[]): Observable<Comic[]> {
    const names =
      sourceNames && sourceNames.length > 0
        ? sourceNames
        : this.nativeScraper.getBuiltInExtensions().map((e) => e.name);
    return this.getComicsAcrossSources(names, keyword);
  }

  private getComicsAcrossSources(
    sourceNames: string[],
    keyword?: string,
    filters?: { status?: string; genres?: string[]; sortBy?: string }
  ): Observable<Comic[]> {
    const requests = sourceNames.map((src) =>
      this.getComicsFromSource(src, keyword, filters, false).pipe(
        timeout(10000),
        catchError(() => of([] as Comic[]))
      )
    );
    return forkJoin(requests).pipe(
      map((lists) => {
        const merged: Comic[] = [];
        const maxLen = Math.max(0, ...lists.map((l) => l.length));
        for (let i = 0; i < maxLen; i++) {
          for (const list of lists) {
            if (i < list.length) {
              merged.push(list[i]);
            }
          }
        }
        return merged;
      })
    );
  }

  private getComicsFromSource(
    sourceName: string,
    keyword?: string,
    filters?: { status?: string; genres?: string[]; sortBy?: string },
    reportError = true
  ): Observable<Comic[]> {
    if (isNativeMobile()) {
      return from(this.nativeScraper.browse(sourceName, keyword, filters)).pipe(
        catchError(() => {
          if (reportError) {
            this.lastBrowseError.set(`Không thể tải truyện từ nguồn ${sourceName}. Hãy thử chọn TruyenQQ.`);
          }
          return of([]);
        })
      );
    }

    const payload: any = {
      source: sourceName,
      query: keyword || ''
    };
    if (filters) {
      if (filters.status) payload.status = filters.status;
      if (filters.genres && filters.genres.length > 0) payload.genres = filters.genres;
      if (filters.sortBy && filters.sortBy !== 'latest') payload.sortBy = filters.sortBy;
    }

    return this.http.post<Comic[]>(`${this.proxyUrl}/browse`, payload).pipe(
      timeout(15000),
      tap((comics) => {
        this.clearSourceBlockedLocally(sourceName);
        comics.forEach((c) => {
          if (!c.id.includes('::')) {
            c.id = `${c.source}::${c.id}`;
          }
          if (c.coverUrl) {
            c.coverUrl = this.getImageProxyUrl(c.coverUrl);
          }
        });
      }),
      catchError((err) => {
        const msg = err?.error?.error || '';
        const code = err?.error?.code || '';
        const is403 = code === 'SOURCE_BLOCKED_403' || /403/.test(msg);
        if (is403) {
          this.markSourceBlockedLocally(sourceName);
        }
        if (reportError) {
          if (!this.offlineStorage.isOnline()) {
            this.lastBrowseError.set('Bạn đang ngoại tuyến. Chỉ hiển thị truyện đã lưu trong máy.');
            return from(this.getOfflineComicsAsList(keyword));
          }
          if (is403) {
            this.lastBrowseErrorCode.set('SOURCE_BLOCKED_403');
            this.lastBrowseError.set(
              `Nguồn ${sourceName} đang bật Cloudflare chặn IP máy chủ cloud (403). Trên bản web cloud bạn hãy dùng TruyenQQ / MangaPill, hoặc chạy bản Local PC (localhost:8080) / App Android để mở toàn bộ 6 nguồn!`
            );
          } else if (sourceName === 'TruyenQQ') {
            this.lastBrowseError.set(
              'Không thể tải danh sách từ TruyenQQ. Vui lòng kiểm tra kết nối mạng hoặc máy chủ rồi thử lại.'
            );
          } else {
            this.lastBrowseError.set(
              `Không thể tải danh sách từ ${sourceName}. Hãy thử lại hoặc chuyển sang TruyenQQ.`
            );
          }
        }
        return of([]);
      })
    );
  }

  private normalizeDetailResult(
    detail: Comic & { chapters?: Chapter[] },
    sourceName: string
  ): Comic & { chapters: Chapter[] } {
    const normalizedId = detail.id.includes('::') ? detail.id : `${detail.source || sourceName}::${detail.id}`;
    const chapters: Chapter[] = (detail.chapters || []).map((ch) => ({
      ...ch,
      source: ch.source || detail.source || sourceName,
      comicId: ch.comicId && ch.comicId.includes('::') ? ch.comicId : normalizedId
    }));

    return {
      ...detail,
      id: normalizedId,
      source: detail.source || sourceName,
      coverUrl: detail.coverUrl ? this.getImageProxyUrl(detail.coverUrl) : '',
      chapters
    };
  }

  /**
   * Fetch comic detail + ALL chapters in a SINGLE request (eliminates serial double-scrape)
   * with 5-minute in-memory cache and seamless IndexedDB offline fallback.
   */
  getComicDetailWithChapters(id: string): Observable<Comic & { chapters: Chapter[] }> {
    const parts = id.split('::');
    const sourceName = parts.length > 1 ? parts[0] : this.currentSource();
    const realComicId = parts.length > 1 ? parts.slice(1).join('::') : id;
    const cacheKey = `${sourceName}::${realComicId}`;

    const cached = this.detailCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < DETAIL_CACHE_TTL_MS) {
      return of(cached.detail);
    }

    const loadOfflineFallback = async (): Promise<Comic & { chapters: Chapter[] }> => {
      const rec = await this.offlineStorage.getComicMetadata(cacheKey);
      if (rec) {
        const coverUrl = await this.offlineStorage.getCoverDisplayUrl(rec.comicId, rec.coverUrl);
        return {
          id: rec.comicId,
          title: rec.title,
          source: rec.source,
          coverUrl,
          description: rec.description,
          author: rec.author,
          status: rec.status,
          tags: rec.tags || [],
          originalUrl: rec.originalUrl,
          chapters: rec.chapters || []
        };
      }
      // Build minimal comic from any saved chapters of this comic
      const savedChs = await this.offlineStorage.getChaptersForComic(cacheKey);
      if (savedChs.length > 0) {
        const first = savedChs[0];
        return {
          id: first.comicId,
          title: first.comicTitle,
          source: first.source,
          coverUrl: first.comicCover,
          description: 'Đang xem dữ liệu đã lưu ngoại tuyến trên thiết bị.',
          author: first.source,
          status: 'Offline',
          tags: [],
          chapters: savedChs.map((c) => ({
            id: c.chapterId,
            title: c.chapterTitle,
            comicId: c.comicId,
            source: c.source
          }))
        };
      }
      throw new Error('Offline and comic not cached locally');
    };

    if (!this.offlineStorage.isOnline()) {
      return from(loadOfflineFallback());
    }

    const sourceObs$: Observable<Comic & { chapters: Chapter[] }> = isNativeMobile()
      ? from(this.nativeScraper.getDetail(sourceName, realComicId)).pipe(
          map((d) => this.normalizeDetailResult(d, sourceName))
        )
      : this.http
          .post<Comic & { chapters?: Chapter[] }>(`${this.proxyUrl}/detail`, {
            source: sourceName,
            comicId: realComicId
          })
          .pipe(
            timeout(15000),
            retry({ count: 1, delay: 400 }),
            map((d) => this.normalizeDetailResult(d, sourceName))
          );

    return sourceObs$.pipe(
      tap((normalized) => {
        this.detailCache.set(cacheKey, { detail: normalized, ts: Date.now() });
        // Cache metadata asynchronously so opening this comic offline works smoothly
        this.offlineStorage
          .saveComicMetadata(normalized, normalized.chapters, (u) => this.fetchImageAsBlob(u))
          .catch(() => {});
      }),
      catchError(() => from(loadOfflineFallback()))
    );
  }

  // Get detailed information of a comic (reuses unified cache)
  getComicDetail(id: string): Observable<Comic> {
    return this.getComicDetailWithChapters(id);
  }

  // Get chapters list (reuses unified cache — ZERO extra network calls after getComicDetail!)
  getChapters(comicId: string): Observable<Chapter[]> {
    return this.getComicDetailWithChapters(comicId).pipe(
      map((detail) => detail.chapters || []),
      catchError(() => of([]))
    );
  }

  // Get list of raw page URLs for a specific chapter (cached 15 min + auto-retry)
  getPages(comicId: string, chapterId: string): Observable<string[]> {
    const parts = comicId.split('::');
    const sourceName = parts.length > 1 ? parts[0] : this.currentSource();
    const realComicId = parts.length > 1 ? parts.slice(1).join('::') : comicId;
    const cacheKey = `${sourceName}::${chapterId}`;

    const cached = this.pagesCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < PAGES_CACHE_TTL_MS) {
      return of(cached.pages);
    }

    const sourceObs$: Observable<string[]> = isNativeMobile()
      ? from(this.nativeScraper.getPages(sourceName, realComicId, chapterId))
      : this.http
          .post<string[]>(`${this.proxyUrl}/pages`, {
            source: sourceName,
            comicId: realComicId,
            chapterId
          })
          .pipe(timeout(15000), retry({ count: 1, delay: 400 }));

    return sourceObs$.pipe(
      tap((pages) => {
        if (pages && pages.length > 0) {
          this.pagesCache.set(cacheKey, { pages, ts: Date.now() });
        }
      }),
      catchError(() => of([]))
    );
  }

  // ==================== DEVICE-LOCAL OFFLINE DOWNLOADS ====================

  async downloadChapterToDevice(
    comic: Comic,
    chapter: Chapter,
    chapters?: Chapter[],
    isPinned = true,
    signal?: AbortSignal
  ): Promise<boolean> {
    // Fast-path: if already auto-cached locally, pin instantly without network
    if (isPinned) {
      const existing = this.offlineStorage.getChapterRecordSync(comic.id, chapter.id);
      if (existing) {
        if (!existing.isPinned) {
          await this.offlineStorage.pinExistingChapter(comic.id, chapter.id);
        }
        return true;
      }
    }

    const pageUrls = await firstValueFrom(this.getPages(comic.id, chapter.id));
    if (!pageUrls || pageUrls.length === 0) return false;

    return this.offlineStorage.downloadChapter({
      comic,
      chapters,
      chapter,
      pageUrls,
      isPinned,
      concurrency: isPinned ? 4 : 2,
      signal,
      fetchBlob: (url) => this.fetchImageAsBlob(url)
    });
  }

  async autoCacheChapterPages(
    comic: Comic,
    chapter: Chapter,
    rawPageUrls: string[],
    chapters?: Chapter[]
  ): Promise<void> {
    if (!rawPageUrls || rawPageUrls.length === 0) return;
    if (this.offlineStorage.getChapterRecordSync(comic.id, chapter.id)) return;

    await this.offlineStorage.downloadChapter({
      comic,
      chapters,
      chapter,
      pageUrls: rawPageUrls,
      isPinned: false,
      concurrency: 2,
      fetchBlob: (url) => this.fetchImageAsBlob(url)
    });
  }

  // --- LIBRARY & HISTORY API CONNECTION (Requires JWT, with Offline fallback) ---

  getBookmarkedComics(): Observable<any[]> {
    if (!this.authService.isAuthenticated()) return of([]);
    if (!this.offlineStorage.isOnline()) {
      const local = localStorage.getItem('local_bookmarks');
      return of(local ? JSON.parse(local) : []);
    }
    return this.http.get<any[]>(this.libraryUrl, { headers: this.authService.getAuthHeaders() }).pipe(
      timeout(8000),
      tap((bookmarks) => {
        bookmarks.forEach((b) => {
          if (b.coverUrl) {
            b.coverUrl = this.getImageProxyUrl(b.coverUrl);
          }
        });
        localStorage.setItem('local_bookmarks', JSON.stringify(bookmarks));
        const total = bookmarks.reduce((sum, b) => sum + (b.unreadCount || 0), 0);
        this.totalUnreadCount.set(total);
      }),
      catchError((err) => {
        if (err && (err.status === 401 || err.status === 403)) {
          this.authService.logout();
        }
        const local = localStorage.getItem('local_bookmarks');
        const list = local ? JSON.parse(local) : [];
        return of(list);
      })
    );
  }

  checkLibraryUpdates(): Observable<any[]> {
    if (!this.authService.isAuthenticated() || !this.offlineStorage.isOnline()) return of([]);
    return this.http
      .post<any[]>(`${this.libraryUrl}/check-updates`, {}, { headers: this.authService.getAuthHeaders() })
      .pipe(
        timeout(15000),
        tap((bookmarks) => {
          bookmarks.forEach((b) => {
            if (b.coverUrl) {
              b.coverUrl = this.getImageProxyUrl(b.coverUrl);
            }
          });
          const total = bookmarks.reduce((sum, b) => sum + (b.unreadCount || 0), 0);
          this.totalUnreadCount.set(total);
        }),
        catchError((err) => {
          if (err && (err.status === 401 || err.status === 403)) {
            this.authService.logout();
          }
          return of([]);
        })
      );
  }

  toggleBookmark(comic: Comic): Observable<any> {
    if (!this.authService.isAuthenticated()) return of(null);
    return this.http
      .post(
        this.libraryUrl,
        {
          comicIdOnSource: comic.id,
          sourceName: comic.source,
          comicTitle: comic.title,
          coverUrl: comic.coverUrl
        },
        { headers: this.authService.getAuthHeaders() }
      )
      .pipe(
        catchError(() => {
          const local = localStorage.getItem('local_bookmarks');
          const list: any[] = local ? JSON.parse(local) : [];
          const index = list.findIndex((b) => b.comicIdOnSource === comic.id);
          if (index > -1) {
            list.splice(index, 1);
          } else {
            list.push({
              comicIdOnSource: comic.id,
              sourceName: comic.source,
              comicTitle: comic.title,
              coverUrl: comic.coverUrl
            });
          }
          localStorage.setItem('local_bookmarks', JSON.stringify(list));
          return of({ success: true });
        })
      );
  }

  getReadingHistory(): Observable<ReadingProgress[]> {
    if (!this.authService.isAuthenticated() || !this.offlineStorage.isOnline()) {
      const local = localStorage.getItem('local_history');
      return of(local ? JSON.parse(local) : []);
    }
    return this.http
      .get<ReadingProgress[]>(this.historyUrl, { headers: this.authService.getAuthHeaders() })
      .pipe(
        timeout(6000),
        tap((list) => {
          localStorage.setItem('local_history', JSON.stringify(list || []));
        }),
        catchError((err) => {
          if (err && (err.status === 401 || err.status === 403)) {
            this.authService.logout();
          }
          const local = localStorage.getItem('local_history');
          return of(local ? JSON.parse(local) : []);
        })
      );
  }

  updateReadingHistory(progress: ReadingProgress): Observable<any> {
    // Always save locally immediately so offline progress is never lost
    try {
      const local = localStorage.getItem('local_history');
      const list: ReadingProgress[] = local ? JSON.parse(local) : [];
      const index = list.findIndex((h) => h.comicId === progress.comicId);
      if (index > -1) list[index] = progress;
      else list.unshift(progress);
      localStorage.setItem('local_history', JSON.stringify(list.slice(0, 100)));
    } catch {
      // ignore storage quota errors
    }

    if (!this.authService.isAuthenticated() || !this.offlineStorage.isOnline()) {
      return of({ success: true });
    }
    return this.http
      .post(this.historyUrl, progress, { headers: this.authService.getAuthHeaders() })
      .pipe(catchError(() => of({ success: true })));
  }

  // Legacy backend download endpoints (kept for backward compatibility)
  downloadChapter(progress: any): Observable<any> {
    return this.http.post(`${this.downloadUrl}/chapter`, progress);
  }

  getDownloadStatus(chapterId: string): Observable<any> {
    if (isNativeMobile() || !this.offlineStorage.isOnline()) {
      return of({ status: 'NOT_DOWNLOADED' });
    }
    return this.http.get(`${this.downloadUrl}/status/${chapterId}`).pipe(
      timeout(2000),
      catchError(() => of({ status: 'NOT_DOWNLOADED' }))
    );
  }

  getDownloadedChapters(comicId: string): Observable<any[]> {
    if (isNativeMobile() || !this.offlineStorage.isOnline()) {
      return of([]);
    }
    return this.http.get<any[]>(`${this.downloadUrl}/comic/${encodeURIComponent(comicId)}`).pipe(
      timeout(2000),
      catchError(() => of([]))
    );
  }

  getDownloadedList(): Observable<any[]> {
    if (isNativeMobile() || !this.offlineStorage.isOnline()) {
      return of([]);
    }
    return this.http.get<any[]>(`${this.downloadUrl}/list`).pipe(
      timeout(3000),
      catchError(() => of([]))
    );
  }

  deleteDownloadedChapter(chapterId: string): Observable<any> {
    return this.http.delete(`${this.downloadUrl}/${chapterId}`).pipe(catchError(() => of({})));
  }
}
