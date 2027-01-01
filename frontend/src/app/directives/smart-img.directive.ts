import { Directive, ElementRef, Input, OnChanges, OnDestroy } from '@angular/core';
import { isNativeMobile } from '../config';
import { NativeScraperService } from '../services/native-scraper.service';

/**
 * Transparently renders comic cover & reader images across Desktop, Web/PWA, and Android APK.
 * On Android APK (Capacitor), hotlink-protected TruyenQQ/FoxTruyen images are fetched natively
 * with custom Referer via CapacitorHttp & IntersectionObserver so no proxy server is required.
 */
@Directive({
  selector: 'img[appSmartImg]',
  standalone: true
})
export class SmartImgDirective implements OnChanges, OnDestroy {
  @Input('appSmartImg') imageUrl: string | undefined = '';

  private observer?: IntersectionObserver;
  private destroyed = false;

  constructor(
    private el: ElementRef<HTMLImageElement>,
    private nativeScraper: NativeScraperService
  ) {}

  ngOnChanges(): void {
    this.disconnectObserver();
    const url = this.imageUrl || '';
    const imgEl = this.el.nativeElement;

    if (!url) {
      imgEl.removeAttribute('src');
      return;
    }

    if (!isNativeMobile() || !this.nativeScraper.needsNativeImageFetch(url)) {
      imgEl.referrerPolicy = 'no-referrer';
      imgEl.src = url;
      return;
    }

    // Lazy-load hotlink-protected image only when near viewport on Android
    if (typeof IntersectionObserver !== 'undefined') {
      this.observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((e) => e.isIntersecting)) {
            this.disconnectObserver();
            this.fetchNativeImage(url);
          }
        },
        { rootMargin: '600px 0px' }
      );
      this.observer.observe(imgEl);
    } else {
      this.fetchNativeImage(url);
    }
  }

  private async fetchNativeImage(url: string) {
    const resolved = await this.nativeScraper.loadImageAsBlobUrl(url);
    if (!this.destroyed) {
      this.el.nativeElement.src = resolved;
    }
  }

  private disconnectObserver() {
    if (this.observer) {
      this.observer.disconnect();
      this.observer = undefined;
    }
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.disconnectObserver();
  }
}
