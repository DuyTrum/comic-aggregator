import { Injectable } from '@angular/core';
import { CapacitorHttp } from '@capacitor/core';
import type { Comic, Chapter } from './comic.service';

const CHROME_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36';

const TRUYENQQ_BASE = 'https://truyenqqko.com';
const FOXTRUYEN_BASE = 'https://truyenggvn.com';
const NETTRUYEN_FALLBACK = 'https://hinettruyen.com';
const NHATTRUYEN_BASE = 'https://nhattruyenqq.com';
const DOCTRUYEN3Q_BASE = 'https://doctruyen3qhub.co';
const MANGAPILL_BASE = 'https://mangapill.com';

@Injectable({
  providedIn: 'root'
})
export class NativeScraperService {
  // Bounded LRU cache of Object URLs for hotlink-protected images (keeps mobile RAM low)
  private imageBlobCache = new Map<string, string>();
  private inflightImages = new Map<string, Promise<string>>();
  private readonly MAX_CACHED_IMAGES = 120;
  private netTruyenBase = NETTRUYEN_FALLBACK;
  private netTruyenCheckedAt = 0;

  // Bounded concurrency queue so Android WebView doesn't choke when many images mount at once
  private activeNativeFetches = 0;
  private readonly MAX_CONCURRENT_NATIVE_FETCHES = 4;
  private nativeFetchQueue: (() => void)[] = [];

  getBuiltInExtensions() {
    return [
      { id: 'native-truyenqq', name: 'TruyenQQ', version: '1.1.0', sourceUrl: 'native://truyenqq' },
      { id: 'native-nettruyen', name: 'NetTruyen', version: '1.0.0', sourceUrl: 'native://nettruyen' },
      { id: 'native-nhattruyen', name: 'NhatTruyen', version: '1.0.0', sourceUrl: 'native://nhattruyen' },
      { id: 'native-doctruyen3q', name: 'DocTruyen3Q', version: '1.0.0', sourceUrl: 'native://doctruyen3q' },
      { id: 'native-foxtruyen', name: 'FoxTruyen', version: '1.1.0', sourceUrl: 'native://foxtruyen' },
      { id: 'native-mangapill', name: 'MangaPill', version: '1.0.0', sourceUrl: 'native://mangapill' }
    ];
  }

  needsNativeImageFetch(url: string): boolean {
    if (!url) return false;
    if (
      url.startsWith('data:') ||
      url.startsWith('blob:') ||
      url.startsWith('assets/') ||
      url.startsWith('/') ||
      url.includes('unsplash.com') ||
      url.includes('/api/proxy/image') ||
      url.includes('/api/download/image')
    ) {
      return false;
    }
    return url.startsWith('http://') || url.startsWith('https://');
  }

  getRefererForUrl(urlStr: string): string {
    try {
      const host = new URL(urlStr).hostname.toLowerCase();
      const full = urlStr.toLowerCase();
      if (
        host.includes('truyenvua.com') ||
        host.includes('hinhhinh.com') ||
        host.includes('tintruyen.net') ||
        host.includes('truyenqq')
      ) {
        return TRUYENQQ_BASE + '/';
      }
      if (host.includes('truyengg') || host.includes('foxtruyen') || host.includes('cdnfox')) {
        return FOXTRUYEN_BASE + '/';
      }
      if (host.includes('beercloudy.com') || host.includes('nhattruyen')) {
        return NHATTRUYEN_BASE + '/';
      }
      if (
        host.includes('kcgsbok.com') ||
        host.includes('boxtruyen') ||
        host.includes('nettruyen') ||
        host.includes('hinettruyen')
      ) {
        return this.netTruyenBase + '/';
      }
      if (host.includes('anhvip.xyz') || full.includes('anhvip.xyz') || host.includes('doctruyen3q')) {
        return DOCTRUYEN3Q_BASE + '/';
      }
      if (host.includes('readdetectiveconan.com') || host.includes('mangapill')) {
        return MANGAPILL_BASE + '/';
      }
      return `https://${host}/`;
    } catch {
      return '';
    }
  }

  private async runWithNativeLimit<T>(fn: () => Promise<T>): Promise<T> {
    if (this.activeNativeFetches >= this.MAX_CONCURRENT_NATIVE_FETCHES) {
      await new Promise<void>((resolve) => this.nativeFetchQueue.push(resolve));
    }
    this.activeNativeFetches++;
    try {
      return await fn();
    } finally {
      this.activeNativeFetches--;
      const next = this.nativeFetchQueue.shift();
      if (next) next();
    }
  }

  private async base64ToBlob(base64Data: string, contentType: string): Promise<Blob> {
    try {
      // Native browser C++ base64 decoder: 5-10x faster and zero UI-thread stall
      const resp = await fetch(`data:${contentType};base64,${base64Data}`);
      return await resp.blob();
    } catch {
      const binaryStr = atob(base64Data);
      const bytes = new Uint8Array(binaryStr.length);
      for (let i = 0; i < binaryStr.length; i++) {
        bytes[i] = binaryStr.charCodeAt(i);
      }
      return new Blob([bytes], { type: contentType });
    }
  }

