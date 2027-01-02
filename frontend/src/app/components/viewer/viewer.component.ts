import { Component, OnInit, OnDestroy, HostListener, Inject, PLATFORM_ID } from '@angular/core';
import { ActivatedRoute, RouterLink, Router } from '@angular/router';
import { CommonModule, isPlatformBrowser } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subject, firstValueFrom } from 'rxjs';
import { debounceTime, takeUntil } from 'rxjs/operators';
import { ComicService, Chapter, Comic } from '../../services/comic.service';
import { AuthService } from '../../services/auth.service';
import { HistoryService } from '../../services/history.service';
import { AiService } from '../../services/ai.service';
import { OfflineStorageService } from '../../services/offline-storage.service';
import { SmartImgDirective, SmartImgStatus } from '../../directives/smart-img.directive';

export interface ViewerPageItem {
  url: string;
  rawUrl: string;
  chapterId: string;
  chapterTitle: string;
  state: SmartImgStatus;
  retryToken: number;
}

@Component({
  selector: 'app-viewer',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink, SmartImgDirective],
  templateUrl: './viewer.component.html',
  styleUrls: ['./viewer.component.css']
})
export class ViewerComponent implements OnInit, OnDestroy {
  comicId = '';
  chapterId = '';
  comic: Comic | null = null;
  currentChapter: Chapter | null = null;
  chapters: Chapter[] = [];
  pages: ViewerPageItem[] = [];

  // Settings & Modes
  mode: 'webtoon' | 'manga' = 'webtoon';
  brightness = 100;
  showSettings = false;
  showChrome = true;
  theme: 'black' | 'dark' | 'sepia' | 'light' = 'black';
  webtoonWidth = 800;
  alignment: 'center' | 'left' = 'center';

  // Manga pagination & touch swipe state
  currentMangaPageIndex = 0;
  private touchStartX = 0;
  private touchStartY = 0;

  // AI Page Translation state
  showTranslationPanel = false;
  isTranslatingPage = false;
  pageTranslationText = '';
  pageTranslationError = '';

  // Fast loading, offline & resilient state
  isLoading = true;
  isPreloading = false;
  isReadingOffline = false;
  loadError = '';
  isOfflineBatchDownloading = false;
  offlineBatchMessage = '';
  preloadedChapterIds = new Set<string>();

  private ownedBlobUrls: string[] = [];
  private loadGeneration = 0;
  private autoCacheTimer: any = null;
  private scrollSubject = new Subject<number>();
  private destroy$ = new Subject<void>();

  constructor(
    private route: ActivatedRoute,
    private router: Router,
    private comicService: ComicService,
    public authService: AuthService,
    private historyService: HistoryService,
    public aiService: AiService,
    public offlineStorage: OfflineStorageService,
    @Inject(PLATFORM_ID) private platformId: Object
  ) {}

  ngOnInit() {
    if (isPlatformBrowser(this.platformId)) {
      const savedTheme = localStorage.getItem('reader_theme');
      if (savedTheme) this.theme = savedTheme as any;

      const savedWidth = localStorage.getItem('reader_webtoon_width');
      if (savedWidth) this.webtoonWidth = parseInt(savedWidth, 10);

      const savedAlign = localStorage.getItem('reader_alignment');
      if (savedAlign) this.alignment = savedAlign as any;

      const savedMode = localStorage.getItem('reader_mode');
      if (savedMode === 'webtoon' || savedMode === 'manga') this.mode = savedMode;
    }

    this.route.paramMap.pipe(takeUntil(this.destroy$)).subscribe((params) => {
      const cId = params.get('comicId');
      const chId = params.get('chapterId');
      if (cId && chId) {
        if (this.comicId !== cId || (this.chapterId !== chId && !this.preloadedChapterIds.has(chId))) {
          const sameComic = this.comicId === cId;
          this.comicId = cId;
          this.chapterId = chId;
          this.loadChapter(sameComic);
        }
      }
    });

    this.scrollSubject.pipe(debounceTime(1500), takeUntil(this.destroy$)).subscribe((scrollPos) => {
      this.syncProgress(scrollPos);
    });
  }

