import { Component, OnInit, ViewChild, ElementRef, computed } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ComicService, Comic, RankingType } from '../../services/comic.service';
import { AuthService } from '../../services/auth.service';
import { HistoryService } from '../../services/history.service';
import { OfflineStorageService } from '../../services/offline-storage.service';
import { SmartImgDirective } from '../../directives/smart-img.directive';
import { setCustomApiUrl, getApiBaseUrl, isNativeMobile } from '../../config';

@Component({
  selector: 'app-dashboard',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink, SmartImgDirective],
  templateUrl: './dashboard.component.html',
  styleUrls: ['./dashboard.component.css']
})
export class DashboardComponent implements OnInit {
  @ViewChild('hotShelf') hotShelfRef?: ElementRef<HTMLDivElement>;

  comics: Comic[] = [];
  searchQuery = '';
  isLoading = false;

  // Featured / Hot Comics Shelf
  hotComics: Comic[] = [];
  hotSourceLabel = 'TruyenQQ';
  isLoadingHot = false;

  // Compact Rankings Widget (Week / Month / Day / Most Viewed)
  activeRankTab: RankingType = 'week';
  rankingTabs: { key: RankingType; label: string }[] = [
    { key: 'week', label: 'Top Tuần' },
    { key: 'month', label: 'Top Tháng' },
    { key: 'day', label: 'Top Ngày' },
    { key: 'views', label: 'Nhiều lượt xem' }
  ];
  rankedComics: Comic[] = [];
  rankingSourceLabel = 'TruyenQQ';
  isLoadingRankings = false;

  // Extension management properties
  extensions: any[] = [];
  selectedSource = 'TruyenQQ';
  newExtensionUrl = '';
  isAddingExtension = false;
  extensionError = '';
  showExtensionPanel = false;

  // Filter panel properties
  showFilterPanel = false;
  selectedStatus = '';
  selectedSort = 'latest';
  selectedGenres: string[] = [];
  popularGenres = ['Action', 'Fantasy', 'Comedy', 'Adventure', 'Romance', 'Drama', 'Historical', 'Demons'];

  // Top 3 recent reads for instant "Tiếp tục đọc" strip (zero extra network requests!)
  recentReads = computed(() => this.historyService.history().slice(0, 3));

  get isUsingCloudApi(): boolean {
    return !isNativeMobile() && !getApiBaseUrl().includes('localhost') && !getApiBaseUrl().includes('127.0.0.1');
  }

  constructor(
    public comicService: ComicService,
    public authService: AuthService,
    public historyService: HistoryService,
    public offlineStorage: OfflineStorageService
  ) {}

  ngOnInit() {
    this.selectedSource = this.comicService.currentSource();
    this.fetchExtensions();
    this.fetchComics();
    this.fetchHotComics();
    this.fetchRankings(this.activeRankTab);
  }

  fetchExtensions() {
    this.comicService.getExtensions().subscribe((exts) => {
      // Keep TruyenQQ first for instant default access
      this.extensions = [...exts].sort((a, b) => {
        if (a.name === 'TruyenQQ') return -1;
        if (b.name === 'TruyenQQ') return 1;
        return a.name.localeCompare(b.name);
      });
      if (
        this.selectedSource !== 'ALL' &&
        this.extensions.length > 0 &&
        !this.extensions.some((e) => e.name === this.selectedSource)
      ) {
        this.selectedSource = this.extensions[0].name;
        this.comicService.currentSource.set(this.selectedSource);
      }
    });
  }

  fetchComics() {
    this.isLoading = true;
    const filters = {
      status: this.selectedStatus || undefined,
      genres: this.selectedGenres.length > 0 ? this.selectedGenres : undefined,
      sortBy: this.selectedSort
    };
    const sourceNames = this.extensions.map((e) => e.name);
    this.comicService.getComics(this.searchQuery, filters, sourceNames).subscribe({
      next: (data) => {
        this.comics = data;
        this.isLoading = false;
      },
      error: () => {
        this.isLoading = false;
      }
    });
  }

  fetchHotComics() {
    if (!this.offlineStorage.isOnline()) {
      this.hotComics = [];
      return;
    }
    this.isLoadingHot = true;
    this.comicService.getRankings('hot', this.selectedSource).subscribe({
      next: (res) => {
        this.hotComics = (res.items || []).slice(0, 14);
        this.hotSourceLabel = res.actualSource || 'TruyenQQ';
        this.isLoadingHot = false;
      },
      error: () => {
        this.isLoadingHot = false;
      }
    });
  }

  fetchRankings(tab: RankingType) {
    this.activeRankTab = tab;
    if (!this.offlineStorage.isOnline()) {
      this.rankedComics = [];
      return;
    }
    this.isLoadingRankings = true;
    this.comicService.getRankings(tab, this.selectedSource).subscribe({
      next: (res) => {
        this.rankedComics = (res.items || []).slice(0, 10);
        this.rankingSourceLabel = res.actualSource || 'TruyenQQ';
        this.isLoadingRankings = false;
      },
      error: () => {
        this.isLoadingRankings = false;
      }
    });
  }

