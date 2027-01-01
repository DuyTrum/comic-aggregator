import { Injectable, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable, of, from, forkJoin, tap, catchError, map, timeout } from 'rxjs';
import { AuthService } from './auth.service';
import { getApiBaseUrl, isNativeMobile } from '../config';
import { NativeScraperService } from './native-scraper.service';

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

  // Short-lived in-memory cache so getChapters() after getComicDetail() avoids double fetch on mobile
  private nativeDetailCache = new Map<string, { detail: Comic & { chapters: Chapter[] }; ts: number }>();

  // Premium mock data fallback when offline / unreachable
  private mockComics: Comic[] = [
    {
      id: 'solo-leveling',
      title: 'Solo Leveling',
      source: 'MangaSource',
      coverUrl: 'https://images.unsplash.com/photo-1607604276583-eef5d076aa5f?w=400&q=80',
      description: 'Trong một thế giới nơi thợ săn phải chiến đấu với quái vật hung hãn để bảo vệ nhân loại, Sung Jin-Woo - thợ săn yếu nhất thế giới - đã có được một sức mạnh kỳ lạ tựa như hệ thống trò chơi.',
      author: 'Chugong',
      status: 'Đang tiến hành',
      tags: ['Action', 'Fantasy', 'System', 'Adventure']
    },
    {
      id: 'one-piece',
      title: 'One Piece',
      source: 'MangaSource',
      coverUrl: 'https://images.unsplash.com/photo-1578632767115-351597cf2477?w=400&q=80',
      description: 'Hành trình của cậu bé Monkey D. Luffy cùng các đồng đội trong băng hải tặc Mũ Rơm đi tìm kiếm kho báu huyền thoại One Piece và trở thành Vua Hải Tặc.',
      author: 'Oda Eiichiro',
      status: 'Đang tiến hành',
      tags: ['Action', 'Comedy', 'Shounen', 'Adventure']
    },
    {
      id: 'demon-slayer',
      title: 'Kimetsu no Yaiba',
      source: 'MangaSource',
      coverUrl: 'https://images.unsplash.com/photo-1541701494587-cb58502866ab?w=400&q=80',
      description: 'Tanjiro Kamado, một cậu bé hiền lành, phải tham gia tổ chức Sát Quỷ Đội sau khi gia đình cậu bị quỷ tàn sát dã man, đồng thời em gái Nezuko bị biến thành quỷ.',
      author: 'Gotoge Koyoharu',
      status: 'Đã hoàn thành',
      tags: ['Action', 'Historical', 'Demons', 'Drama']
    }
  ];

  private mockChapters: { [key: string]: Chapter[] } = {
    'solo-leveling': [
      { id: 'ch-01', title: 'Chương 1: Sự trỗi dậy của kẻ yếu nhất', comicId: 'solo-leveling', source: 'MangaSource' },
      { id: 'ch-02', title: 'Chương 2: Ngôi đền kép bí ẩn', comicId: 'solo-leveling', source: 'MangaSource' },
      { id: 'ch-03', title: 'Chương 3: Lựa chọn sinh tử', comicId: 'solo-leveling', source: 'MangaSource' }
    ],
    'one-piece': [
      { id: 'ch-01', title: 'Chương 1: Bình minh phiêu lưu', comicId: 'one-piece', source: 'MangaSource' },
      { id: 'ch-02', title: 'Chương 2: Cậu bé mũ rơm Luffy', comicId: 'one-piece', source: 'MangaSource' }
    ],
    'demon-slayer': [
      { id: 'ch-01', title: 'Chương 1: Sự tàn khốc của số phận', comicId: 'demon-slayer', source: 'MangaSource' },
      { id: 'ch-02', title: 'Chương 2: Người thầy Urokodaki', comicId: 'demon-slayer', source: 'MangaSource' }
    ]
  };

  private mockPages: { [key: string]: string[] } = {
    'solo-leveling-ch-01': [
      'https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?w=800&q=80',
      'https://images.unsplash.com/photo-1618005198143-e528346d9a99?w=800&q=80',
      'https://images.unsplash.com/photo-1579783902614-a3fb3927b6a5?w=800&q=80'
    ],
    'solo-leveling-ch-02': [
      'https://images.unsplash.com/photo-1534447677768-be436bb09401?w=800&q=80',
      'https://images.unsplash.com/photo-1507525428034-b723cf961d3e?w=800&q=80'
    ]
  };

  currentSource = signal<string>('MangaDex');
  totalUnreadCount = signal<number>(0);

  constructor(
    private http: HttpClient,
    private authService: AuthService,
    private nativeScraper: NativeScraperService
  ) {}

  getExtensions(): Observable<any[]> {
    if (isNativeMobile()) {
      return of(this.nativeScraper.getBuiltInExtensions());
    }
    return this.http.get<any[]>(`${this.baseUrl}/api/extensions`).pipe(
      catchError(() => of(this.nativeScraper.getBuiltInExtensions()))
    );
  }

  loadExtension(url: string): Observable<any> {
    return this.http.post(`${this.baseUrl}/api/extensions/load`, { url }, { headers: this.authService.getAuthHeaders() });
  }

  deleteExtension(id: string): Observable<any> {
    return this.http.delete(`${this.baseUrl}/api/extensions/${id}`, { headers: this.authService.getAuthHeaders() });
  }

  // Proxy wrapper for images to avoid CORS & hotlink blocking
  getImageProxyUrl(originalUrl: string): string {
    if (!originalUrl) return '';
    if (originalUrl.startsWith('http://localhost') || originalUrl.startsWith('data:') || originalUrl.startsWith('blob:')) {
      return originalUrl;
    }
    // On native Android APK, SmartImgDirective loads images natively via CapacitorHttp with custom Referer
    if (isNativeMobile()) {
      return originalUrl;
    }
    // MangaDex has no hotlinking protection, so we load directly from their CDN to speed up
    if (originalUrl.includes('mangadex.org')) {
      return originalUrl;
    }
    return `${this.baseUrl}/api/proxy/image?url=${encodeURIComponent(originalUrl)}`;
  }

  // Browse list of comics (supports single source or 'ALL' cross-source aggregation)
  getComics(
    keyword?: string,
    filters?: { status?: string; genres?: string[]; sortBy?: string },
    allSourceNames?: string[]
  ): Observable<Comic[]> {
    if (this.currentSource() === 'ALL') {
      const names =
        allSourceNames && allSourceNames.length > 0
          ? allSourceNames
          : this.nativeScraper.getBuiltInExtensions().map((e) => e.name);
      return this.getComicsAcrossSources(names, keyword, filters);
    }
    return this.getComicsFromSource(this.currentSource(), keyword, filters);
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
        // Interleave results round-robin so every source shows up near the top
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
    useMockOnError = true
  ): Observable<Comic[]> {
    if (isNativeMobile()) {
      return from(this.nativeScraper.browse(sourceName, keyword, filters)).pipe(
        catchError(() => of([]))
      );
    }

    const payload: any = {
      source: sourceName,
      query: keyword
    };
    if (filters) {
      if (filters.status) payload.status = filters.status;
      if (filters.genres && filters.genres.length > 0) payload.genres = filters.genres;
      if (filters.sortBy) payload.sortBy = filters.sortBy;
    }

    return this.http.post<Comic[]>(`${this.proxyUrl}/browse`, payload).pipe(
      tap(comics => {
        comics.forEach(c => {
          if (!c.id.includes('::')) {
            c.id = `${c.source}::${c.id}`;
          }
          if (c.coverUrl) {
            c.coverUrl = this.getImageProxyUrl(c.coverUrl);
          }
        });
      }),
      catchError(() => {
        if (!useMockOnError) return of([]);
        const mock = keyword
          ? this.mockComics.filter(c => c.title.toLowerCase().includes(keyword.toLowerCase()))
          : this.mockComics;
        const copy = mock.map(c => ({ ...c }));
        copy.forEach(c => {
          if (!c.id.includes('::')) c.id = `${c.source}::${c.id}`;
        });
        return of(copy);
      })
    );
  }

  // Get detailed information of a comic
  getComicDetail(id: string): Observable<Comic> {
    const parts = id.split('::');
    const sourceName = parts.length > 1 ? parts[0] : this.currentSource();
    const realComicId = parts.length > 1 ? parts.slice(1).join('::') : id;

    if (isNativeMobile()) {
      const cacheKey = `${sourceName}::${realComicId}`;
      return from(this.nativeScraper.getDetail(sourceName, realComicId)).pipe(
        tap(detail => {
          this.nativeDetailCache.set(cacheKey, { detail, ts: Date.now() });
        }),
        catchError(() => {
          const comic = this.mockComics.find(c => c.id === realComicId) || this.mockComics[0];
          const copy = { ...comic };
          if (!copy.id.includes('::')) copy.id = `${copy.source}::${copy.id}`;
          return of(copy);
        })
      );
    }

    return this.http.post<Comic>(`${this.proxyUrl}/detail`, {
      source: sourceName,
      comicId: realComicId
    }).pipe(
      tap(comic => {
        if (!comic.id.includes('::')) {
          comic.id = `${comic.source}::${comic.id}`;
        }
        if (comic.coverUrl) {
          comic.coverUrl = this.getImageProxyUrl(comic.coverUrl);
        }
      }),
      catchError(() => {
        const comic = this.mockComics.find(c => c.id === realComicId) || this.mockComics[0];
        const copy = { ...comic };
        if (!copy.id.includes('::')) copy.id = `${copy.source}::${copy.id}`;
        return of(copy);
      })
    );
  }

  // Get chapters list
  getChapters(comicId: string): Observable<Chapter[]> {
    const parts = comicId.split('::');
    const sourceName = parts.length > 1 ? parts[0] : this.currentSource();
    const realComicId = parts.length > 1 ? parts.slice(1).join('::') : comicId;

    if (isNativeMobile()) {
      const cacheKey = `${sourceName}::${realComicId}`;
      const cached = this.nativeDetailCache.get(cacheKey);
      if (cached && Date.now() - cached.ts < 60_000) {
        return of(cached.detail.chapters || []);
      }
      return from(this.nativeScraper.getDetail(sourceName, realComicId)).pipe(
        tap(detail => this.nativeDetailCache.set(cacheKey, { detail, ts: Date.now() })),
        map(detail => detail.chapters || []),
        catchError(() => of([]))
      );
    }

    return this.http.post<Chapter[]>(`${this.proxyUrl}/chapters`, {
      source: sourceName,
      comicId: realComicId
    }).pipe(
      tap(chapters => {
        chapters.forEach(ch => {
          if (!ch.comicId.includes('::')) {
            ch.comicId = `${ch.source}::${ch.comicId}`;
          }
        });
      }),
      catchError(() => {
        const list = this.mockChapters[realComicId] || [];
        const copy = list.map(ch => ({
          ...ch,
          comicId: ch.comicId.includes('::') ? ch.comicId : `${ch.source}::${ch.comicId}`
        }));
        return of(copy);
      })
    );
  }

  // Get list of page URLs for a specific chapter
  getPages(comicId: string, chapterId: string): Observable<string[]> {
    const parts = comicId.split('::');
    const sourceName = parts.length > 1 ? parts[0] : this.currentSource();
    const realComicId = parts.length > 1 ? parts.slice(1).join('::') : comicId;

    if (isNativeMobile()) {
      return from(this.nativeScraper.getPages(sourceName, realComicId, chapterId)).pipe(
        catchError(() => of([]))
      );
    }

    return this.http.post<string[]>(`${this.proxyUrl}/pages`, {
      source: sourceName,
      comicId: realComicId,
      chapterId: chapterId
    }).pipe(
      catchError(() => {
        const key = `${realComicId}-${chapterId}`;
        const pages = this.mockPages[key] || [
          'https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?w=800&q=80',
          'https://images.unsplash.com/photo-1618005198143-e528346d9a99?w=800&q=80'
        ];
        return of(pages);
      })
    );
  }

  // --- LIBRARY & HISTORY API CONNECTION (Requires JWT) ---

  getBookmarkedComics(): Observable<any[]> {
    if (!this.authService.isAuthenticated()) return of([]);
    return this.http.get<any[]>(this.libraryUrl, { headers: this.authService.getAuthHeaders() }).pipe(
      tap(bookmarks => {
        bookmarks.forEach(b => {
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
        const local = localStorage.getItem('local_bookmarks');
        const list = local ? JSON.parse(local) : [];
        list.forEach((b: any) => {
          if (b.coverUrl) {
            b.coverUrl = this.getImageProxyUrl(b.coverUrl);
          }
        });
        return of(list);
      })
    );
  }

  checkLibraryUpdates(): Observable<any[]> {
    if (!this.authService.isAuthenticated()) return of([]);
    return this.http.post<any[]>(`${this.libraryUrl}/check-updates`, {}, { headers: this.authService.getAuthHeaders() }).pipe(
      tap(bookmarks => {
        bookmarks.forEach(b => {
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
    return this.http.post(this.libraryUrl, {
      comicIdOnSource: comic.id,
      sourceName: comic.source,
      comicTitle: comic.title,
      coverUrl: comic.coverUrl
    }, { headers: this.authService.getAuthHeaders() }).pipe(
      catchError(() => {
        const local = localStorage.getItem('local_bookmarks');
        let list: any[] = local ? JSON.parse(local) : [];
        const index = list.findIndex(b => b.comicIdOnSource === comic.id);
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
    if (!this.authService.isAuthenticated()) {
      return of([]);
    }
    return this.http.get<ReadingProgress[]>(this.historyUrl, { headers: this.authService.getAuthHeaders() }).pipe(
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
    if (!this.authService.isAuthenticated()) {
      return of(null);
    }
    return this.http.post(this.historyUrl, progress, { headers: this.authService.getAuthHeaders() }).pipe(
      catchError(() => {
        const local = localStorage.getItem('local_history');
        let list: ReadingProgress[] = local ? JSON.parse(local) : [];
        const index = list.findIndex(h => h.comicId === progress.comicId);
        if (index > -1) {
          list[index] = progress;
        } else {
          list.push(progress);
        }
        localStorage.setItem('local_history', JSON.stringify(list));
        return of({ success: true });
      })
    );
  }

  downloadChapter(progress: any): Observable<any> {
    return this.http.post(`${this.downloadUrl}/chapter`, progress);
  }

  getDownloadStatus(chapterId: string): Observable<any> {
    if (isNativeMobile()) {
      return this.http.get(`${this.downloadUrl}/status/${chapterId}`).pipe(
        timeout(2000),
        catchError(() => of({ status: 'NOT_DOWNLOADED' }))
      );
    }
    return this.http.get(`${this.downloadUrl}/status/${chapterId}`).pipe(
      catchError(() => of({ status: 'NOT_DOWNLOADED' }))
    );
  }

  getDownloadedChapters(comicId: string): Observable<any[]> {
    if (isNativeMobile()) {
      return this.http.get<any[]>(`${this.downloadUrl}/comic/${encodeURIComponent(comicId)}`).pipe(
        timeout(2000),
        catchError(() => of([]))
      );
    }
    return this.http.get<any[]>(`${this.downloadUrl}/comic/${encodeURIComponent(comicId)}`).pipe(
      catchError(() => of([]))
    );
  }

  getDownloadedList(): Observable<any[]> {
    return this.http.get<any[]>(`${this.downloadUrl}/list`).pipe(
      catchError(() => of([]))
    );
  }

  deleteDownloadedChapter(chapterId: string): Observable<any> {
    return this.http.delete(`${this.downloadUrl}/${chapterId}`);
  }
}
