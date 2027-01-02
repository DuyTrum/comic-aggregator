import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { ComicService, Comic, RankingType } from '../../services/comic.service';
import { OfflineStorageService } from '../../services/offline-storage.service';
import { SmartImgDirective } from '../../directives/smart-img.directive';

interface RankTabItem {
  key: RankingType;
  label: string;
  icon: string;
  subtitle: string;
}

@Component({
  selector: 'app-rankings',
  standalone: true,
  imports: [CommonModule, RouterLink, SmartImgDirective],
  templateUrl: './rankings.component.html',
  styleUrls: ['./rankings.component.css']
})
export class RankingsComponent implements OnInit {
  tabs: RankTabItem[] = [
    { key: 'hot', label: 'Đề cử · Hot', icon: 'local_fire_department', subtitle: 'Những bộ truyện đang được đọc nhiều và đề cử nổi bật' },
    { key: 'week', label: 'Top Tuần', icon: 'calendar_view_week', subtitle: 'Bảng xếp hạng truyện được đọc nhiều nhất trong 7 ngày qua' },
    { key: 'month', label: 'Top Tháng', icon: 'calendar_month', subtitle: 'Những tác phẩm bùng nổ nhất trong 30 ngày qua' },
    { key: 'day', label: 'Top Ngày', icon: 'today', subtitle: 'Truyện đang tăng trưởng lượt đọc nhanh nhất hôm nay' },
    { key: 'views', label: 'Nhiều lượt xem', icon: 'visibility', subtitle: 'Huyền thoại có tổng lượt xem cao nhất mọi thời đại' }
  ];

  activeTab: RankingType = 'week';
  extensions: any[] = [];
  selectedSource = 'TruyenQQ';
  actualSource = 'TruyenQQ';
  fallbackUsed = false;

  comics: Comic[] = [];
  isLoading = false;

  get topThree(): Comic[] {
    return this.comics.slice(0, 3);
  }

  get remainingComics(): Comic[] {
    return this.comics.slice(3);
  }

  get currentTabMeta(): RankTabItem {
    return this.tabs.find((t) => t.key === this.activeTab) || this.tabs[1];
  }

  constructor(
    public comicService: ComicService,
    public offlineStorage: OfflineStorageService,
    private route: ActivatedRoute,
    private router: Router
  ) {}

  ngOnInit(): void {
    const src = this.comicService.currentSource();
    this.selectedSource = src === 'ALL' ? 'TruyenQQ' : src;

    this.comicService.getExtensions().subscribe((exts) => {
      this.extensions = [...exts].sort((a, b) => {
        if (a.name === 'TruyenQQ') return -1;
        if (b.name === 'TruyenQQ') return 1;
        return a.name.localeCompare(b.name);
      });
    });

    this.route.queryParamMap.subscribe((params) => {
      const tabParam = (params.get('tab') || '').toLowerCase() as RankingType;
      const validKeys = this.tabs.map((t) => t.key);
      if (validKeys.includes(tabParam)) {
        this.activeTab = tabParam;
      }
      this.loadRankings();
    });
  }

  selectTab(tab: RankingType): void {
    if (this.activeTab === tab && this.comics.length > 0) return;
    this.activeTab = tab;
    this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { tab },
      queryParamsHandling: 'merge',
      replaceUrl: true
    });
    this.loadRankings();
  }

  selectSource(sourceName: string): void {
    if (this.selectedSource === sourceName) return;
    this.selectedSource = sourceName;
    this.loadRankings();
  }

  loadRankings(): void {
    if (!this.offlineStorage.isOnline()) {
      this.comics = [];
      return;
    }
    this.isLoading = true;
    this.comicService.getRankings(this.activeTab, this.selectedSource).subscribe({
      next: (res) => {
        this.comics = res.items || [];
        this.actualSource = res.actualSource || this.selectedSource;
        this.fallbackUsed = Boolean(res.fallbackUsed);
        this.isLoading = false;
      },
      error: () => {
        this.comics = [];
        this.isLoading = false;
      }
    });
  }

  trackByComic(_idx: number, comic: Comic): string {
    return comic.id;
  }
}