  async fetchImageAsBlob(originalUrl: string): Promise<Blob | null> {
    if (!originalUrl) return null;
    return this.runWithNativeLimit(async () => {
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          const res = await CapacitorHttp.get({
            url: originalUrl,
            responseType: 'blob',
            headers: {
              'User-Agent': CHROME_UA,
              Referer: this.getRefererForUrl(originalUrl),
              Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8'
            },
            connectTimeout: 12000,
            readTimeout: 15000
          });

          if (res.status === 200 && res.data && typeof res.data === 'string') {
            const contentType =
              (res.headers['Content-Type'] || res.headers['content-type'] || 'image/jpeg')
                .split(';')[0]
                .trim();
            return await this.base64ToBlob(res.data, contentType);
          }
          if (res.status >= 400 && res.status < 500 && res.status !== 429) {
            return null;
          }
        } catch {
          // retry
        }
        if (attempt < 3) {
          await new Promise((r) => setTimeout(r, attempt * 350));
        }
      }
      return null;
    });
  }

  async loadImageAsBlobUrl(originalUrl: string, forceRefresh = false): Promise<string> {
    if (!this.needsNativeImageFetch(originalUrl)) {
      return originalUrl;
    }

    if (!forceRefresh) {
      const cached = this.imageBlobCache.get(originalUrl);
      if (cached) {
        this.imageBlobCache.delete(originalUrl);
        this.imageBlobCache.set(originalUrl, cached);
        return cached;
      }

      const inflight = this.inflightImages.get(originalUrl);
      if (inflight) return inflight;
    }

    const promise = (async () => {
      try {
        const blob = await this.fetchImageAsBlob(originalUrl);
        if (!blob || blob.size === 0) return originalUrl;

        const blobUrl = URL.createObjectURL(blob);

        const prev = this.imageBlobCache.get(originalUrl);
        if (prev) {
          URL.revokeObjectURL(prev);
          this.imageBlobCache.delete(originalUrl);
        } else if (this.imageBlobCache.size >= this.MAX_CACHED_IMAGES) {
          const oldestKey = this.imageBlobCache.keys().next().value;
          if (oldestKey) {
            const oldBlobUrl = this.imageBlobCache.get(oldestKey);
            if (oldBlobUrl) URL.revokeObjectURL(oldBlobUrl);
            this.imageBlobCache.delete(oldestKey);
          }
        }
        this.imageBlobCache.set(originalUrl, blobUrl);
        return blobUrl;
      } catch {
        return originalUrl;
      } finally {
        this.inflightImages.delete(originalUrl);
      }
    })();

    this.inflightImages.set(originalUrl, promise);
    return promise;
  }

  private normalizeImg(url: string, baseUrl: string): string {
    if (!url) return '';
    if (url.startsWith('//')) return 'https:' + url;
    if (url.startsWith('/')) return baseUrl + url;
    return url;
  }

  private extractSlug(href: string, stripHtml = false): string {
    if (!href) return '';
    const match = href.match(/truyen-tranh\/([^/?#]+)/);
    if (!match) return '';
    return stripHtml ? match[1].replace(/\.html$/i, '') : match[1];
  }

  private encodeRelPath(href: string, prefix = '/truyen-tranh/'): string {
    if (!href) return '';
    const escaped = prefix.replace(/\//g, '\\/');
    const match = href.match(new RegExp(escaped + '([^?#]+)'));
    if (!match) return '';
    return match[1].replace(/\/$/, '').replace(/\//g, '__');
  }

  private parseHtml(html: string): Document {
    return new DOMParser().parseFromString(html || '', 'text/html');
  }

  async browse(
    source: string,
    query?: string,
    filters?: { status?: string; genres?: string[]; sortBy?: string }
  ): Promise<Comic[]> {
    const q = (query || '').trim();
    const sortBy = (filters?.sortBy || '').toLowerCase();
    if (!q && ['hot', 'views', 'day', 'week', 'month'].includes(sortBy)) {
      return this.getRankings(source, sortBy);
    }
    const src = (source || 'TruyenQQ').toLowerCase();
    if (src === 'foxtruyen') return this.browseTruyenClone(FOXTRUYEN_BASE, 'FoxTruyen', query);
    if (src === 'nettruyen') return this.browseMojoSite(await this.getNetTruyenBase(), 'NetTruyen', query, filters);
    if (src === 'nhattruyen') return this.browseMojoSite(NHATTRUYEN_BASE, 'NhatTruyen', query, filters);
    if (src === 'doctruyen3q') return this.browseDocTruyen3Q(query);
    if (src === 'mangapill') return this.browseMangaPill(query);
    return this.browseTruyenQQ(query);
  }

  async getRankings(source: string, type = 'week'): Promise<Comic[]> {
    const src = (source || 'TruyenQQ').toLowerCase();
    const t = (type || 'week').toLowerCase();

    if (src === 'foxtruyen') {
      const path =
        t === 'hot' ? '/' : t === 'day' ? '/top-ngay.html' : t === 'month' ? '/top-thang.html' : t === 'views' ? '/truyen-yeu-thich.html' : '/top-tuan.html';
      return this.scrapeTruyenRankings(FOXTRUYEN_BASE, 'FoxTruyen', path, t === 'hot');
    }
    if (src === 'nettruyen') {
      const base = await this.getNetTruyenBase();
      const path =
        t === 'hot' ? '/truyen-tranh-hot' : t === 'day' ? '/tim-truyen?sort=13' : t === 'month' ? '/tim-truyen?sort=11' : t === 'views' ? '/tim-truyen?sort=10' : '/tim-truyen?sort=12';
      return this.scrapeMojoRankings(base, 'NetTruyen', path, t === 'hot');
    }
    if (src === 'nhattruyen') {
      const path =
        t === 'hot' ? '/truyen-tranh-hot' : t === 'day' ? '/tim-truyen?sort=13' : t === 'month' ? '/tim-truyen?sort=11' : t === 'views' ? '/tim-truyen?sort=10' : '/tim-truyen?sort=12';
      return this.scrapeMojoRankings(NHATTRUYEN_BASE, 'NhatTruyen', path, t === 'hot');
    }
    if (src === 'doctruyen3q') {
      const path =
        t === 'hot' ? '/hot' : t === 'day' ? '/tim-truyen?sort=6' : t === 'month' ? '/tim-truyen?sort=3' : t === 'views' ? '/tim-truyen?sort=2' : '/tim-truyen?sort=5';
      return this.scrapeDocTruyen3QRankings(path, t === 'hot');
    }
    if (src === 'mangapill') {
      const list = await this.browseMangaPill();
      return list.map((c, idx) => ({ ...c, rank: idx + 1, isHot: t === 'hot' || idx < 10 }));
    }

    const path =
      t === 'hot'
        ? '/'
        : t === 'day'
          ? '/top-ngay.html'
          : t === 'month'
            ? '/top-thang.html'
            : t === 'views'
              ? '/tim-kiem-nang-cao.html?sort=4'
              : '/top-tuan.html';
    return this.scrapeTruyenRankings(TRUYENQQ_BASE, 'TruyenQQ', path, t === 'hot');
  }

  private formatViewCount(raw: string): string {
    if (!raw) return '';
    const cleaned = raw.trim();
    if (/[KMB]$/i.test(cleaned)) return cleaned.toUpperCase();
    const num = parseInt(cleaned.replace(/[^\d]/g, ''), 10);
    if (!num || isNaN(num)) return '';
    if (num >= 1_000_000) return (num / 1_000_000).toFixed(1).replace(/\.0$/, '') + 'M';
    if (num >= 1_000) return (num / 1_000).toFixed(1).replace(/\.0$/, '') + 'K';
    return String(num);
  }

  private async scrapeTruyenRankings(
    baseUrl: string,
    sourceName: string,
    path: string,
    isHotMode: boolean
  ): Promise<Comic[]> {
    const res = await CapacitorHttp.get({
      url: `${baseUrl}${path}`,
      headers: { 'User-Agent': CHROME_UA, Referer: baseUrl + '/' }
    });
    const doc = this.parseHtml(res.data);
    const selector = isHotMode && doc.querySelectorAll('#div_suggest li').length > 0
      ? '#div_suggest li'
      : 'ul.list_grid li, .comic-item';
    const comics: Comic[] = [];
    const seen = new Set<string>();
    doc.querySelectorAll(selector).forEach((el) => {
      const titleEl = el.querySelector('.book_name a, a.book_name');
      const title = (titleEl?.textContent || '').trim();
      const href = titleEl?.getAttribute('href') || el.querySelector('.book_avatar a')?.getAttribute('href') || '';
      const slug = this.extractSlug(href, true);
      const img = el.querySelector('.book_avatar img, .image-cover img');
      const coverUrl = img?.getAttribute('src') || img?.getAttribute('data-src') || img?.getAttribute('data-original') || '';
      const latestChapter = (el.querySelector('.last_chapter a')?.textContent || '').trim();
      const moreText = el.querySelector('.more-info')?.textContent || '';
      const vm = moreText.match(/Lượt xem:\s*([\d,.\sKMB]+)/i);
      const views = vm ? this.formatViewCount(vm[1]) : '';
      if (title && slug && !seen.has(slug)) {
        seen.add(slug);
        comics.push({
          id: `${sourceName}::${slug}`,
          title,
          source: sourceName,
          coverUrl,
          description: '',
          author: sourceName,
          status: 'Đang cập nhật',
          tags: [],
          views: views || undefined,
          latestChapter: latestChapter || undefined,
          isHot: isHotMode || el.querySelector('.type-label.hot') !== null,
          rank: comics.length + 1
        });
      }
    });
    return comics;
  }

  private async scrapeMojoRankings(
    baseUrl: string,
    sourceName: string,
    path: string,
    isHotMode: boolean
  ): Promise<Comic[]> {
    const res = await CapacitorHttp.get({
      url: `${baseUrl}${path}`,
      headers: { 'User-Agent': CHROME_UA, Referer: baseUrl + '/' }
    });
    const doc = this.parseHtml(res.data);
    const comics: Comic[] = [];
    const seen = new Set<string>();
    doc.querySelectorAll('.items .item').forEach((el) => {
      const titleLink = el.querySelector('figcaption h3 a, .image a');
      const title = (el.querySelector('figcaption h3 a')?.textContent || titleLink?.getAttribute('title') || '')
        .replace(/^Truyện tranh\s+/i, '')
        .trim();
      const href = titleLink?.getAttribute('href') || '';
      const m = href.match(/\/truyen-tranh\/([^/?#]+)/);
      const id = m ? m[1] : '';
      const img = el.querySelector('.image img');
      const rawCover =
        img?.getAttribute('data-original') || img?.getAttribute('data-src') || img?.getAttribute('data-retries') || img?.getAttribute('src') || '';
      const views = (el.querySelector('.pull-left')?.textContent || '').trim().split(/\s+/)[0] || '';
      const latestChapter = (el.querySelector('.chapter a')?.textContent || '').trim();
      if (title && id && !seen.has(id)) {
        seen.add(id);
        comics.push({
          id: `${sourceName}::${id}`,
          title,
          source: sourceName,
          coverUrl: this.normalizeImg(rawCover, baseUrl),
          description: '',
          author: sourceName,
          status: 'Đang cập nhật',
          tags: [],
          views: views || undefined,
          latestChapter: latestChapter || undefined,
          isHot: isHotMode,
          rank: comics.length + 1
        });
      }
    });
    return comics;
  }

  private async scrapeDocTruyen3QRankings(path: string, isHotMode: boolean): Promise<Comic[]> {
    const res = await CapacitorHttp.get({
      url: `${DOCTRUYEN3Q_BASE}${path}`,
      headers: { 'User-Agent': CHROME_UA, Referer: DOCTRUYEN3Q_BASE + '/' }
    });
    const doc = this.parseHtml(res.data);
    const comics: Comic[] = [];
    const seen = new Set<string>();
    doc.querySelectorAll('.item-manga').forEach((el) => {
      const linkEl = el.querySelector('h3 a, .caption h3 a, .image-item a');
      const title = (el.querySelector('h3 a, .caption a')?.textContent || linkEl?.getAttribute('title') || '').trim();
      const id = this.encodeRelPath(linkEl?.getAttribute('href') || '');
      const img = el.querySelector('.image-item img, img');
      const rawCover = img?.getAttribute('data-original') || img?.getAttribute('data-src') || img?.getAttribute('src') || '';
      const views = (el.querySelector('.info-manga span')?.textContent || '').trim();
      const latestChapter = (el.querySelector('.chapter-detail a')?.textContent || '').trim();
      if (title && id && !seen.has(id)) {
        seen.add(id);
        comics.push({
          id: `DocTruyen3Q::${id}`,
          title,
          source: 'DocTruyen3Q',
          coverUrl: this.normalizeImg(rawCover, DOCTRUYEN3Q_BASE),
          description: '',
          author: 'DocTruyen3Q',
          status: 'Đang cập nhật',
          tags: [],
          views: views || undefined,
          latestChapter: latestChapter || undefined,
          isHot: isHotMode,
          rank: comics.length + 1
        });
      }
    });
    return comics;
  }

  async getDetail(source: string, realComicId: string): Promise<Comic & { chapters: Chapter[] }> {
    const src = (source || 'TruyenQQ').toLowerCase();
    if (src === 'foxtruyen') return this.detailTruyenClone(FOXTRUYEN_BASE, 'FoxTruyen', realComicId, true);
    if (src === 'nettruyen') return this.detailMojoSite(await this.getNetTruyenBase(), 'NetTruyen', realComicId);
    if (src === 'nhattruyen') return this.detailMojoSite(NHATTRUYEN_BASE, 'NhatTruyen', realComicId);
    if (src === 'doctruyen3q') return this.detailDocTruyen3Q(realComicId);
    if (src === 'mangapill') return this.detailMangaPill(realComicId);
    return this.detailTruyenClone(TRUYENQQ_BASE, 'TruyenQQ', realComicId, false);
  }

  async getPages(source: string, _realComicId: string, chapterId: string): Promise<string[]> {
    const src = (source || 'TruyenQQ').toLowerCase();
    if (src === 'foxtruyen') return this.pagesTruyenClone(FOXTRUYEN_BASE, chapterId, true);
    if (src === 'nettruyen') return this.pagesMojoSite(await this.getNetTruyenBase(), chapterId);
    if (src === 'nhattruyen') return this.pagesMojoSite(NHATTRUYEN_BASE, chapterId);
    if (src === 'doctruyen3q') return this.pagesDocTruyen3Q(chapterId);
    if (src === 'mangapill') return this.pagesMangaPill(chapterId);
    return this.pagesTruyenClone(TRUYENQQ_BASE, chapterId, false);
  }

  private async getNetTruyenBase(): Promise<string> {
    if (Date.now() - this.netTruyenCheckedAt < 30 * 60 * 1000) {
      return this.netTruyenBase;
    }
    try {
      const res = await CapacitorHttp.get({
        url: 'https://gonettruyen.com/',
        headers: { 'User-Agent': CHROME_UA },
        connectTimeout: 6000
      });
      if (res.url && res.url.startsWith('http')) {
        this.netTruyenBase = new URL(res.url).origin;
      }
    } catch {
      this.netTruyenBase = NETTRUYEN_FALLBACK;
    }
    this.netTruyenCheckedAt = Date.now();
    return this.netTruyenBase;
  }

  // ==================== TRUYENQQ & FOXTRUYEN (TRUYENGG) ====================
  private async browseTruyenQQ(query?: string): Promise<Comic[]> {
    return this.browseTruyenClone(TRUYENQQ_BASE, 'TruyenQQ', query, '/truyen-moi-cap-nhat/trang-1.html');
  }

  private async browseTruyenClone(
    baseUrl: string,
    sourceName: string,
    query?: string,
    latestPath = '/'
  ): Promise<Comic[]> {
    const q = (query || '').trim();
    const comics: Comic[] = [];
    const seen = new Set<string>();

    if (!q) {
      const res = await CapacitorHttp.get({
        url: `${baseUrl}${latestPath}`,
        headers: { 'User-Agent': CHROME_UA, Referer: baseUrl + '/' }
      });
      const doc = this.parseHtml(res.data);
      doc.querySelectorAll('ul.list_grid li, .comic-item').forEach((el) => {
        const titleEl = el.querySelector('.book_name a, a.book_name');
        const title = (titleEl?.textContent || '').trim();
        const href =
          titleEl?.getAttribute('href') ||
          el.querySelector('.book_avatar a')?.getAttribute('href') ||
          '';
        const slug = this.extractSlug(href, true);
        const img = el.querySelector('.book_avatar img, .image-cover img');
        const coverUrl =
          img?.getAttribute('src') ||
          img?.getAttribute('data-src') ||
          img?.getAttribute('data-original') ||
          '';
        if (title && slug && !seen.has(slug)) {
          seen.add(slug);
          comics.push({
            id: `${sourceName}::${slug}`,
            title,
            source: sourceName,
            coverUrl,
            description: '',
            author: sourceName,
            status: 'Đang cập nhật',
            tags: []
          });
        }
      });
      return comics;
    }

    const res = await CapacitorHttp.post({
      url: `${baseUrl}/frontend/search/search`,
      headers: {
        'User-Agent': CHROME_UA,
        Referer: baseUrl + '/',
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      data: 'search=' + encodeURIComponent(q)
    });
    const doc = this.parseHtml(res.data);
    doc.querySelectorAll('li').forEach((el) => {
      const title = (el.querySelector('.search_info p.name, p.name')?.textContent || '').trim();
      const href = el.querySelector('a')?.getAttribute('href') || '';
      const slug = this.extractSlug(href, true);
      const img = el.querySelector('.search_avatar img, img');
      const coverUrl = img?.getAttribute('src') || img?.getAttribute('data-original') || '';
      if (title && slug && !seen.has(slug)) {
        seen.add(slug);
        comics.push({
          id: `${sourceName}::${slug}`,
          title,
          source: sourceName,
          coverUrl,
          description: '',
          author: sourceName,
          status: 'Đang cập nhật',
          tags: []
        });
      }
    });
    return comics;
  }

  private async detailTruyenClone(
    baseUrl: string,
    sourceName: string,
    comicId: string,
    addHtmlSuffix: boolean
  ): Promise<Comic & { chapters: Chapter[] }> {
    const cleanId = comicId.replace(/\.html$/i, '');
    const url = `${baseUrl}/truyen-tranh/${cleanId}${addHtmlSuffix ? '.html' : ''}`;
    const res = await CapacitorHttp.get({
      url,
      headers: { 'User-Agent': CHROME_UA, Referer: baseUrl + '/' }
    });
    const doc = this.parseHtml(res.data);

    const title = (doc.querySelector('h1')?.textContent || '').trim() || cleanId;
    const img = doc.querySelector('.book_avatar img, .fx-cover img');
    const coverUrl =
      img?.getAttribute('src') ||
      img?.getAttribute('data-original') ||
      img?.getAttribute('data-src') ||
      '';

    let description = (
      doc.querySelector('.story-detail-info p')?.textContent ||
      doc.querySelector('.story-detail-info')?.textContent ||
      doc.querySelector('.detail-content')?.textContent ||
      ''
    )
      .replace(/\s+/g, ' ')
      .trim();
    if (description.length > 500) description = description.substring(0, 500) + '...';

    let author = 'Đang cập nhật';
    let status = 'Đang cập nhật';
    doc.querySelectorAll('.list01 li, .list-info li').forEach((el) => {
      const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (txt.includes('Tác giả')) {
        const val = (el.querySelector('p.col-xs-9, a.org')?.textContent || '').trim();
        if (val) author = val;
      }
      if (txt.includes('Tình trạng')) {
        status = txt.includes('Hoàn thành') ? 'Đã hoàn thành' : 'Đang cập nhật';
      }
    });

    const tags: string[] = [];
    doc.querySelectorAll('.list01 a[href*="the-loai"], a[href*="the-loai"]').forEach((a) => {
      const text = (a.textContent || '').trim();
      if (text && !tags.includes(text) && tags.length < 6) tags.push(text);
    });

    const chapters: Chapter[] = [];
    const seenCh = new Set<string>();
    doc.querySelectorAll('.works-chapter-item a, .name-chap a').forEach((link) => {
      const chTitle = (link.textContent || '').replace(/\s+/g, ' ').trim();
      const chHref = link.getAttribute('href') || '';
      const chSlug = this.extractSlug(chHref, addHtmlSuffix);
      if (chTitle && chSlug && !/^Đọc\s/i.test(chTitle) && !seenCh.has(chSlug)) {
        seenCh.add(chSlug);
        chapters.push({
          id: chSlug,
          title: chTitle,
          comicId: `${sourceName}::${cleanId}`,
          source: sourceName
        });
      }
    });

    return {
      id: `${sourceName}::${cleanId}`,
      title,
      source: sourceName,
      coverUrl,
      description,
      author,
      status,
      tags,
      originalUrl: url,
      chapters
    };
  }

  private async pagesTruyenClone(
    baseUrl: string,
    chapterId: string,
    addHtmlSuffix: boolean
  ): Promise<string[]> {
    const clean = chapterId.replace(/\.html$/i, '');
    const res = await CapacitorHttp.get({
      url: `${baseUrl}/truyen-tranh/${clean}${addHtmlSuffix ? '.html' : ''}`,
      headers: { 'User-Agent': CHROME_UA, Referer: baseUrl + '/' }
    });
    const doc = this.parseHtml(res.data);
    const pages: string[] = [];
    doc.querySelectorAll('.page-chapter img, .chapter_content img, .content_detail img').forEach((img) => {
      const src = (
        img.getAttribute('data-original') ||
        img.getAttribute('data-src') ||
        img.getAttribute('src') ||
        ''
      ).trim();
      const lower = src.toLowerCase();
      if (
        src &&
        src.startsWith('http') &&
        !lower.includes('/template/frontend/images/banner') &&
        !lower.includes('logo') &&
        !pages.includes(src)
      ) {
        pages.push(src);
      }
    });
    return pages;
  }

  // ==================== NETTRUYEN & NHATTRUYEN ====================
  private async browseMojoSite(
    baseUrl: string,
    sourceName: string,
    query?: string,
    filters?: { status?: string; sortBy?: string }
  ): Promise<Comic[]> {
    const q = (query || '').trim();
    const qs: string[] = [];
    if (q) qs.push(`keyword=${encodeURIComponent(q)}`);
    if (filters?.status === 'completed' || filters?.status === 'Đã hoàn thành') qs.push('status=2');
    else if (filters?.status === 'ongoing') qs.push('status=1');
    if (filters?.sortBy === 'title_asc') qs.push('sort=5');

    const defaultPath = sourceName === 'NetTruyen' ? '/tim-truyen' : '/';
    const url = qs.length > 0 ? `${baseUrl}/tim-truyen?${qs.join('&')}` : `${baseUrl}${defaultPath}`;
    const res = await CapacitorHttp.get({
      url,
      headers: { 'User-Agent': CHROME_UA, Referer: baseUrl + '/' }
    });
    const doc = this.parseHtml(res.data);
    const comics: Comic[] = [];
    const seen = new Set<string>();

    doc.querySelectorAll('.items .item').forEach((el) => {
      const link = el.querySelector('figcaption h3 a') || el.querySelector('.image a');
      const title = (el.querySelector('figcaption h3 a')?.textContent || link?.getAttribute('title') || '')
        .replace(/^Truyện tranh\s+/i, '')
        .trim();
      const href = link?.getAttribute('href') || '';
      const id = this.extractSlug(href);
      const img = el.querySelector('.image img');
      const rawCover =
        img?.getAttribute('data-original') ||
        img?.getAttribute('data-retries') ||
        img?.getAttribute('data-src') ||
        img?.getAttribute('src') ||
        '';
      const coverUrl = this.normalizeImg(rawCover, baseUrl);
      if (title && id && !seen.has(id)) {
        seen.add(id);
        comics.push({
          id: `${sourceName}::${id}`,
          title,
          source: sourceName,
          coverUrl,
          description: (el.querySelector('.box_text')?.textContent || '').trim(),
          author: sourceName,
          status: 'Đang cập nhật',
          tags: []
        });
      }
    });
    return comics;
  }

  private async detailMojoSite(
    baseUrl: string,
    sourceName: string,
    comicId: string
  ): Promise<Comic & { chapters: Chapter[] }> {
    const url = `${baseUrl}/truyen-tranh/${comicId}`;
    const res = await CapacitorHttp.get({
      url,
      headers: { 'User-Agent': CHROME_UA, Referer: baseUrl + '/' }
    });
    const doc = this.parseHtml(res.data);

    const title = (doc.querySelector('h1.title-detail, h1')?.textContent || '').trim() || comicId;
    const img = doc.querySelector('.col-image img, .detail-info img');
    const coverUrl = this.normalizeImg(
      img?.getAttribute('data-original') ||
        img?.getAttribute('data-retries') ||
        img?.getAttribute('data-src') ||
        img?.getAttribute('src') ||
        '',
      baseUrl
    );

    let description = (
      doc.querySelector('.detail-content p')?.textContent ||
      doc.querySelector('.detail-content')?.textContent ||
      ''
    )
      .replace(/\s+/g, ' ')
      .trim();
    if (description.length > 500) description = description.slice(0, 500) + '...';

    const authorNodes = doc.querySelectorAll('li.author p.col-xs-8, .author p');
    const author =
      (authorNodes[authorNodes.length - 1]?.textContent || '').replace(/Tác giả/i, '').trim() ||
      'Đang cập nhật';
    const statusNodes = doc.querySelectorAll('li.status p.col-xs-8, .status p');
    const statusRaw = (statusNodes[statusNodes.length - 1]?.textContent || '').trim();
    const status = statusRaw.includes('Hoàn thành') ? 'Đã hoàn thành' : 'Đang cập nhật';

    const tags: string[] = [];
    doc.querySelectorAll('li.kind a, .kind a').forEach((a) => {
      const t = (a.textContent || '').trim();
      if (t && !tags.includes(t) && tags.length < 6) tags.push(t);
    });

    const chapters: Chapter[] = [];
    const seenCh = new Set<string>();
    doc.querySelectorAll('#nt_listchapter .chapter a, .list-chapter a').forEach((a) => {
      const chTitle = (a.textContent || '').replace(/\s+/g, ' ').trim();
      const chHref = a.getAttribute('href') || '';
      const chId = this.encodeRelPath(chHref);
      if (chTitle && chId && !/^Đọc\s/i.test(chTitle) && !seenCh.has(chId)) {
        seenCh.add(chId);
        chapters.push({
          id: chId,
          title: chTitle,
          comicId: `${sourceName}::${comicId}`,
          source: sourceName
        });
      }
    });

    return {
      id: `${sourceName}::${comicId}`,
      title,
      source: sourceName,
      coverUrl,
      description,
      author,
      status,
      tags,
      originalUrl: url,
      chapters
    };
  }

  private async pagesMojoSite(baseUrl: string, chapterId: string): Promise<string[]> {
    const rel = chapterId.replace(/__/g, '/');
    const res = await CapacitorHttp.get({
      url: `${baseUrl}/truyen-tranh/${rel}`,
      headers: { 'User-Agent': CHROME_UA, Referer: baseUrl + '/' }
    });
    const doc = this.parseHtml(res.data);
    const pages: string[] = [];
    doc.querySelectorAll('.page-chapter img, .reading-detail img').forEach((img) => {
      const raw =
        img.getAttribute('data-original') ||
        img.getAttribute('data-retries') ||
        img.getAttribute('data-src') ||
        img.getAttribute('src') ||
        '';
      const src = this.normalizeImg(raw, baseUrl);
      if (
        src &&
        src.startsWith('http') &&
        !src.includes('logo') &&
        !src.includes('thumb-default') &&
        !pages.includes(src)
      ) {
        pages.push(src);
      }
    });
    return pages;
  }

  // ==================== DOCTRUYEN3Q ====================
  private async browseDocTruyen3Q(query?: string): Promise<Comic[]> {
    const q = (query || '').trim();
    const url = q
      ? `${DOCTRUYEN3Q_BASE}/tim-truyen?keyword=${encodeURIComponent(q)}`
      : `${DOCTRUYEN3Q_BASE}/`;
    const res = await CapacitorHttp.get({
      url,
      headers: { 'User-Agent': CHROME_UA, Referer: DOCTRUYEN3Q_BASE + '/' }
    });
    const doc = this.parseHtml(res.data);
    const comics: Comic[] = [];
    const seen = new Set<string>();

    doc.querySelectorAll('.item-manga').forEach((el) => {
      const link = el.querySelector('h3 a, .caption a, .image-item a');
      const title = (
        el.querySelector('h3 a, .caption a')?.textContent ||
        link?.getAttribute('title') ||
        ''
      ).trim();
      const href = link?.getAttribute('href') || '';
      const id = this.encodeRelPath(href);
      const img = el.querySelector('.image-item img, img');
      const coverUrl = this.normalizeImg(
        img?.getAttribute('data-original') ||
          img?.getAttribute('data-src') ||
          img?.getAttribute('src') ||
          '',
        DOCTRUYEN3Q_BASE
      );
      if (title && id && !seen.has(id)) {
        seen.add(id);
        comics.push({
          id: `DocTruyen3Q::${id}`,
          title,
          source: 'DocTruyen3Q',
          coverUrl,
          description: '',
          author: 'DocTruyen3Q',
          status: 'Đang cập nhật',
          tags: []
        });
      }
    });
    return comics;
  }

  private async detailDocTruyen3Q(comicId: string): Promise<Comic & { chapters: Chapter[] }> {
    const rel = comicId.replace(/__/g, '/');
    const url = `${DOCTRUYEN3Q_BASE}/truyen-tranh/${rel}`;
    const res = await CapacitorHttp.get({
      url,
      headers: { 'User-Agent': CHROME_UA, Referer: DOCTRUYEN3Q_BASE + '/' }
    });
    const doc = this.parseHtml(res.data);

    const title = (doc.querySelector('h1.title-manga, h1')?.textContent || '').trim() || comicId;
    const img = doc.querySelector('.image-info img, .detail-info img');
    const coverUrl = this.normalizeImg(
      img?.getAttribute('data-original') ||
        img?.getAttribute('data-src') ||
        img?.getAttribute('src') ||
        '',
      DOCTRUYEN3Q_BASE
    );

    let description = (
      doc.querySelector('.detail-summary, .summary-content p')?.textContent || ''
    )
      .replace(/\s+/g, ' ')
      .trim();
    if (description.length > 500) description = description.slice(0, 500) + '...';

    const tags: string[] = [];
    doc.querySelectorAll('.category a, .list-genres a').forEach((a) => {
      const t = (a.textContent || '').trim();
      if (t && !tags.includes(t) && tags.length < 6) tags.push(t);
    });

    const chapters: Chapter[] = [];
    const seenCh = new Set<string>();
    doc.querySelectorAll('.list-chapter .chapters a, .row .chapters a').forEach((a) => {
      const chTitle = (a.textContent || '').replace(/\s+/g, ' ').trim();
      const chHref = a.getAttribute('href') || '';
      if (!chHref.includes('doctruyen3qhub.co/truyen-tranh/') && !chHref.startsWith('/truyen-tranh/')) {
        return;
      }
      const chId = this.encodeRelPath(chHref);
      if (chTitle && chId && !seenCh.has(chId)) {
        seenCh.add(chId);
        chapters.push({
          id: chId,
          title: chTitle,
          comicId: `DocTruyen3Q::${comicId}`,
          source: 'DocTruyen3Q'
        });
      }
    });

    return {
      id: `DocTruyen3Q::${comicId}`,
      title,
      source: 'DocTruyen3Q',
      coverUrl,
      description,
      author: 'DocTruyen3Q',
      status: 'Đang cập nhật',
      tags,
      originalUrl: url,
      chapters
    };
  }

  private async pagesDocTruyen3Q(chapterId: string): Promise<string[]> {
    const rel = chapterId.replace(/__/g, '/');
    const res = await CapacitorHttp.get({
      url: `${DOCTRUYEN3Q_BASE}/truyen-tranh/${rel}`,
      headers: { 'User-Agent': CHROME_UA, Referer: DOCTRUYEN3Q_BASE + '/' }
    });
    const doc = this.parseHtml(res.data);
    const pages: string[] = [];
    doc.querySelectorAll('.page-chapter img').forEach((img) => {
      const raw =
        img.getAttribute('data-original') ||
        img.getAttribute('data-src') ||
        img.getAttribute('src') ||
        '';
      const src = this.normalizeImg(raw, DOCTRUYEN3Q_BASE);
      if (src && src.startsWith('http') && !src.includes('3qhubco.jpg') && !pages.includes(src)) {
        pages.push(src);
      }
    });
    return pages;
  }

  // ==================== MANGAPILL ====================
  private async browseMangaPill(query?: string): Promise<Comic[]> {
    const q = (query || '').trim();
    const url = q
      ? `${MANGAPILL_BASE}/search?q=${encodeURIComponent(q)}`
      : `${MANGAPILL_BASE}/`;
    const res = await CapacitorHttp.get({
      url,
      headers: { 'User-Agent': CHROME_UA, Referer: MANGAPILL_BASE + '/' }
    });
    const doc = this.parseHtml(res.data);
    const comics: Comic[] = [];
    const seen = new Set<string>();

    const selector = q ? 'div > a[href^="/manga/"]' : 'a[href^="/manga/"]';
    doc.querySelectorAll(selector).forEach((el) => {
      const href = el.getAttribute('href') || '';
      const id = this.encodeRelPath(href, '/manga/');
      if (!id || seen.has(id)) return;

      const card = q ? el.parentElement : el.parentElement?.parentElement;
      const img = el.querySelector('img') || card?.querySelector('img');
      const coverUrl = img?.getAttribute('data-src') || img?.getAttribute('src') || '';
      const title = q
        ? (card?.querySelector('div.mt-3 a div')?.textContent || '').trim()
        : (el.querySelector('.font-black, .leading-tight')?.textContent || el.textContent || '')
            .replace(/\s+/g, ' ')
            .trim();

      if (title && coverUrl) {
        seen.add(id);
        comics.push({
          id: `MangaPill::${id}`,
          title,
          source: 'MangaPill',
          coverUrl,
          description: '',
          author: 'MangaPill',
          status: 'Đang cập nhật',
          tags: []
        });
      }
    });
    return comics;
  }

  private async detailMangaPill(comicId: string): Promise<Comic & { chapters: Chapter[] }> {
    const rel = comicId.replace(/__/g, '/');
    const url = `${MANGAPILL_BASE}/manga/${rel}`;
    const res = await CapacitorHttp.get({
      url,
      headers: { 'User-Agent': CHROME_UA, Referer: MANGAPILL_BASE + '/' }
    });
    const doc = this.parseHtml(res.data);

    const title = (doc.querySelector('h1')?.textContent || '').trim() || comicId;
    const coverUrl = doc.querySelector('img[data-src]')?.getAttribute('data-src') || '';
    let description = (doc.querySelector('p.text-sm')?.textContent || '').replace(/\s+/g, ' ').trim();
    if (description.length > 500) description = description.slice(0, 500) + '...';

    const tags: string[] = [];
    doc.querySelectorAll('a[href^="/search?genre="]').forEach((a) => {
      const t = (a.textContent || '').trim();
      if (t && !tags.includes(t) && tags.length < 6) tags.push(t);
    });

    const chapters: Chapter[] = [];
    const seenCh = new Set<string>();
    doc.querySelectorAll('a[href^="/chapters/"]').forEach((a) => {
      const chTitle = (a.textContent || '').replace(/\s+/g, ' ').trim();
      const chHref = a.getAttribute('href') || '';
      const chId = this.encodeRelPath(chHref, '/chapters/');
      if (chTitle && chId && !seenCh.has(chId)) {
        seenCh.add(chId);
        chapters.push({
          id: chId,
          title: chTitle,
          comicId: `MangaPill::${comicId}`,
          source: 'MangaPill'
        });
      }
    });

    return {
      id: `MangaPill::${comicId}`,
      title,
      source: 'MangaPill',
      coverUrl,
      description,
      author: 'MangaPill',
      status: 'Đang cập nhật',
      tags,
      originalUrl: url,
      chapters
    };
  }

  private async pagesMangaPill(chapterId: string): Promise<string[]> {
    const rel = chapterId.replace(/__/g, '/');
    const res = await CapacitorHttp.get({
      url: `${MANGAPILL_BASE}/chapters/${rel}`,
      headers: { 'User-Agent': CHROME_UA, Referer: MANGAPILL_BASE + '/' }
    });
    const doc = this.parseHtml(res.data);
    const pages: string[] = [];
    doc.querySelectorAll('chapter-page img, img.js-page').forEach((img) => {
      const src = img.getAttribute('data-src') || img.getAttribute('src') || '';
      if (src && src.startsWith('http') && !pages.includes(src)) pages.push(src);
    });
    return pages;
  }
}
