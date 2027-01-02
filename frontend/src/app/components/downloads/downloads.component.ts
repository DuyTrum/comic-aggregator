import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router, RouterLink } from '@angular/router';
import { OfflineStorageService } from '../../services/offline-storage.service';
import { SmartImgDirective } from '../../directives/smart-img.directive';

export interface DownloadedComicGroup {
  comicId: string;
  comicTitle: string;
  comicCover: string;
  source: string;
  totalBytes: number;
  chapters: {
    chapterId: string;
    chapterTitle: string;
    totalPages: number;
    byteSize: number;
    isPinned: boolean;
    downloadedAt: Date;
  }[];
}

@Component({
  selector: 'app-downloads',
  standalone: true,
  imports: [CommonModule, RouterLink, SmartImgDirective],
  templateUrl: './downloads.component.html',
  styleUrls: ['./downloads.component.css']
})
export class DownloadsComponent implements OnInit {
  groupedDownloads: DownloadedComicGroup[] = [];
  isLoading = false;
  statusMessage = '';

  constructor(
    public offlineStorage: OfflineStorageService,
    private router: Router
  ) {}

  ngOnInit(): void {
    this.loadDownloads();
  }

  async loadDownloads(): Promise<void> {
    this.isLoading = true;
    try {
      await this.offlineStorage.refreshIndex();
      const rows = await this.offlineStorage.getAllSavedChapters();

      const groups = new Map<string, DownloadedComicGroup>();
      for (const item of rows) {
        if (!groups.has(item.comicId)) {
          const coverUrl = await this.offlineStorage.getCoverDisplayUrl(
            item.comicId,
            item.comicCover
          );
          groups.set(item.comicId, {
            comicId: item.comicId,
            comicTitle: item.comicTitle || 'Truyện không rõ tên',
            comicCover: coverUrl,
            source: item.source,
            totalBytes: 0,
            chapters: []
          });
        }
        const g = groups.get(item.comicId)!;
        g.totalBytes += item.byteSize || 0;
        g.chapters.push({
          chapterId: item.chapterId,
          chapterTitle: item.chapterTitle,
          totalPages: item.totalPages,
          byteSize: item.byteSize || 0,
          isPinned: item.isPinned,
          downloadedAt: new Date(item.downloadedAt)
        });
      }

      groups.forEach((g) => {
        g.chapters.sort(
          (a, b) => this.parseChapterNumber(a.chapterTitle) - this.parseChapterNumber(b.chapterTitle)
        );
      });

      this.groupedDownloads = Array.from(groups.values());
    } finally {
      this.isLoading = false;
    }
  }

  private parseChapterNumber(title: string): number {
    const match = (title || '').match(/(?:chapter|chương|chap|\b)\s*(\d+(?:\.\d+)?)/i);
    return match ? parseFloat(match[1]) : 0;
  }

  readChapter(comicId: string, chapterId: string): void {
    this.router.navigate(['/read', comicId, chapterId]);
  }

  goToDetail(comicId: string): void {
    this.router.navigate(['/comic', comicId]);
  }

  async pinChapter(comicId: string, chapterId: string, event: Event): Promise<void> {
    event.stopPropagation();
    await this.offlineStorage.pinExistingChapter(comicId, chapterId);
    await this.loadDownloads();
  }

  async deleteChapter(comicId: string, chapterId: string, event: Event): Promise<void> {
    event.stopPropagation();
    if (confirm('Bạn có chắc muốn xóa chương offline này khỏi thiết bị không?')) {
      await this.offlineStorage.deleteChapter(comicId, chapterId);
      await this.loadDownloads();
    }
  }

  async deleteComic(comicId: string, title: string, event: Event): Promise<void> {
    event.stopPropagation();
    if (confirm(`Xóa toàn bộ các chương offline của "${title}" khỏi thiết bị?`)) {
      await this.offlineStorage.deleteComic(comicId);
      await this.loadDownloads();
    }
  }

  async clearAutoCache(): Promise<void> {
    const removed = await this.offlineStorage.clearAutoCache();
    this.statusMessage =
      removed > 0
        ? `Đã dọn ${removed} chương lưu đệm tự động (các chương bạn tải cố định vẫn giữ nguyên).`
        : 'Không có chương lưu đệm tự động nào cần dọn.';
    await this.loadDownloads();
  }

  formatDate(date: Date): string {
    return new Date(date).toLocaleDateString('vi-VN', {
      year: 'numeric',
      month: 'short',
      day: 'numeric'
    });
  }
}