  ngOnDestroy() {
    this.loadGeneration++;
    if (this.autoCacheTimer) clearTimeout(this.autoCacheTimer);
    this.revokeOwnedBlobs();
    this.destroy$.next();
    this.destroy$.complete();
  }

  private revokeOwnedBlobs() {
    for (const url of this.ownedBlobUrls) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // ignore
      }
    }
    this.ownedBlobUrls = [];
  }

  private parseChapterNumber(title: string): number {
    const match = (title || '').match(/(?:chapter|chương|chap|\b)\s*(\d+(?:\.\d+)?)/i);
    return match ? parseFloat(match[1]) : 0;
  }

  private sortChaptersAsc(list: Chapter[]): Chapter[] {
    return [...list].sort((a, b) => this.parseChapterNumber(a.title) - this.parseChapterNumber(b.title));
  }

  async loadChapter(sameComic = false) {
    const gen = ++this.loadGeneration;
    if (this.autoCacheTimer) clearTimeout(this.autoCacheTimer);

    this.isLoading = true;
    this.loadError = '';
    this.isReadingOffline = false;
    this.currentMangaPageIndex = 0;
    this.pages = [];
    this.preloadedChapterIds.clear();
    this.revokeOwnedBlobs();

    if (isPlatformBrowser(this.platformId)) {
      window.scrollTo({ top: 0, behavior: 'instant' as any });
    }

    // 1. INSTANT LOCAL PATH (~2ms): Check IndexedDB first (works 100% offline AND zero-latency online!)
    try {
      const localData = await this.offlineStorage.getChapterPages(this.comicId, this.chapterId);
      if (gen !== this.loadGeneration) return;

      if (localData && localData.blobs.length > 0) {
        const pageItems: ViewerPageItem[] = localData.blobs.map((blob) => {
          const objUrl = URL.createObjectURL(blob);
          this.ownedBlobUrls.push(objUrl);
          return {
            url: objUrl,
            rawUrl: objUrl,
            chapterId: this.chapterId,
            chapterTitle: localData.record.chapterTitle,
            state: 'loading',
            retryToken: 0
          };
        });

        this.pages = pageItems;
        this.preloadedChapterIds.add(this.chapterId);
        this.isReadingOffline = true;
        this.isLoading = false;

        // Populate metadata immediately from IndexedDB
        await this.hydrateMetadataFromOffline(localData.record, gen);
        if (gen !== this.loadGeneration) return;

        this.restoreAndSaveHistory();

        // If online and we don't have full chapter list yet, silently refresh chapters in background
        if (this.offlineStorage.isOnline() && (!sameComic || this.chapters.length <= 1)) {
          this.comicService
            .getComicDetailWithChapters(this.comicId)
            .pipe(takeUntil(this.destroy$))
            .subscribe({
              next: (detail) => {
                if (gen !== this.loadGeneration) return;
                this.comic = detail;
                if (detail.chapters && detail.chapters.length > 0) {
                  this.chapters = this.sortChaptersAsc(detail.chapters);
                  this.currentChapter =
                    this.chapters.find((c) => c.id === this.chapterId) || this.currentChapter;
                }
                if (this.pages.length <= 8) this.preloadNextChapter();
              },
              error: () => {}
            });
        } else if (this.pages.length <= 8) {
          this.preloadNextChapter();
        }
        return;
      }
    } catch {
      // Proceed to online path
    }

    // 2. ONLINE PATH (Parallel fetch — ZERO serial waterfall!)
    if (!this.offlineStorage.isOnline()) {
      this.isLoading = false;
      this.loadError =
        'Bạn đang ngoại tuyến và chương này chưa được tải về thiết bị. Hãy mở mục "Đã tải" để đọc các chương offline.';
      return;
    }

    // Fire pages fetch immediately!
    const pagesPromise = firstValueFrom(this.comicService.getPages(this.comicId, this.chapterId));

    // Reuse existing comic & chapter list if switching chapters within the same comic
    const needsDetail = !sameComic || !this.comic || this.comic.id !== this.comicId || this.chapters.length === 0;
    const detailPromise = needsDetail
      ? firstValueFrom(this.comicService.getComicDetailWithChapters(this.comicId)).catch(() => null)
      : Promise.resolve(null);

    if (!needsDetail) {
      this.currentChapter = this.chapters.find((c) => c.id === this.chapterId) || null;
      if (this.comic && this.currentChapter && isPlatformBrowser(this.platformId)) {
        document.title = `${this.comic.title} - ${this.currentChapter.title}`;
      }
    } else {
      // Populate detail as soon as it resolves (don't block page rendering)
      detailPromise.then((detail) => {
        if (gen !== this.loadGeneration || !detail) return;
        this.comic = detail;
        this.chapters = this.sortChaptersAsc(detail.chapters || []);
        this.currentChapter = this.chapters.find((c) => c.id === this.chapterId) || null;

        if (this.currentChapter) {
          this.pages.forEach((p) => {
            if (p.chapterId === this.chapterId && !p.chapterTitle) {
              p.chapterTitle = this.currentChapter!.title;
            }
          });
          if (isPlatformBrowser(this.platformId)) {
            document.title = `${this.comic.title} - ${this.currentChapter.title}`;
          }
        }
        if (this.pages.length > 0) {
          this.restoreAndSaveHistory();
          if (this.pages.length <= 8) this.preloadNextChapter();
        }
      });
    }

    try {
      const rawUrls = await pagesPromise;
      if (gen !== this.loadGeneration) return;

      if (!rawUrls || rawUrls.length === 0) {
        this.isLoading = false;
        this.loadError =
          'Không tải được trang truyện cho chương này. Nguồn có thể đang bảo trì hoặc mạng bị gián đoạn.';
        return;
      }

      const chapTitle = this.currentChapter?.title || '';
      const mapped: ViewerPageItem[] = rawUrls.map((raw) => ({
        url: this.comicService.getImageProxyUrl(raw),
        rawUrl: raw,
        chapterId: this.chapterId,
        chapterTitle: chapTitle,
        state: 'loading',
        retryToken: 0
      }));

      this.pages = mapped;
      this.preloadedChapterIds.add(this.chapterId);
      this.isLoading = false;

      // Immediately pre-warm first 8 pages for blazing-fast scrolling / flipping
      this.comicService.preloadImageUrls(
        mapped.slice(0, 8).map((p) => p.url),
        4
      );

      if (!needsDetail) {
        this.restoreAndSaveHistory();
        if (mapped.length <= 8) this.preloadNextChapter();
      }

      // Gently auto-cache current chapter to IndexedDB in the background (after 1.8s so visible pages load first)
      this.autoCacheTimer = setTimeout(async () => {
        if (gen !== this.loadGeneration) return;
        const resolvedDetail = needsDetail ? await detailPromise : null;
        if (gen !== this.loadGeneration) return;
        const comicObj = this.comic || resolvedDetail;
        const chapterObj =
          this.currentChapter ||
          ({
            id: this.chapterId,
            title: this.chapterId,
            comicId: this.comicId,
            source: comicObj?.source || 'TruyenQQ'
          } as Chapter);
        if (comicObj) {
          this.comicService
            .autoCacheChapterPages(comicObj, chapterObj, rawUrls, this.chapters)
            .catch(() => {});
        }
      }, 1800);
    } catch {
      if (gen !== this.loadGeneration) return;
      this.isLoading = false;
      this.loadError = 'Kết nối bị gián đoạn khi tải chương. Vui lòng thử lại.';
    }
  }

  private async hydrateMetadataFromOffline(
    record: { comicId: string; comicTitle: string; comicCover: string; source: string; chapterId: string; chapterTitle: string },
    gen: number
  ) {
    const [comicMeta, savedChs] = await Promise.all([
      this.offlineStorage.getComicMetadata(this.comicId),
      this.offlineStorage.getChaptersForComic(this.comicId)
    ]);
    if (gen !== this.loadGeneration) return;

    const coverDisplay = await this.offlineStorage.getCoverDisplayUrl(
      this.comicId,
      comicMeta?.coverUrl || record.comicCover
    );

    if (comicMeta) {
      this.comic = {
        id: comicMeta.comicId,
        title: comicMeta.title,
        source: comicMeta.source,
        coverUrl: coverDisplay,
        description: comicMeta.description,
        author: comicMeta.author,
        status: comicMeta.status,
        tags: comicMeta.tags || [],
        originalUrl: comicMeta.originalUrl
      };
    } else if (!this.comic || this.comic.id !== this.comicId) {
      this.comic = {
        id: record.comicId,
        title: record.comicTitle,
        source: record.source,
        coverUrl: coverDisplay,
        description: '',
        author: record.source,
        status: 'Offline',
        tags: []
      };
    }

    // Prefer full saved chapter list if available when online; when offline show downloaded chapters so nav works!
    if (!this.offlineStorage.isOnline()) {
      this.chapters = this.sortChaptersAsc(
        savedChs.map((c) => ({
          id: c.chapterId,
          title: c.chapterTitle,
          comicId: c.comicId,
          source: c.source
        }))
      );
    } else if (comicMeta?.chapters && comicMeta.chapters.length > 0 && this.chapters.length === 0) {
      this.chapters = this.sortChaptersAsc(comicMeta.chapters);
    } else if (this.chapters.length === 0) {
      this.chapters = this.sortChaptersAsc(
        savedChs.map((c) => ({
          id: c.chapterId,
          title: c.chapterTitle,
          comicId: c.comicId,
          source: c.source
        }))
      );
    }

    this.currentChapter = this.chapters.find((c) => c.id === this.chapterId) || {
      id: record.chapterId,
      title: record.chapterTitle,
      comicId: record.comicId,
      source: record.source
    };

    if (this.comic && isPlatformBrowser(this.platformId)) {
      document.title = `${this.comic.title} - ${this.currentChapter.title}`;
    }
  }

  onPageImgState(page: ViewerPageItem, state: SmartImgStatus) {
    page.state = state;
  }

  retryPage(page: ViewerPageItem, event: Event) {
    event.stopPropagation();
    page.state = 'loading';
    page.retryToken++;
  }

  isCurrentChapterPinned(): boolean {
    const rec = this.offlineStorage.getChapterRecordSync(this.comicId, this.chapterId);
    return Boolean(rec && rec.isPinned);
  }

  isCurrentChapterCached(): boolean {
    return Boolean(this.offlineStorage.getChapterRecordSync(this.comicId, this.chapterId));
  }

  getCurrentDownloadPercent(): number | null {
    const prog = this.offlineStorage.getDownloadProgressSync(this.comicId, this.chapterId);
    if (!prog || (prog.status !== 'DOWNLOADING' && prog.status !== 'PENDING')) return null;
    if (!prog.totalPages) return 0;
    return Math.round((prog.downloadedPages / prog.totalPages) * 100);
  }

  async saveCurrentChapterOffline() {
    if (!this.comic || !this.currentChapter) return;
    if (this.isCurrentChapterPinned()) return;

    await this.comicService.downloadChapterToDevice(
      this.comic,
      this.currentChapter,
      this.chapters,
      true
    );
  }

  async downloadNextChaptersOffline(count = 5) {
    if (!this.comic || this.isOfflineBatchDownloading || !this.offlineStorage.isOnline()) return;
    const startIdx = this.getCurrentChapterIndex();
    if (startIdx < 0) return;

    const targets = this.chapters.slice(startIdx, startIdx + count);
    if (targets.length === 0) return;

    this.isOfflineBatchDownloading = true;
    let done = 0;
    try {
      for (const ch of targets) {
        this.offlineBatchMessage = `Đang lưu offline (${done + 1}/${targets.length}): ${ch.title}...`;
        await this.comicService.downloadChapterToDevice(this.comic, ch, this.chapters, true);
        done++;
      }
      this.offlineBatchMessage = `Đã lưu xong ${done} chương vào máy! Đọc không cần mạng.`;
    } catch {
      this.offlineBatchMessage = `Đã lưu ${done}/${targets.length} chương (một số chương bị gián đoạn).`;
    } finally {
      this.isOfflineBatchDownloading = false;
    }
  }

  setMode(newMode: 'webtoon' | 'manga') {
    if (this.mode === newMode) return;
    this.mode = newMode;
    if (isPlatformBrowser(this.platformId)) {
      localStorage.setItem('reader_mode', newMode);
    }
    if (newMode === 'manga') {
      this.currentMangaPageIndex = this.pages.findIndex((p) => p.chapterId === this.chapterId);
      if (this.currentMangaPageIndex < 0) this.currentMangaPageIndex = 0;
      this.warmUpcomingMangaPages();
    } else if (isPlatformBrowser(this.platformId)) {
      setTimeout(() => {
        const firstPage = document.querySelector(`.page-wrapper[data-chapter-id="${this.chapterId}"]`);
        if (firstPage) {
          firstPage.scrollIntoView({ behavior: 'smooth' });
        }
      }, 100);
    }
  }

  setTheme(newTheme: 'black' | 'dark' | 'sepia' | 'light') {
    this.theme = newTheme;
    if (isPlatformBrowser(this.platformId)) {
      localStorage.setItem('reader_theme', newTheme);
    }
  }

  setWebtoonWidth(newWidth: number) {
    this.webtoonWidth = newWidth;
    if (isPlatformBrowser(this.platformId)) {
      localStorage.setItem('reader_webtoon_width', newWidth.toString());
    }
  }

  setAlignment(newAlign: 'center' | 'left') {
    this.alignment = newAlign;
    if (isPlatformBrowser(this.platformId)) {
      localStorage.setItem('reader_alignment', newAlign);
    }
  }

  private warmUpcomingMangaPages() {
    const upcoming = this.pages
      .slice(this.currentMangaPageIndex + 1, this.currentMangaPageIndex + 4)
      .map((p) => p.url);
    if (upcoming.length > 0) {
      this.comicService.preloadImageUrls(upcoming, 3);
    }
  }

  async preloadNextChapter() {
    const currentIndex = this.getCurrentChapterIndex();
    if (currentIndex < 0 || currentIndex >= this.chapters.length - 1) return;

    const nextChapter = this.chapters[currentIndex + 1];
    if (this.preloadedChapterIds.has(nextChapter.id) || this.isPreloading) return;

    const gen = this.loadGeneration;
    this.isPreloading = true;

    try {
      // 1. Check IndexedDB offline storage first (instant!)
      const localData = await this.offlineStorage.getChapterPages(this.comicId, nextChapter.id);
      if (gen !== this.loadGeneration) return;

      if (localData && localData.blobs.length > 0) {
        const items: ViewerPageItem[] = localData.blobs.map((blob) => {
          const objUrl = URL.createObjectURL(blob);
          this.ownedBlobUrls.push(objUrl);
          return {
            url: objUrl,
            rawUrl: objUrl,
            chapterId: nextChapter.id,
            chapterTitle: nextChapter.title,
            state: 'loading',
            retryToken: 0
          };
        });
        this.pages = [...this.pages, ...items];
        this.preloadedChapterIds.add(nextChapter.id);
        return;
      }

      if (!this.offlineStorage.isOnline()) return;

      // 2. Online preload + pre-warm first 5 images + quiet background auto-cache
      const rawUrls = await firstValueFrom(this.comicService.getPages(this.comicId, nextChapter.id));
      if (gen !== this.loadGeneration || !rawUrls || rawUrls.length === 0) return;

      const items: ViewerPageItem[] = rawUrls.map((raw) => ({
        url: this.comicService.getImageProxyUrl(raw),
        rawUrl: raw,
        chapterId: nextChapter.id,
        chapterTitle: nextChapter.title,
        state: 'loading',
        retryToken: 0
      }));

      this.pages = [...this.pages, ...items];
      this.preloadedChapterIds.add(nextChapter.id);

      this.comicService.preloadImageUrls(
        items.slice(0, 6).map((p) => p.url),
        3
      );

      if (this.comic) {
        this.comicService
          .autoCacheChapterPages(this.comic, nextChapter, rawUrls, this.chapters)
          .catch(() => {});
      }
    } catch {
      // ignore background preload errors
    } finally {
      this.isPreloading = false;
    }
  }

  // Handle Scroll event in Webtoon mode
  @HostListener('window:scroll', [])
  onWindowScroll() {
    if (this.mode !== 'webtoon' || !isPlatformBrowser(this.platformId) || this.isLoading) return;

    const scrollPos = window.scrollY || document.documentElement.scrollTop;
    this.scrollSubject.next(Math.round(scrollPos));

    // 1. Proactively preload next chapter after passing 45% or within 3500px of bottom
    const totalHeight = document.documentElement.scrollHeight;
    const viewportHeight = window.innerHeight;
    const progressRatio = totalHeight > 0 ? (scrollPos + viewportHeight) / totalHeight : 0;
    if (progressRatio > 0.45 || totalHeight - (scrollPos + viewportHeight) < 3500) {
      this.preloadNextChapter();
    }

    // 2. Determine visible page & active chapter + pre-warm next 6 pages ahead
    const wrappers = document.querySelectorAll('.page-wrapper');
    let activeChapterId = '';
    let activeChapterTitle = '';
    let visibleIdx = -1;

    const viewportMiddle = window.innerHeight / 2;
    for (let i = 0; i < wrappers.length; i++) {
      const rect = wrappers[i].getBoundingClientRect();
      if (rect.top <= viewportMiddle && rect.bottom >= viewportMiddle) {
        visibleIdx = i;
        activeChapterId = wrappers[i].getAttribute('data-chapter-id') || '';
        activeChapterTitle = wrappers[i].getAttribute('data-chapter-title') || '';
        break;
      }
    }

    if (visibleIdx >= 0) {
      const lookahead = this.pages
        .slice(visibleIdx + 1, visibleIdx + 7)
        .map((p) => p.url);
      if (lookahead.length > 0) {
        this.comicService.preloadImageUrls(lookahead, 3);
      }
    }

    if (activeChapterId && activeChapterId !== this.chapterId) {
      this.chapterId = activeChapterId;
      this.currentChapter = this.chapters.find((c) => c.id === activeChapterId) || null;

      const newUrl = `/read/${this.comicId}/${activeChapterId}`;
      window.history.replaceState(null, '', newUrl);

      if (this.comic) {
        document.title = `${this.comic.title} - ${activeChapterTitle}`;
      }

      const firstPage = document.querySelector(`.page-wrapper[data-chapter-id="${activeChapterId}"]`);
      let relativeScrollPos = Math.round(scrollPos);
      if (firstPage) {
        const docScrollTop = window.scrollY || document.documentElement.scrollTop;
        const chapterOffsetTop = firstPage.getBoundingClientRect().top + docScrollTop;
        relativeScrollPos = Math.max(0, Math.round(scrollPos - chapterOffsetTop));
      }
      this.saveToHistory(relativeScrollPos);
    }
  }

  restoreAndSaveHistory() {
    this.comicService.getReadingHistory().subscribe({
      next: (historyList) => {
        const match = historyList.find((h) => h.comicId === this.comicId);
        let savedScrollPosition = 0;

        if (match && match.chapterId === this.chapterId) {
          savedScrollPosition = match.scrollPosition || 0;
        }

        if (this.mode === 'manga') {
          this.currentMangaPageIndex = Math.min(
            savedScrollPosition,
            Math.max(0, this.pages.length - 1)
          );
          this.warmUpcomingMangaPages();

          setTimeout(() => {
            const currentChapterPages = this.pages.filter((p) => p.chapterId === this.chapterId);
            if (this.currentMangaPageIndex >= currentChapterPages.length - 4) {
              this.preloadNextChapter();
            }
          }, 400);
        }

        this.saveToHistory(savedScrollPosition);

        if (this.mode === 'webtoon' && savedScrollPosition > 0 && isPlatformBrowser(this.platformId)) {
          setTimeout(() => {
            let attempts = 0;
            const targetScroll = savedScrollPosition;
            const scrollInterval = setInterval(() => {
              window.scrollTo({ top: targetScroll, behavior: 'instant' as any });
              attempts++;
              const currentScroll = window.scrollY || document.documentElement.scrollTop;
              if (Math.abs(currentScroll - targetScroll) < 5 || attempts > 12) {
                clearInterval(scrollInterval);
              }
            }, 200);
          }, 250);
        }
      },
      error: () => {
        this.saveToHistory(0);
      }
    });
  }

  saveToHistory(savedScrollPosition = 0) {
    if (!this.comic || !this.currentChapter) return;

    this.historyService
      .addHistory({
        comicId: this.comicId,
        comicTitle: this.comic.title,
        comicCover: this.comic.coverUrl,
        source: this.comic.source,
        lastChapterId: this.chapterId,
        lastChapterTitle: this.currentChapter.title,
        lastReadAt: new Date(),
        currentPage: savedScrollPosition,
        tags: this.comic.tags ? this.comic.tags.join(',') : ''
      } as any)
      .subscribe();
  }

  syncProgress(scrollPos: number) {
    const currentChapter = this.chapters.find((c) => c.id === this.chapterId) || this.currentChapter;
    if (!currentChapter || !this.comic) return;

    let relativeScrollPos = scrollPos;
    if (this.mode === 'webtoon' && isPlatformBrowser(this.platformId)) {
      const firstPage = document.querySelector(`.page-wrapper[data-chapter-id="${this.chapterId}"]`);
      if (firstPage) {
        const docScrollTop = window.scrollY || document.documentElement.scrollTop;
        const chapterOffsetTop = firstPage.getBoundingClientRect().top + docScrollTop;
        relativeScrollPos = Math.max(0, scrollPos - chapterOffsetTop);
      }
    }

    this.comicService
      .updateReadingHistory({
        comicId: this.comicId,
        source: this.comic.source,
        chapterId: this.chapterId,
        chapterTitle: currentChapter.title,
        scrollPosition: relativeScrollPos,
        tags: this.comic.tags ? this.comic.tags.join(',') : ''
      })
      .subscribe();
  }

  getRelativeMangaPageIndex(absoluteIndex: number): number {
    const activePage = this.pages[absoluteIndex];
    if (!activePage) return 0;

    const firstIndex = this.pages.findIndex((p) => p.chapterId === activePage.chapterId);
    return firstIndex >= 0 ? absoluteIndex - firstIndex : 0;
  }

  nextMangaPage() {
    if (this.currentMangaPageIndex < this.pages.length - 1) {
      this.currentMangaPageIndex++;
      this.warmUpcomingMangaPages();

      const activePage = this.pages[this.currentMangaPageIndex];
      if (activePage && activePage.chapterId !== this.chapterId) {
        this.chapterId = activePage.chapterId;
        this.currentChapter = this.chapters.find((c) => c.id === this.chapterId) || null;

        const newUrl = `/read/${this.comicId}/${this.chapterId}`;
        window.history.replaceState(null, '', newUrl);

        if (this.comic) {
          document.title = `${this.comic.title} - ${activePage.chapterTitle}`;
        }
      }

      const currentChapterPages = this.pages.filter((p) => p.chapterId === this.chapterId);
      const activeRelativeIndex = this.getRelativeMangaPageIndex(this.currentMangaPageIndex);
      if (activeRelativeIndex >= currentChapterPages.length - 4) {
        this.preloadNextChapter();
      }

      this.syncProgress(activeRelativeIndex);
    } else {
      this.goToNextChapter();
    }
  }

  prevMangaPage() {
    if (this.currentMangaPageIndex > 0) {
      this.currentMangaPageIndex--;

      const activePage = this.pages[this.currentMangaPageIndex];
      if (activePage && activePage.chapterId !== this.chapterId) {
        this.chapterId = activePage.chapterId;
        this.currentChapter = this.chapters.find((c) => c.id === this.chapterId) || null;

        const newUrl = `/read/${this.comicId}/${this.chapterId}`;
        window.history.replaceState(null, '', newUrl);

        if (this.comic) {
          document.title = `${this.comic.title} - ${activePage.chapterTitle}`;
        }
      }

      const relativeIndex = this.getRelativeMangaPageIndex(this.currentMangaPageIndex);
      this.syncProgress(relativeIndex);
    } else {
      this.goToPrevChapter();
    }
  }

  getCurrentChapterIndex(): number {
    return this.chapters.findIndex((c) => c.id === this.chapterId);
  }

  goToPrevChapter() {
    const currentIndex = this.getCurrentChapterIndex();
    if (currentIndex > 0) {
      const prevCh = this.chapters[currentIndex - 1];
      this.router.navigate(['/read', this.comicId, prevCh.id]);
    }
  }

  goToNextChapter() {
    const currentIndex = this.getCurrentChapterIndex();
    if (currentIndex >= 0 && currentIndex < this.chapters.length - 1) {
      const nextCh = this.chapters[currentIndex + 1];
      this.router.navigate(['/read', this.comicId, nextCh.id]);
    }
  }

  onChapterSelect(newChapterId: string) {
    if (newChapterId && newChapterId !== this.chapterId) {
      this.router.navigate(['/read', this.comicId, newChapterId]);
    }
  }

  toggleChrome() {
    if (this.showSettings || this.showTranslationPanel) {
      this.closeOverlays();
      return;
    }
    this.showChrome = !this.showChrome;
  }

  closeOverlays() {
    this.showSettings = false;
    this.showTranslationPanel = false;
  }

  onMangaTouchStart(event: TouchEvent) {
    if (event.touches.length !== 1) return;
    this.touchStartX = event.touches[0].clientX;
    this.touchStartY = event.touches[0].clientY;
  }

  onMangaTouchEnd(event: TouchEvent) {
    if (event.changedTouches.length !== 1) return;
    const dx = event.changedTouches[0].clientX - this.touchStartX;
    const dy = event.changedTouches[0].clientY - this.touchStartY;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      if (dx < 0) {
        this.nextMangaPage();
      } else {
        this.prevMangaPage();
      }
    }
  }

  onMangaTap(event: MouseEvent) {
    if (isPlatformBrowser(this.platformId) && window.innerWidth <= 768) {
      const ratio = event.clientX / window.innerWidth;
      if (ratio < 0.25) {
        this.prevMangaPage();
        return;
      }
      if (ratio > 0.75) {
        this.nextMangaPage();
        return;
      }
    }
    this.toggleChrome();
  }

  async translateVisiblePage(): Promise<void> {
    if (this.pages.length === 0 || this.isTranslatingPage) return;
    if (!this.offlineStorage.isOnline()) {
      this.showTranslationPanel = true;
      this.pageTranslationError = 'Cần kết nối mạng để dùng AI dịch trang.';
      return;
    }

    this.showTranslationPanel = true;
    this.isTranslatingPage = true;
    this.pageTranslationText = '';
    this.pageTranslationError = '';

    let targetUrl = this.pages[0].url;
    if (this.mode === 'manga') {
      targetUrl = this.pages[this.currentMangaPageIndex]?.url || targetUrl;
    } else if (isPlatformBrowser(this.platformId)) {
      const wrappers = document.querySelectorAll('.page-wrapper');
      const mid = window.innerHeight / 2;
      for (let i = 0; i < wrappers.length; i++) {
        const rect = wrappers[i].getBoundingClientRect();
        if (rect.top <= mid && rect.bottom >= mid) {
          targetUrl = this.pages[i]?.url || targetUrl;
          break;
        }
      }
    }

    try {
      this.pageTranslationText = await this.aiService.translatePage(targetUrl);
    } catch (err: any) {
      this.pageTranslationError =
        err?.error?.error || err?.message || 'Vui lòng cấu hình Gemini API Key ở mục AI Tìm Truyện.';
    } finally {
      this.isTranslatingPage = false;
    }
  }

  trackByPage(_index: number, item: ViewerPageItem): string {
    return `${item.chapterId}-${_index}`;
  }
}
