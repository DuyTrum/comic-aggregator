import {
  Directive,
  ElementRef,
  EventEmitter,
  Input,
  OnChanges,
  OnDestroy,
  Output,
  SimpleChanges
} from '@angular/core';
import { isNativeMobile } from '../config';
import { NativeScraperService } from '../services/native-scraper.service';

export type SmartImgStatus = 'loading' | 'loaded' | 'error';

/**
 * Transparently renders comic cover & reader images across Desktop, Web/PWA, and Android APK.
 * - Priority decoding & eager loading for first visible pages
 * - Automatic exponential-backoff retry (up to 3 attempts) on transient network hiccups
 * - Supports manual reload via [retryToken]
 * - Wide prefetch margin (1800px) on Android APK via CapacitorHttp
 */
@Directive({
  selector: 'img[appSmartImg]',
  standalone: true
})
export class SmartImgDirective implements OnChanges, OnDestroy {
  @Input('appSmartImg') imageUrl: string | undefined = '';
  @Input() imgPriority: 'high' | 'auto' = 'auto';
  @Input() retryToken = 0;
  @Input() maxRetries = 3;
  @Output() imgState = new EventEmitter<SmartImgStatus>();

  private observer?: IntersectionObserver;
  private retryTimer?: any;
  private retries = 0;
  private destroyed = false;
  private currentRawUrl = '';

  private readonly onLoadBound = () => {
    if (this.destroyed) return;
    this.retries = 0;
    this.imgState.emit('loaded');
  };

  private readonly onErrorBound = () => {
    if (this.destroyed || !this.currentRawUrl) return;

    // Blob / data URLs cannot be retried over network
    if (this.currentRawUrl.startsWith('blob:') || this.currentRawUrl.startsWith('data:')) {
      this.imgState.emit('error');
      return;
    }

    if (this.retries < this.maxRetries) {
      this.retries++;
      const delayMs = this.retries === 1 ? 400 : this.retries === 2 ? 1000 : 2000;
      this.clearRetryTimer();
      this.retryTimer = setTimeout(() => {
        if (this.destroyed) return;
        if (isNativeMobile() && this.nativeScraper.needsNativeImageFetch(this.currentRawUrl)) {
          this.fetchNativeImage(this.currentRawUrl, true);
        } else {
          this.applyWebSrc(this.currentRawUrl, this.retries);
        }
      }, delayMs);
    } else {
      this.imgState.emit('error');
    }
  };

  constructor(
    private el: ElementRef<HTMLImageElement>,
    private nativeScraper: NativeScraperService
  ) {
    const imgEl = this.el.nativeElement;
    imgEl.addEventListener('load', this.onLoadBound);
    imgEl.addEventListener('error', this.onErrorBound);
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (!changes['imageUrl'] && !changes['retryToken'] && !changes['imgPriority']) {
      return;
    }

    this.disconnectObserver();
    this.clearRetryTimer();
    this.retries = 0;

    const url = this.imageUrl || '';
    this.currentRawUrl = url;
    const imgEl = this.el.nativeElement;

    if (!url) {
      imgEl.removeAttribute('src');
      return;
    }

    imgEl.decoding = 'async';
    try {
      (imgEl as any).fetchPriority = this.imgPriority;
    } catch {
      // ignore unsupported browsers
    }

    this.imgState.emit('loading');

    if (!isNativeMobile() || !this.nativeScraper.needsNativeImageFetch(url)) {
      imgEl.loading = this.imgPriority === 'high' ? 'eager' : 'lazy';
      this.applyWebSrc(url, this.retryToken > 0 ? this.retryToken : 0);
      return;
    }

    // Native Android: eager for priority images, generous 1800px lookahead for scrolled pages
    if (this.imgPriority === 'high' || typeof IntersectionObserver === 'undefined') {
      this.fetchNativeImage(url, this.retryToken > 0);
    } else {
      this.observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((e) => e.isIntersecting)) {
            this.disconnectObserver();
            this.fetchNativeImage(url, this.retryToken > 0);
          }
        },
        { rootMargin: '1800px 0px' }
      );
      this.observer.observe(imgEl);
    }
  }

  private applyWebSrc(url: string, attempt: number): void {
    const imgEl = this.el.nativeElement;
    imgEl.referrerPolicy = 'no-referrer';
    if (attempt > 0 && url.startsWith('http')) {
      const sep = url.includes('?') ? '&' : '?';
      imgEl.src = `${url}${sep}_r=${attempt}_${Date.now()}`;
    } else {
      imgEl.src = url;
    }
  }

  private async fetchNativeImage(url: string, forceRefresh = false): Promise<void> {
    const resolved = await this.nativeScraper.loadImageAsBlobUrl(url, forceRefresh);
    if (!this.destroyed) {
      this.el.nativeElement.src = resolved;
    }
  }

  private clearRetryTimer(): void {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = undefined;
    }
  }

  private disconnectObserver(): void {
    if (this.observer) {
      this.observer.disconnect();
      this.observer = undefined;
    }
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.disconnectObserver();
    this.clearRetryTimer();
    const imgEl = this.el.nativeElement;
    imgEl.removeEventListener('load', this.onLoadBound);
    imgEl.removeEventListener('error', this.onErrorBound);
  }
}
