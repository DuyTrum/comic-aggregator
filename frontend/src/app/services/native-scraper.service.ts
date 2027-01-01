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

const MANGADEX_GENRE_MAP: Record<string, string> = {
  Action: '391b0423-d847-456f-aff0-8b0cfc03066b',
  Fantasy: 'cdad7e68-1419-41dd-95d2-4475ee6966a9',
  Comedy: '4d32b506-ff2e-4176-a8f2-95fbbd23d24e',
  Adventure: '87cc8730-130d-4172-8d9b-8c1b1384d097',
  Romance: '423e2eae-977e-4134-b68d-80f613a7b7ec',
  Drama: 'b9caf177-ad2d-491c-9f2c-e04551fda544',
  Historical: '337a0a82-2f3e-4d07-a0c7-0399d8be2d11',
  Demons: '3bbd0af3-583b-4ab8-a733-1437bf7ba845'
};

@Injectable({
  providedIn: 'root'
})
export class NativeScraperService {
  // Bounded LRU cache of Object URLs for hotlink-protected images (keeps mobile RAM low)
  private imageBlobCache = new Map<string, string>();
  private readonly MAX_CACHED_IMAGES = 90;
  private netTruyenBase = NETTRUYEN_FALLBACK;
  private netTruyenCheckedAt = 0;

