import { Component, OnInit, OnDestroy } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { CommonModule } from '@angular/common';
import { firstValueFrom } from 'rxjs';
import { ComicService, Comic, Chapter, ReadingProgress } from '../../services/comic.service';
import { AuthService } from '../../services/auth.service';
import { AiService, AiComicCandidate } from '../../services/ai.service';
import { OfflineStorageService } from '../../services/offline-storage.service';
import { SmartImgDirective } from '../../directives/smart-img.directive';

@Component({
  selector: 'app-comic-detail',
  standalone: true,
  imports: [CommonModule, RouterLink, SmartImgDirective],
  templateUrl: './comic-detail.component.html',
  styleUrls: ['./comic-detail.component.css']
})
export class ComicDetailComponent implements OnInit, OnDestroy {
  comic: Comic | null = null;
  chapters: Chapter[] = [];
  isBookmarked = false;
  lastReadProgress: ReadingProgress | null = null;
  isLoading = true;
  loadError = '';

  // Batch offline download state
  isBatchDownloading = false;
  batchStatusText = '';
  private batchAbortController: AbortController | null = null;

  // AI Recap & Similar Comics state
  isLoadingRecap = false;
  aiRecapText = '';
  isLoadingSimilar = false;
  similarComics: AiComicCandidate[] = [];
  aiDetailError = '';

  constructor(
    private route: ActivatedRoute,
    private comicService: ComicService,
    public authService: AuthService,
    public aiService: AiService,
    public offlineStorage: OfflineStorageService
  ) {}

  ngOnInit() {
    this.route.paramMap.subscribe((params) => {
      const id = params.get('id');
      if (id) {
        this.loadComicData(id);
      }
    });
  }

  ngOnDestroy() {
    this.cancelBatchDownload();
  }

  private parseChapterNumber(title: string): number {
    const match = (title || '').match(/(?:chapter|chương|chap|\b)\s*(\d+(?:\.\d+)?)/i);
    return match ? parseFloat(match[1]) : 0;
  }

  loadComicData(id: string) {
    this.isLoading = true;
    this.loadError = '';
    this.aiRecapText = '';
    this.similarComics = [];
    this.aiDetailError = '';
    this.batchStatusText = '';

    // Single unified request for comic detail + full chapter list (zero double-scraping!)
    this.comicService.getComicDetailWithChapters(id).subscribe({
      next: (comicData) => {
        this.comic = comicData;
        this.chapters = [...(comicData.chapters || [])].sort(
          (a, b) => this.parseChapterNumber(b.title) - this.parseChapterNumber(a.title)
        );
        this.isLoading = false;
      },
      error: () => {
        this.comic = null;
        this.chapters = [];
        this.isLoading = false;
        this.loadError = this.offlineStorage.isOnline()
          ? 'Không thể tải thông tin truyện từ nguồn này. Vui lòng thử lại sau.'
          : 'Bạn đang ngoại tuyến và truyện này chưa được lưu trong máy.';
      }
    });

    if (this.authService.isAuthenticated()) {
      this.comicService.getBookmarkedComics().subscribe((bookmarks) => {
        this.isBookmarked = bookmarks.some((b) => b.comicIdOnSource === id);
      });

      this.comicService.getReadingHistory().subscribe((histories) => {
        this.lastReadProgress = histories.find((h) => h.comicId === id) || null;
      });
    } else {
      // Also restore reading progress from local history for guests/offline
      this.comicService.getReadingHistory().subscribe((histories) => {
        this.lastReadProgress = histories.find((h) => h.comicId === id) || null;
      });
    }
  }

  toggleBookmark() {
    if (!this.authService.isAuthenticated()) {
      alert('Vui lòng đăng nhập để lưu vào thư viện!');
      return;
    }
    if (!this.comic) return;

    this.comicService.toggleBookmark(this.comic).subscribe(() => {
      this.isBookmarked = !this.isBookmarked;
    });
  }

  // ==================== DEVICE-LOCAL OFFLINE DOWNLOADS ====================

  getChapterDownloadState(chapterId: string): 'PINNED' | 'CACHED' | 'DOWNLOADING' | 'FAILED' | 'NONE' {
    if (!this.comic) return 'NONE';
    const prog = this.offlineStorage.getDownloadProgressSync(this.comic.id, chapterId);
    if (prog) {
      if (prog.status === 'DOWNLOADING' || prog.status === 'PENDING') return 'DOWNLOADING';
      if (prog.status === 'FAILED') return 'FAILED';
    }
    const saved = this.offlineStorage.getChapterRecordSync(this.comic.id, chapterId);
    if (saved) {
      return saved.isPinned ? 'PINNED' : 'CACHED';
    }
    return 'NONE';
  }

  getDownloadPercent(chapterId: string): number {
    if (!this.comic) return 0;
    const prog = this.offlineStorage.getDownloadProgressSync(this.comic.id, chapterId);
    if (!prog || !prog.totalPages) return 0;
    return Math.round((prog.downloadedPages / prog.totalPages) * 100);
  }

  getSavedChapterCount(): number {
    if (!this.comic) return 0;
    let count = 0;
    for (const ch of this.chapters) {
      if (this.offlineStorage.getChapterRecordSync(this.comic.id, ch.id)) {
        count++;
      }
    }
    return count;
  }

