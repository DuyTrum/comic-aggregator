import { Component, OnInit, HostListener } from '@angular/core';
import { RouterLink, RouterLinkActive, Router } from '@angular/router';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { AuthService } from '../../services/auth.service';
import { ComicService } from '../../services/comic.service';
import { NotificationService } from '../../services/notification.service';
import { OfflineStorageService } from '../../services/offline-storage.service';
import { SmartImgDirective } from '../../directives/smart-img.directive';
import {
  getApiBaseUrl,
  getCustomApiUrl,
  setCustomApiUrl,
  isNativeMobile
} from '../../config';

@Component({
  selector: 'app-navbar',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink, RouterLinkActive, SmartImgDirective],
  templateUrl: './navbar.component.html',
  styleUrls: ['./navbar.component.css']
})
export class NavbarComponent implements OnInit {
  deferredInstallPrompt: any = null;
  canInstallPwa = false;
  showServerModal = false;
  showNotifDropdown = false;
  scanStatusMsg = '';
  customServerUrl = '';
  currentActiveUrl = '';
  isNativeApp = isNativeMobile();

  constructor(
    public authService: AuthService,
    public comicService: ComicService,
    public notificationService: NotificationService,
    public offlineStorage: OfflineStorageService,
    private router: Router
  ) {}

  ngOnInit() {
    this.customServerUrl = getCustomApiUrl();
    this.currentActiveUrl = getApiBaseUrl();

    if (this.authService.isAuthenticated()) {
      this.comicService.getBookmarkedComics().subscribe();
    }
  }

  @HostListener('window:beforeinstallprompt', ['$event'])
  onBeforeInstallPrompt(event: Event) {
    event.preventDefault();
    this.deferredInstallPrompt = event;
    this.canInstallPwa = true;
  }

  @HostListener('window:appinstalled')
  onAppInstalled() {
    this.canInstallPwa = false;
    this.deferredInstallPrompt = null;
  }

  @HostListener('document:click')
  onDocumentClick() {
    this.showNotifDropdown = false;
  }

  toggleNotifDropdown(event: Event) {
    event.stopPropagation();
    this.showNotifDropdown = !this.showNotifDropdown;
    this.scanStatusMsg = '';
  }

  async manualCheckUpdates(event: Event) {
    event.stopPropagation();
    this.scanStatusMsg = '';
    const found = await this.notificationService.checkForUpdates(false);
    this.scanStatusMsg =
      found > 0
        ? `Phát hiện ${found} truyện có chương mới!`
        : 'Tất cả truyện đang đọc đều đã ở chương mới nhất.';
  }

  async enableSystemNotifications(event: Event) {
    event.stopPropagation();
    await this.notificationService.requestOsPermission();
  }

  async installPwa() {
    if (!this.deferredInstallPrompt) return;
    this.deferredInstallPrompt.prompt();
    const { outcome } = await this.deferredInstallPrompt.userChoice;
    if (outcome === 'accepted') {
      this.canInstallPwa = false;
    }
    this.deferredInstallPrompt = null;
  }

  openServerModal() {
    this.customServerUrl = getCustomApiUrl();
    this.currentActiveUrl = getApiBaseUrl();
    this.showServerModal = true;
  }

  closeServerModal() {
    this.showServerModal = false;
  }

  saveServerUrl() {
    setCustomApiUrl(this.customServerUrl);
    this.currentActiveUrl = getApiBaseUrl();
    this.showServerModal = false;
    window.location.reload();
  }

  resetServerUrl() {
    this.customServerUrl = '';
    setCustomApiUrl('');
    this.currentActiveUrl = getApiBaseUrl();
    this.showServerModal = false;
    window.location.reload();
  }

  isReaderPage(): boolean {
    return this.router.url.startsWith('/read/');
  }

  logout() {
    this.authService.logout();
    this.router.navigate(['/']);
  }
}