  getBuiltInExtensions() {
    return [
      { id: 'native-truyenqq', name: 'TruyenQQ', version: '1.0.0', sourceUrl: 'native://truyenqq' },
      { id: 'native-nettruyen', name: 'NetTruyen', version: '1.0.0', sourceUrl: 'native://nettruyen' },
      { id: 'native-nhattruyen', name: 'NhatTruyen', version: '1.0.0', sourceUrl: 'native://nhattruyen' },
      { id: 'native-doctruyen3q', name: 'DocTruyen3Q', version: '1.0.0', sourceUrl: 'native://doctruyen3q' },
      { id: 'native-foxtruyen', name: 'FoxTruyen', version: '1.1.0', sourceUrl: 'native://foxtruyen' },
      { id: 'native-mangadex', name: 'MangaDex', version: '1.0.0', sourceUrl: 'native://mangadex' },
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
      url.includes('mangadex.org') ||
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

  async loadImageAsBlobUrl(originalUrl: string): Promise<string> {
    if (!this.needsNativeImageFetch(originalUrl)) {
      return originalUrl;
    }

    const cached = this.imageBlobCache.get(originalUrl);
    if (cached) {
      this.imageBlobCache.delete(originalUrl);
      this.imageBlobCache.set(originalUrl, cached);
      return cached;
    }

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

      if (res.status !== 200 || !res.data) {
        return originalUrl;
      }

      const contentType =
        (res.headers['Content-Type'] || res.headers['content-type'] || 'image/jpeg')
          .split(';')[0]
          .trim();

      const base64Data = typeof res.data === 'string' ? res.data : '';
      const binaryStr = atob(base64Data);
      const bytes = new Uint8Array(binaryStr.length);
      for (let i = 0; i < binaryStr.length; i++) {
        bytes[i] = binaryStr.charCodeAt(i);
      }

      const blob = new Blob([bytes], { type: contentType });
      const blobUrl = URL.createObjectURL(blob);

      if (this.imageBlobCache.size >= this.MAX_CACHED_IMAGES) {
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
    }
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
    const src = (source || 'MangaDex').toLowerCase();
    if (src === 'truyenqq') return this.browseTruyenQQ(query);
    if (src === 'foxtruyen') return this.browseTruyenClone(FOXTRUYEN_BASE, 'FoxTruyen', query);
    if (src === 'nettruyen') return this.browseMojoSite(await this.getNetTruyenBase(), 'NetTruyen', query, filters);
    if (src === 'nhattruyen') return this.browseMojoSite(NHATTRUYEN_BASE, 'NhatTruyen', query, filters);
    if (src === 'doctruyen3q') return this.browseDocTruyen3Q(query);
    if (src === 'mangapill') return this.browseMangaPill(query);
    return this.browseMangaDex(query, filters);
  }

  async getDetail(source: string, realComicId: string): Promise<Comic & { chapters: Chapter[] }> {
    const src = (source || 'MangaDex').toLowerCase();
    if (src === 'truyenqq') return this.detailTruyenClone(TRUYENQQ_BASE, 'TruyenQQ', realComicId, false);
    if (src === 'foxtruyen') return this.detailTruyenClone(FOXTRUYEN_BASE, 'FoxTruyen', realComicId, true);
    if (src === 'nettruyen') return this.detailMojoSite(await this.getNetTruyenBase(), 'NetTruyen', realComicId);
    if (src === 'nhattruyen') return this.detailMojoSite(NHATTRUYEN_BASE, 'NhatTruyen', realComicId);
    if (src === 'doctruyen3q') return this.detailDocTruyen3Q(realComicId);
    if (src === 'mangapill') return this.detailMangaPill(realComicId);
    return this.detailMangaDex(realComicId);
  }

  async getPages(source: string, _realComicId: string, chapterId: string): Promise<string[]> {
    const src = (source || 'MangaDex').toLowerCase();
    if (src === 'truyenqq') return this.pagesTruyenClone(TRUYENQQ_BASE, chapterId, false);
    if (src === 'foxtruyen') return this.pagesTruyenClone(FOXTRUYEN_BASE, chapterId, true);
    if (src === 'nettruyen') return this.pagesMojoSite(await this.getNetTruyenBase(), chapterId);
    if (src === 'nhattruyen') return this.pagesMojoSite(NHATTRUYEN_BASE, chapterId);
    if (src === 'doctruyen3q') return this.pagesDocTruyen3Q(chapterId);
    if (src === 'mangapill') return this.pagesMangaPill(chapterId);
    return this.pagesMangaDex(chapterId);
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

  // ==================== MANGADEX ====================
  private async browseMangaDex(
    query?: string,
    filters?: { status?: string; genres?: string[]; sortBy?: string }
  ): Promise<Comic[]> {
    let url =
      'https://api.mangadex.org/manga?limit=30&includes[]=cover_art&contentRating[]=safe&contentRating[]=suggestive';
    if (query && query.trim()) url += `&title=${encodeURIComponent(query.trim())}`;
    if (filters?.status) {
      const isCompleted = filters.status === 'Đã hoàn thành' || filters.status === 'completed';
      url += `&status[]=${isCompleted ? 'completed' : 'ongoing'}`;
    }
    if (filters?.genres && filters.genres.length > 0) {
      for (const g of filters.genres) {
        const uuid = MANGADEX_GENRE_MAP[g];
        if (uuid) url += `&includedTags[]=${uuid}`;
      }
    }
    if (filters?.sortBy === 'title_asc') url += '&order[title]=asc';
    else if (filters?.sortBy === 'title_desc') url += '&order[title]=desc';
    else url += '&order[latestUploadedChapter]=desc';

    const res = await CapacitorHttp.get({ url, headers: { 'User-Agent': 'ComicAggregator/1.0.0' } });
    const list = (res.data && res.data.data) || [];
    return list.map((manga: any) => {
      const title =
        manga.attributes.title.en ||
        manga.attributes.title.ja ||
        (Object.values(manga.attributes.title)[0] as string) ||
        'Untitled';
      const desc =
        manga.attributes.description.en ||
        manga.attributes.description.ja ||
        (Object.values(manga.attributes.description)[0] as string) ||
        'No description available.';
      const coverRel = (manga.relationships || []).find((r: any) => r.type === 'cover_art');
      const fileName = coverRel?.attributes?.fileName || '';
      const coverUrl = fileName
        ? `https://uploads.mangadex.org/covers/${manga.id}/${fileName}.256.jpg`
        : 'https://images.unsplash.com/photo-1607604276583-eef5d076aa5f?w=400&q=80';
      return {
        id: `MangaDex::${manga.id}`,
        title,
        source: 'MangaDex',
        coverUrl,
        description: desc.substring(0, 200) + (desc.length > 200 ? '...' : ''),
        author: 'MangaDex Creator',
        status: manga.attributes.status === 'completed' ? 'Đã hoàn thành' : 'Đang tiến hành',
        tags: (manga.attributes.tags || []).slice(0, 4).map((t: any) => t.attributes.name.en)
      };
    });
  }

  private async detailMangaDex(comicId: string): Promise<Comic & { chapters: Chapter[] }> {
    const detailRes = await CapacitorHttp.get({
      url: `https://api.mangadex.org/manga/${comicId}?includes[]=cover_art`,
      headers: { 'User-Agent': 'ComicAggregator/1.0.0' }
    });
    const manga = detailRes.data.data;
    const title =
      manga.attributes.title.en ||
      manga.attributes.title.ja ||
      (Object.values(manga.attributes.title)[0] as string) ||
      'Untitled';
    const desc =
      manga.attributes.description.en ||
      manga.attributes.description.ja ||
      (Object.values(manga.attributes.description)[0] as string) ||
      'No description available.';
    const coverRel = (manga.relationships || []).find((r: any) => r.type === 'cover_art');
    const fileName = coverRel?.attributes?.fileName || '';
    const coverUrl = fileName
      ? `https://uploads.mangadex.org/covers/${manga.id}/${fileName}.256.jpg`
      : 'https://images.unsplash.com/photo-1607604276583-eef5d076aa5f?w=400&q=80';

    const feedRes = await CapacitorHttp.get({
      url: `https://api.mangadex.org/manga/${comicId}/feed?limit=100&order[chapter]=asc&contentRating[]=safe&contentRating[]=suggestive`,
      headers: { 'User-Agent': 'ComicAggregator/1.0.0' }
    });

    const seen = new Set<string>();
    const chapters: Chapter[] = [];
    for (const ch of (feedRes.data && feedRes.data.data) || []) {
      const chapNum = ch.attributes.chapter || '0';
      const lang = ch.attributes.translatedLanguage || 'en';
      const key = `${chapNum}-${lang}`;
      if (!seen.has(key)) {
        seen.add(key);
        chapters.push({
          id: ch.id,
          title: `Chapter ${chapNum} [${lang.toUpperCase()}]${ch.attributes.title ? ': ' + ch.attributes.title : ''}`,
          comicId: `MangaDex::${comicId}`,
          source: 'MangaDex'
        });
      }
    }

    return {
      id: `MangaDex::${manga.id}`,
      title,
      source: 'MangaDex',
      coverUrl,
      description: desc,
      author: 'MangaDex Creator',
      status: manga.attributes.status === 'completed' ? 'Đã hoàn thành' : 'Đang tiến hành',
      tags: (manga.attributes.tags || []).slice(0, 4).map((t: any) => t.attributes.name.en),
      originalUrl: `https://mangadex.org/title/${comicId}`,
      chapters
    };
  }

  private async pagesMangaDex(chapterId: string): Promise<string[]> {
    const res = await CapacitorHttp.get({
      url: `https://api.mangadex.org/at-home/server/${chapterId}`,
      headers: { 'User-Agent': 'ComicAggregator/1.0.0' }
    });
    const host = res.data.baseUrl;
    const hash = res.data.chapter.hash;
    const filenames: string[] = res.data.chapter.data || [];
    return filenames.map((f) => `${host}/data/${hash}/${f}`);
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
      const src =
        img.getAttribute('data-original') ||
        img.getAttribute('data-src') ||
        img.getAttribute('src') ||
        '';
      if (src && src.startsWith('http') && !pages.includes(src)) pages.push(src);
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
