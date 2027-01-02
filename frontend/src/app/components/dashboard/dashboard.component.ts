import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ComicService, Comic } from '../../services/comic.service';
import { AuthService } from '../../services/auth.service';
import { OfflineStorageService } from '../../services/offline-storage.service';
import { SmartImgDirective } from '../../directives/smart-img.directive';

@Component({
  selector: 'app-dashboard',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink, SmartImgDirective],
  templateUrl: './dashboard.component.html',
  styleUrls: ['./dashboard.component.css']
})
export class DashboardComponent implements OnInit {
  comics: Comic[] = [];
  searchQuery = '';
  isLoading = false;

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

  constructor(
    public comicService: ComicService,
    public authService: AuthService,
    public offlineStorage: OfflineStorageService
  ) {}

  ngOnInit() {
    this.selectedSource = this.comicService.currentSource();
    this.fetchExtensions();
    this.fetchComics();
  }

  fetchExtensions() {
    this.comicService.getExtensions().subscribe(exts => {
      this.extensions = exts;
      // Keep 'ALL' valid alongside loaded extension names
      if (
        this.selectedSource !== 'ALL' &&
        this.extensions.length > 0 &&
        !this.extensions.some(e => e.name === this.selectedSource)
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
    const sourceNames = this.extensions.map(e => e.name);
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

  onSearch() {
    this.fetchComics();
  }

  onSourceChangeNgModel() {
    this.comicService.currentSource.set(this.selectedSource);
    // Reset filters when switching sources to avoid incorrect querying
    this.selectedStatus = '';
    this.selectedGenres = [];
    this.selectedSort = 'latest';
    this.fetchComics();
  }

  toggleFilterPanel() {
    this.showFilterPanel = !this.showFilterPanel;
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
}
