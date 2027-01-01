import { Component, OnInit, OnDestroy } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { CommonModule } from '@angular/common';
import { firstValueFrom } from 'rxjs';
import { ComicService, Comic, Chapter, ReadingProgress } from '../../services/comic.service';
import { AuthService } from '../../services/auth.service';
import { AiService, AiComicCandidate } from '../../services/ai.service';
import { SmartImgDirective } from '../../directives/smart-img.directive';

@Component({
  selector: 'app-comic-detail',
  standalone: true,
  imports: [CommonModule, RouterLink, SmartImgDirective],
  templateUrl: './comic-detail.component.html',
  styleUrls: ['./comic-detail.component.css']
})
export class ComicDetailComponent implements OnInit, OnDestroy {
  comic!: Comic;
  chapters: Chapter[] = [];
  isBookmarked = false;
  lastReadProgress: ReadingProgress | null = null;
  isLoading = true;
  downloadedChaptersMap = new Map<string, any>();
  private activePolls = new Map<string, any>();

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
    public aiService: AiService
  ) {}

  ngOnInit() {
    this.route.paramMap.subscribe(params => {
      const id = params.get('id');
      if (id) {
        this.loadComicData(id);
      }
    });
  }

  ngOnDestroy() {
    this.activePolls.forEach(interval => clearInterval(interval));
    this.activePolls.clear();
  }

  private parseChapterNumber(title: string): number {
    const match = title.match(/(?:chapter|chương|chap|\b)\s*(\d+(?:\.\d+)?)/i);
    return match ? parseFloat(match[1]) : 0;
  }

  loadComicData(id: string) {
    this.isLoading = true;
    this.aiRecapText = '';
    this.similarComics = [];
    this.aiDetailError = '';
    
    // Load Comic detail
    this.comicService.getComicDetail(id).subscribe(comicData => {
      this.comic = comicData;

      // Load Chapters
      this.comicService.getChapters(id).subscribe(chaptersData => {
        // Sort chapters descending (newest first) for clean details view listing
        this.chapters = chaptersData.sort((a, b) => {
          const numA = this.parseChapterNumber(a.title);
          const numB = this.parseChapterNumber(b.title);
          return numB - numA;
        });

        // Load downloaded status
        this.comicService.getDownloadedChapters(id).subscribe({
          next: (downloads) => {
            downloads.forEach(d => {
              this.downloadedChaptersMap.set(d.chapterId, d);
              if (d.status === 'DOWNLOADING' || d.status === 'PENDING') {
                this.startPolling(d.chapterId);
              }
            });
            this.isLoading = false;
          },
          error: () => {
            this.isLoading = false;
          }
        });
      });

      // Load Bookmark status and reading history if authenticated
      if (this.authService.isAuthenticated()) {
        this.comicService.getBookmarkedComics().subscribe(bookmarks => {
          this.isBookmarked = bookmarks.some(b => b.comicIdOnSource === id);
        });

        this.comicService.getReadingHistory().subscribe(histories => {
          this.lastReadProgress = histories.find(h => h.comicId === id) || null;
        });
      } else {
        this.lastReadProgress = null;
      }
    });
  }

  toggleBookmark() {
    if (!this.authService.isAuthenticated()) {
      alert('Vui lòng đăng nhập để lưu vào thư viện!');
      return;
    }

    this.comicService.toggleBookmark(this.comic).subscribe(() => {
      this.isBookmarked = !this.isBookmarked;
    });
  }

  startPolling(chapterId: string) {
    if (this.activePolls.has(chapterId)) return;

    const interval = setInterval(() => {
      this.comicService.getDownloadStatus(chapterId).subscribe({
        next: (statusData) => {
          if (!statusData || statusData.status === 'NOT_DOWNLOADED') {
            this.downloadedChaptersMap.delete(chapterId);
            this.stopPolling(chapterId);
          } else {
            this.downloadedChaptersMap.set(chapterId, statusData);
            if (statusData.status === 'COMPLETED' || statusData.status === 'FAILED') {
              this.stopPolling(chapterId);
            }
          }
        },
        error: () => {
          this.stopPolling(chapterId);
        }
      });
    }, 2000);

    this.activePolls.set(chapterId, interval);
  }

  stopPolling(chapterId: string) {
    const interval = this.activePolls.get(chapterId);
    if (interval) {
      clearInterval(interval);
      this.activePolls.delete(chapterId);
    }
  }

  downloadChapter(chapter: Chapter, event: Event) {
    event.stopPropagation();
    event.preventDefault();

    if (!this.comic) return;

    const payload = {
      comicId: this.comic.id,
      comicTitle: this.comic.title,
      comicCover: this.comic.coverUrl,
      source: this.comic.source,
      chapterId: chapter.id,
      chapterTitle: chapter.title
    };

    // Set initial local state to PENDING
    this.downloadedChaptersMap.set(chapter.id, {
      status: 'PENDING',
      downloadedPages: 0,
      totalPages: 0
    });

    this.comicService.downloadChapter(payload).subscribe({
      next: (res) => {
        this.downloadedChaptersMap.set(chapter.id, res);
        this.startPolling(chapter.id);
      },
      error: (err) => {
        console.error('Failed to trigger download', err);
        this.downloadedChaptersMap.delete(chapter.id);
      }
    });
  }

  deleteDownload(chapterId: string, event: Event) {
    event.stopPropagation();
    event.preventDefault();

    if (confirm('Bạn có chắc chắn muốn xóa chương này khỏi máy tính không?')) {
      this.comicService.deleteDownloadedChapter(chapterId).subscribe({
        next: () => {
          this.downloadedChaptersMap.delete(chapterId);
          this.stopPolling(chapterId);
        },
        error: (err) => {
          console.error('Failed to delete downloaded chapter', err);
        }
      });
    }
  }

  getDownloadPercent(chapterId: string): number {
    const d = this.downloadedChaptersMap.get(chapterId);
    if (!d || !d.totalPages) return 0;
    return Math.round((d.downloadedPages / d.totalPages) * 100);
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

      // Auto-search top 3 similar recommendations across all 7 sources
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