  async downloadChapter(chapter: Chapter, event: Event) {
    event.stopPropagation();
    event.preventDefault();
    if (!this.comic) return;

    await this.comicService.downloadChapterToDevice(this.comic, chapter, this.chapters, true);
  }

  async deleteDownload(chapterId: string, event: Event) {
    event.stopPropagation();
    event.preventDefault();
    if (!this.comic) return;

    if (confirm('Bạn có chắc chắn muốn xóa chương offline này khỏi thiết bị không?')) {
      await this.offlineStorage.deleteChapter(this.comic.id, chapterId);
    }
  }

  async downloadBatch(count: number | 'all') {
    if (!this.comic || this.isBatchDownloading || !this.offlineStorage.isOnline()) return;

    // Sort chapters ascending (ch 1 -> latest) so batch downloads follow reading order!
    const asc = [...this.chapters].sort(
      (a, b) => this.parseChapterNumber(a.title) - this.parseChapterNumber(b.title)
    );

    // Start from last read chapter if available, otherwise from chapter 1
    let startIdx = 0;
    if (this.lastReadProgress) {
      const idx = asc.findIndex((c) => c.id === this.lastReadProgress!.chapterId);
      if (idx >= 0) startIdx = idx;
    }

    const candidates = asc.slice(startIdx).filter((ch) => {
      const rec = this.offlineStorage.getChapterRecordSync(this.comic!.id, ch.id);
      return !rec || !rec.isPinned;
    });

    if (candidates.length === 0) {
      this.batchStatusText = 'Các chương tiếp theo đã được lưu offline đầy đủ!';
      return;
    }

    const targets = count === 'all' ? candidates : candidates.slice(0, count);
    if (count === 'all' && targets.length > 30) {
      const ok = confirm(
        `Bạn sắp tải ${targets.length} chương vào bộ nhớ máy để đọc offline. Quá trình này có thể tốn dung lượng. Tiếp tục?`
      );
      if (!ok) return;
    }

    this.isBatchDownloading = true;
    this.batchAbortController = new AbortController();
    let done = 0;

    try {
      for (const ch of targets) {
        if (this.batchAbortController.signal.aborted) break;
        this.batchStatusText = `Đang tải (${done + 1}/${targets.length}): ${ch.title}...`;
        const ok = await this.comicService.downloadChapterToDevice(
          this.comic,
          ch,
          this.chapters,
          true,
          this.batchAbortController.signal
        );
        if (ok) done++;
      }

      if (this.batchAbortController.signal.aborted) {
        this.batchStatusText = `Đã dừng tải. Đã lưu thành công ${done} chương offline.`;
      } else {
        this.batchStatusText = `Hoàn tất! Đã lưu ${done}/${targets.length} chương offline vào thiết bị.`;
      }
    } finally {
      this.isBatchDownloading = false;
      this.batchAbortController = null;
    }
  }

  cancelBatchDownload() {
    if (this.batchAbortController) {
      this.batchAbortController.abort();
    }
  }

  async generateAiRecap(): Promise<void> {
    if (!this.comic || this.isLoadingRecap) return;
    this.isLoadingRecap = true;
    this.aiDetailError = '';
    try {
      this.aiRecapText = await this.aiService.recapStory({
        title: this.comic.title,
        description: this.comic.description,
        currentChapter: this.lastReadProgress?.chapterTitle
      });
    } catch (err: any) {
      this.aiDetailError = err.message || 'Vui lòng cấu hình Gemini API Key ở mục AI Tìm Truyện.';
    } finally {
      this.isLoadingRecap = false;
    }
  }

  async loadSimilarComics(): Promise<void> {
    if (!this.comic || this.isLoadingSimilar) return;
    this.isLoadingSimilar = true;
    this.aiDetailError = '';
    try {
      const res = await this.aiService.recommendComics({
        mode: 'similar',
        comic: {
          title: this.comic.title,
          source: this.comic.source,
          tags: this.comic.tags,
          description: this.comic.description
        }
      });
      this.similarComics = (res.recommendations || []).map((r) => ({
        ...r,
        matchedComics: [],
        isSearchingMatches: false
      }));
      this.isLoadingSimilar = false;

      for (const item of this.similarComics.slice(0, 3)) {
        this.searchSimilarOnSources(item);
      }
    } catch (err: any) {
      this.isLoadingSimilar = false;
      this.aiDetailError = err.message || 'Vui lòng cấu hình Gemini API Key ở mục AI Tìm Truyện.';
    }
  }

  async searchSimilarOnSources(cand: AiComicCandidate): Promise<void> {
    cand.isSearchingMatches = true;
    const queries = [...(cand.searchQueries || []), cand.titleVi, cand.titleAlt].filter(
      (q) => q && q.trim().length > 1
    );
    try {
      for (const q of Array.from(new Set(queries)).slice(0, 2)) {
        const res = await firstValueFrom(this.comicService.searchAllSources(q));
        if (res && res.length > 0) {
          cand.matchedComics = res.slice(0, 4);
          break;
        }
      }
    } finally {
      cand.isSearchingMatches = false;
    }
  }
}