  scrollHotShelf(direction: number) {
    const el = this.hotShelfRef?.nativeElement;
    if (!el) return;
    el.scrollBy({ left: direction * 540, behavior: 'smooth' });
  }

  onSearch() {
    this.fetchComics();
  }

  selectSourceChip(sourceName: string) {
    if (this.selectedSource === sourceName) return;
    this.selectedSource = sourceName;
    this.onSourceChangeNgModel();
  }

  onSourceChangeNgModel() {
    this.comicService.currentSource.set(this.selectedSource);
    this.selectedStatus = '';
    this.selectedGenres = [];
    this.selectedSort = 'latest';
    this.fetchComics();
    this.fetchHotComics();
    this.fetchRankings(this.activeRankTab);
  }

  switchToSource(sourceName: string) {
    this.selectedSource = sourceName;
    this.onSourceChangeNgModel();
  }

  useLocalBackend() {
    setCustomApiUrl('http://localhost:8080');
    window.location.reload();
  }

  getSectionTitle(): string {
    if (!this.offlineStorage.isOnline()) return 'Truyện đã lưu ngoại tuyến';
    const srcLabel = this.selectedSource === 'ALL' ? 'tất cả nguồn' : this.selectedSource;
    if (this.searchQuery.trim()) return `Kết quả tìm "${this.searchQuery.trim()}" trên ${srcLabel}`;
    if (this.selectedSort === 'hot') return `Truyện Hot trên ${srcLabel}`;
    if (this.selectedSort === 'views') return `Nhiều lượt xem nhất trên ${srcLabel}`;
    if (this.selectedSort === 'week') return `Top Tuần trên ${srcLabel}`;
    if (this.selectedSort === 'month') return `Top Tháng trên ${srcLabel}`;
    return `Mới cập nhật trên ${srcLabel}`;
  }

  toggleFilterPanel() {
    this.showFilterPanel = !this.showFilterPanel;
    if (this.showFilterPanel) this.showExtensionPanel = false;
  }

  toggleGenre(genre: string) {
    const index = this.selectedGenres.indexOf(genre);
    if (index > -1) {
      this.selectedGenres.splice(index, 1);
    } else {
      this.selectedGenres.push(genre);
    }
    this.fetchComics();
  }

  isGenreSelected(genre: string): boolean {
    return this.selectedGenres.includes(genre);
  }

  clearFilters() {
    this.selectedStatus = '';
    this.selectedSort = 'latest';
    this.selectedGenres = [];
    this.fetchComics();
  }

  toggleExtensionPanel() {
    this.showExtensionPanel = !this.showExtensionPanel;
    if (this.showExtensionPanel) this.showFilterPanel = false;
  }

  addExtension() {
    if (!this.newExtensionUrl.trim()) return;
    this.isAddingExtension = true;
    this.extensionError = '';

    this.comicService.loadExtension(this.newExtensionUrl).subscribe({
      next: (newExt) => {
        this.isAddingExtension = false;
        this.newExtensionUrl = '';
        this.selectedSource = newExt.name;
        this.comicService.currentSource.set(newExt.name);
        alert(`Tải thành công Extension: ${newExt.name} (v${newExt.version})`);
        this.fetchExtensions();
        this.fetchComics();
      },
      error: (err) => {
        this.isAddingExtension = false;
        this.extensionError = err.error?.error || 'Không thể tải extension từ URL này.';
      }
    });
  }

  switchToTruyenQQ() {
    this.selectedSource = 'TruyenQQ';
    this.onSourceChangeNgModel();
  }

  deleteExtension(ext: any) {
    if (ext.name === 'TruyenQQ') {
      alert('Không thể xóa extension mặc định TruyenQQ!');
      return;
    }

    if (!confirm(`Bạn có chắc chắn muốn xóa Extension ${ext.name}?`)) {
      return;
    }

    this.comicService.deleteExtension(ext.id).subscribe({
      next: () => {
        alert(`Đã xóa Extension: ${ext.name}`);
        this.fetchExtensions();
        if (this.selectedSource === ext.name) {
          this.selectedSource = 'TruyenQQ';
          this.comicService.currentSource.set('TruyenQQ');
          this.fetchComics();
        }
      },
      error: (err) => {
        alert(err.error?.error || 'Lỗi khi xóa extension.');
      }
    });
  }

  getRouteComicId(source: string, comicId: string): string {
    return comicId.includes('::') ? comicId : `${source}::${comicId}`;
  }

  trackByComic(_idx: number, comic: Comic): string {
    return comic.id;
  }
}
