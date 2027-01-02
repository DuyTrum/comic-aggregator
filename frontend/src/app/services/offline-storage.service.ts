import { Injectable, signal } from '@angular/core';
import type { Comic, Chapter } from './comic.service';

export interface OfflineComicRecord {
  comicId: string;
  title: string;
  source: string;
  coverUrl: string;
  coverBlob?: Blob;
  description: string;
  author: string;
  status: string;
  tags: string[];
  originalUrl?: string;
  chapters: Chapter[];
  updatedAt: number;
}

export interface OfflineChapterRecord {
  key: string; // `${comicId}::${chapterId}`
  comicId: string;
  chapterId: string;
  chapterTitle: string;
  comicTitle: string;
  comicCover: string;
  source: string;
  totalPages: number;
  byteSize: number;
  isPinned: boolean;
  downloadedAt: number;
  lastAccessedAt: number;
}

interface OfflinePageRecord {
  key: string; // `${chapterKey}::${pageIndex}`
  chapterKey: string;
  pageIndex: number;
  blob: Blob;
  originalUrl: string;
}

export interface OfflineDownloadProgress {
  key: string;
  comicId: string;
  chapterId: string;
  status: 'PENDING' | 'DOWNLOADING' | 'COMPLETED' | 'FAILED';
  downloadedPages: number;
  totalPages: number;
  isPinned: boolean;
  error?: string;
}

const DB_NAME = 'ComAggrefOfflineDB';
const DB_VERSION = 1;
const STORE_COMICS = 'comics';
const STORE_CHAPTERS = 'chapters';
const STORE_PAGES = 'pages';

const MAX_AUTO_CACHED_CHAPTERS = 6;
const MAX_AUTO_CACHE_BYTES = 120 * 1024 * 1024; // 120 MB rolling auto-cache

@Injectable({
  providedIn: 'root'
})
export class OfflineStorageService {
  isOnline = signal<boolean>(typeof navigator !== 'undefined' ? navigator.onLine : true);
  savedChaptersMap = signal<Map<string, OfflineChapterRecord>>(new Map());
  activeDownloads = signal<Map<string, OfflineDownloadProgress>>(new Map());
  totalStorageBytes = signal<number>(0);
  pinnedChapterCount = signal<number>(0);
  autoCachedChapterCount = signal<number>(0);

  private dbPromise: Promise<IDBDatabase | null> | null = null;
  private inflightDownloads = new Map<string, Promise<boolean>>();
  private coverObjectUrls = new Map<string, string>();

  constructor() {
    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => this.isOnline.set(true));
      window.addEventListener('offline', () => this.isOnline.set(false));
      this.refreshIndex().catch(() => {});
    }
  }

  makeChapterKey(comicId: string, chapterId: string): string {
    return `${comicId}::${chapterId}`;
  }

  private openDb(): Promise<IDBDatabase | null> {
    if (typeof indexedDB === 'undefined') {
      return Promise.resolve(null);
    }
    if (!this.dbPromise) {
      this.dbPromise = new Promise((resolve) => {
        try {
          const req = indexedDB.open(DB_NAME, DB_VERSION);
          req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(STORE_COMICS)) {
              db.createObjectStore(STORE_COMICS, { keyPath: 'comicId' });
            }
            if (!db.objectStoreNames.contains(STORE_CHAPTERS)) {
              const chStore = db.createObjectStore(STORE_CHAPTERS, { keyPath: 'key' });
              chStore.createIndex('byComic', 'comicId', { unique: false });
              chStore.createIndex('byChapter', 'chapterId', { unique: false });
            }
            if (!db.objectStoreNames.contains(STORE_PAGES)) {
              const pgStore = db.createObjectStore(STORE_PAGES, { keyPath: 'key' });
              pgStore.createIndex('byChapterKey', 'chapterKey', { unique: false });
            }
          };
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      });
    }
    return this.dbPromise;
  }

  private idbReq<T>(req: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  private txDone(tx: IDBTransaction): Promise<void> {
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
    });
  }

  async refreshIndex(): Promise<void> {
    const db = await this.openDb();
    if (!db) return;

    const tx = db.transaction(STORE_CHAPTERS, 'readonly');
    const all = (await this.idbReq(tx.objectStore(STORE_CHAPTERS).getAll())) as OfflineChapterRecord[];

    const map = new Map<string, OfflineChapterRecord>();
    let bytes = 0;
    let pinned = 0;
    let autoCached = 0;

    for (const rec of all) {
      map.set(rec.key, rec);
      bytes += rec.byteSize || 0;
      if (rec.isPinned) pinned++;
      else autoCached++;
    }

    this.savedChaptersMap.set(map);
    this.totalStorageBytes.set(bytes);
    this.pinnedChapterCount.set(pinned);
    this.autoCachedChapterCount.set(autoCached);
  }

  getChapterRecordSync(comicId: string, chapterId: string): OfflineChapterRecord | undefined {
    return this.savedChaptersMap().get(this.makeChapterKey(comicId, chapterId));
  }

  getDownloadProgressSync(comicId: string, chapterId: string): OfflineDownloadProgress | undefined {
    return this.activeDownloads().get(this.makeChapterKey(comicId, chapterId));
  }

  private setDownloadProgress(progress: OfflineDownloadProgress | null, key: string): void {
    const next = new Map(this.activeDownloads());
    if (progress) next.set(key, progress);
    else next.delete(key);
    this.activeDownloads.set(next);
  }

  async saveComicMetadata(
    comic: Comic,
    chapters?: Chapter[],
    fetchCoverBlob?: (url: string) => Promise<Blob | null>
  ): Promise<void> {
    const db = await this.openDb();
    if (!db || !comic?.id) return;

    const existing = await this.getComicMetadata(comic.id);
    let coverBlob = existing?.coverBlob;

    if (!coverBlob && comic.coverUrl && fetchCoverBlob && this.isOnline()) {
      try {
        const fetched = await fetchCoverBlob(comic.coverUrl);
        if (fetched && fetched.size > 0) {
          coverBlob = fetched;
        }
      } catch {
        // ignore cover fetch error
      }
    }

    const record: OfflineComicRecord = {
      comicId: comic.id,
      title: comic.title || existing?.title || 'Truyện không rõ tên',
      source: comic.source || existing?.source || 'TruyenQQ',
      coverUrl: comic.coverUrl || existing?.coverUrl || '',
      coverBlob,
      description: comic.description || existing?.description || '',
      author: comic.author || existing?.author || 'Đang cập nhật',
      status: comic.status || existing?.status || 'Đang cập nhật',
      tags: comic.tags && comic.tags.length > 0 ? comic.tags : existing?.tags || [],
      originalUrl: comic.originalUrl || existing?.originalUrl,
      chapters: chapters && chapters.length > 0 ? chapters : existing?.chapters || [],
      updatedAt: Date.now()
    };

    const tx = db.transaction(STORE_COMICS, 'readwrite');
    tx.objectStore(STORE_COMICS).put(record);
    await this.txDone(tx);

    if (coverBlob && !this.coverObjectUrls.has(comic.id)) {
      this.coverObjectUrls.set(comic.id, URL.createObjectURL(coverBlob));
    }
  }

  async getComicMetadata(comicId: string): Promise<OfflineComicRecord | null> {
    const db = await this.openDb();
    if (!db) return null;
    const tx = db.transaction(STORE_COMICS, 'readonly');
    const rec = await this.idbReq(tx.objectStore(STORE_COMICS).get(comicId));
    return (rec as OfflineComicRecord) || null;
  }

  async getAllOfflineComics(): Promise<OfflineComicRecord[]> {
    const db = await this.openDb();
    if (!db) return [];
    const tx = db.transaction(STORE_COMICS, 'readonly');
    const list = (await this.idbReq(tx.objectStore(STORE_COMICS).getAll())) as OfflineComicRecord[];
    return list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  async getCoverDisplayUrl(comicId: string, fallbackUrl = ''): Promise<string> {
    const cached = this.coverObjectUrls.get(comicId);
    if (cached) return cached;
    const rec = await this.getComicMetadata(comicId);
    if (rec?.coverBlob) {
      const objUrl = URL.createObjectURL(rec.coverBlob);
      this.coverObjectUrls.set(comicId, objUrl);
      return objUrl;
    }
    return fallbackUrl || rec?.coverUrl || '';
  }

  async getChapterPages(
    comicId: string,
    chapterId: string
  ): Promise<{ record: OfflineChapterRecord; blobs: Blob[] } | null> {
    const db = await this.openDb();
    if (!db) return null;

    const key = this.makeChapterKey(comicId, chapterId);
    const tx = db.transaction([STORE_CHAPTERS, STORE_PAGES], 'readonly');
    const record = (await this.idbReq(tx.objectStore(STORE_CHAPTERS).get(key))) as
      | OfflineChapterRecord
      | undefined;

    if (!record || record.totalPages <= 0) return null;

    const pageIndex = tx.objectStore(STORE_PAGES).index('byChapterKey');
    const pages = (await this.idbReq(pageIndex.getAll(key))) as OfflinePageRecord[];
    if (!pages || pages.length === 0) return null;

    pages.sort((a, b) => a.pageIndex - b.pageIndex);

    // Touch lastAccessedAt asynchronously for LRU auto-cache
    setTimeout(() => {
      this.touchChapterAccess(key).catch(() => {});
    }, 0);

    return {
      record,
      blobs: pages.map((p) => p.blob)
    };
  }

  private async touchChapterAccess(key: string): Promise<void> {
    const db = await this.openDb();
    if (!db) return;
    const tx = db.transaction(STORE_CHAPTERS, 'readwrite');
    const store = tx.objectStore(STORE_CHAPTERS);
    const rec = (await this.idbReq(store.get(key))) as OfflineChapterRecord | undefined;
    if (rec) {
      rec.lastAccessedAt = Date.now();
      store.put(rec);
    }
    await this.txDone(tx);
  }

  async getChaptersForComic(comicId: string): Promise<OfflineChapterRecord[]> {
    const db = await this.openDb();
    if (!db) return [];
    const tx = db.transaction(STORE_CHAPTERS, 'readonly');
    const idx = tx.objectStore(STORE_CHAPTERS).index('byComic');
    const rows = (await this.idbReq(idx.getAll(comicId))) as OfflineChapterRecord[];
    return rows || [];
  }

  async getAllSavedChapters(): Promise<OfflineChapterRecord[]> {
    const db = await this.openDb();
    if (!db) return [];
    const tx = db.transaction(STORE_CHAPTERS, 'readonly');
    const rows = (await this.idbReq(tx.objectStore(STORE_CHAPTERS).getAll())) as OfflineChapterRecord[];
    return (rows || []).sort((a, b) => (b.downloadedAt || 0) - (a.downloadedAt || 0));
  }

  async pinExistingChapter(comicId: string, chapterId: string): Promise<boolean> {
    const db = await this.openDb();
    if (!db) return false;
    const key = this.makeChapterKey(comicId, chapterId);
    const tx = db.transaction(STORE_CHAPTERS, 'readwrite');
    const store = tx.objectStore(STORE_CHAPTERS);
    const rec = (await this.idbReq(store.get(key))) as OfflineChapterRecord | undefined;
    if (!rec) return false;
    rec.isPinned = true;
    rec.downloadedAt = Date.now();
    rec.lastAccessedAt = Date.now();
    store.put(rec);
    await this.txDone(tx);
    await this.refreshIndex();
    return true;
  }

  async downloadChapter(opts: {
    comic: Comic;
    chapters?: Chapter[];
    chapter: Chapter;
    pageUrls: string[];
    isPinned: boolean;
    fetchBlob: (url: string) => Promise<Blob | null>;
    concurrency?: number;
    signal?: AbortSignal;
  }): Promise<boolean> {
    const db = await this.openDb();
    if (!db || !opts.pageUrls || opts.pageUrls.length === 0) return false;

    const key = this.makeChapterKey(opts.comic.id, opts.chapter.id);

    // Instant upgrade if already saved locally!
    const existing = this.savedChaptersMap().get(key);
    if (existing && existing.totalPages === opts.pageUrls.length) {
      if (opts.isPinned && !existing.isPinned) {
        await this.pinExistingChapter(opts.comic.id, opts.chapter.id);
      }
      if (opts.chapters && opts.chapters.length > 0) {
        this.saveComicMetadata(opts.comic, opts.chapters, opts.fetchBlob).catch(() => {});
      }
      return true;
    }

    const inflight = this.inflightDownloads.get(key);
    if (inflight) {
      const ok = await inflight;
      if (ok && opts.isPinned) {
        await this.pinExistingChapter(opts.comic.id, opts.chapter.id);
      }
      return ok;
    }

    const task = (async () => {
      const totalPages = opts.pageUrls.length;
      if (opts.isPinned) {
        this.setDownloadProgress(
          {
            key,
            comicId: opts.comic.id,
            chapterId: opts.chapter.id,
            status: 'DOWNLOADING',
            downloadedPages: 0,
            totalPages,
            isPinned: true
          },
          key
        );
      }

      try {
        const blobs: (Blob | null)[] = new Array(totalPages).fill(null);
        let downloadedPages = 0;
        let nextIdx = 0;
        const workerCount = Math.min(opts.concurrency || (opts.isPinned ? 4 : 2), totalPages);

        const fetchWithRetry = async (url: string): Promise<Blob | null> => {
          for (let attempt = 1; attempt <= 3; attempt++) {
            if (opts.signal?.aborted) return null;
            try {
              const b = await opts.fetchBlob(url);
              if (b && b.size > 0) return b;
            } catch {
              // retry
            }
            if (attempt < 3) {
              await new Promise((r) => setTimeout(r, attempt * 350));
            }
          }
          return null;
        };

        const workers = Array.from({ length: workerCount }, async () => {
          while (nextIdx < totalPages) {
            if (opts.signal?.aborted) return;
            const i = nextIdx++;
            const blob = await fetchWithRetry(opts.pageUrls[i]);
            if (blob) {
              blobs[i] = blob;
              downloadedPages++;
              if (opts.isPinned) {
                this.setDownloadProgress(
                  {
                    key,
                    comicId: opts.comic.id,
                    chapterId: opts.chapter.id,
                    status: 'DOWNLOADING',
                    downloadedPages,
                    totalPages,
                    isPinned: true
                  },
                  key
                );
              }
            }
          }
        });

        await Promise.all(workers);

        if (opts.signal?.aborted) {
          this.setDownloadProgress(null, key);
          return false;
        }

        // Require at least 80% of pages to succeed for saving as valid offline chapter
        const validPages = blobs
          .map((blob, idx) => (blob ? { idx, blob } : null))
          .filter((x): x is { idx: number; blob: Blob } => x !== null);

        if (validPages.length === 0 || (opts.isPinned && validPages.length < Math.ceil(totalPages * 0.8))) {
          if (opts.isPinned) {
            this.setDownloadProgress(
              {
                key,
                comicId: opts.comic.id,
                chapterId: opts.chapter.id,
                status: 'FAILED',
                downloadedPages,
                totalPages,
                isPinned: true,
                error: 'Không tải đủ trang ảnh'
              },
              key
            );
          }
          return false;
        }

        // Save comic metadata + cover in parallel
        await this.saveComicMetadata(opts.comic, opts.chapters, opts.fetchBlob);

        let totalBytes = 0;
        for (const p of validPages) totalBytes += p.blob.size;

        // Write pages + chapter record in one atomic transaction
        const tx = db.transaction([STORE_CHAPTERS, STORE_PAGES], 'readwrite');
        const chStore = tx.objectStore(STORE_CHAPTERS);
        const pgStore = tx.objectStore(STORE_PAGES);

        // Preserve pinned flag if another call pinned it while downloading
        const prev = (await this.idbReq(chStore.get(key))) as OfflineChapterRecord | undefined;
        const finalPinned = Boolean(opts.isPinned || prev?.isPinned);

        for (const p of validPages) {
          const pageRec: OfflinePageRecord = {
            key: `${key}::${p.idx}`,
            chapterKey: key,
            pageIndex: p.idx,
            blob: p.blob,
            originalUrl: opts.pageUrls[p.idx]
          };
          pgStore.put(pageRec);
        }

        const now = Date.now();
        const chapterRec: OfflineChapterRecord = {
          key,
          comicId: opts.comic.id,
          chapterId: opts.chapter.id,
          chapterTitle: opts.chapter.title || opts.chapter.id,
          comicTitle: opts.comic.title || 'Truyện không rõ tên',
          comicCover: opts.comic.coverUrl || '',
          source: opts.comic.source || 'TruyenQQ',
          totalPages: validPages.length,
          byteSize: totalBytes,
          isPinned: finalPinned,
          downloadedAt: now,
          lastAccessedAt: now
        };
        chStore.put(chapterRec);
        await this.txDone(tx);

        if (!finalPinned) {
          await this.pruneAutoCache();
        }
        await this.refreshIndex();

        if (opts.isPinned) {
          this.setDownloadProgress(null, key);
        }
        return true;
      } catch (err: any) {
        if (opts.isPinned) {
          this.setDownloadProgress(
            {
              key,
              comicId: opts.comic.id,
              chapterId: opts.chapter.id,
              status: 'FAILED',
              downloadedPages: 0,
              totalPages,
              isPinned: true,
              error: err?.message || 'Lỗi tải chương'
            },
            key
          );
        }
        return false;
      } finally {
        this.inflightDownloads.delete(key);
      }
    })();

    this.inflightDownloads.set(key, task);
    return task;
  }

  private async pruneAutoCache(): Promise<void> {
    const db = await this.openDb();
    if (!db) return;

    const all = await this.getAllSavedChapters();
    const autoList = all
      .filter((c) => !c.isPinned)
      .sort((a, b) => (b.lastAccessedAt || 0) - (a.lastAccessedAt || 0));

    let runningBytes = 0;
    const toDelete: OfflineChapterRecord[] = [];
    for (let i = 0; i < autoList.length; i++) {
      runningBytes += autoList[i].byteSize || 0;
      if (i >= MAX_AUTO_CACHED_CHAPTERS || runningBytes > MAX_AUTO_CACHE_BYTES) {
        toDelete.push(autoList[i]);
      }
    }

    for (const rec of toDelete) {
      await this.deleteChapterByKey(rec.key, false);
    }
  }

  async deleteChapter(comicId: string, chapterId: string): Promise<void> {
    await this.deleteChapterByKey(this.makeChapterKey(comicId, chapterId), true);
  }

  private async deleteChapterByKey(key: string, refresh = true): Promise<void> {
    const db = await this.openDb();
    if (!db) return;

    const tx = db.transaction([STORE_CHAPTERS, STORE_PAGES], 'readwrite');
    const chStore = tx.objectStore(STORE_CHAPTERS);
    const pgStore = tx.objectStore(STORE_PAGES);
    const idx = pgStore.index('byChapterKey');

    const pageKeys = await this.idbReq(idx.getAllKeys(key));
    for (const pk of pageKeys) {
      pgStore.delete(pk);
    }
    chStore.delete(key);
    await this.txDone(tx);

    this.setDownloadProgress(null, key);
    if (refresh) {
      await this.refreshIndex();
    }
  }

  async deleteComic(comicId: string): Promise<void> {
    const chapters = await this.getChaptersForComic(comicId);
    for (const ch of chapters) {
      await this.deleteChapterByKey(ch.key, false);
    }
    const db = await this.openDb();
    if (db) {
      const tx = db.transaction(STORE_COMICS, 'readwrite');
      tx.objectStore(STORE_COMICS).delete(comicId);
      await this.txDone(tx);
    }
    const oldCover = this.coverObjectUrls.get(comicId);
    if (oldCover) {
      URL.revokeObjectURL(oldCover);
      this.coverObjectUrls.delete(comicId);
    }
    await this.refreshIndex();
  }

  async clearAutoCache(): Promise<number> {
    const all = await this.getAllSavedChapters();
    const autoList = all.filter((c) => !c.isPinned);
    for (const ch of autoList) {
      await this.deleteChapterByKey(ch.key, false);
    }
    await this.refreshIndex();
    return autoList.length;
  }

  formatBytes(bytes: number): string {
    if (!bytes || bytes <= 0) return '0 MB';
    const mb = bytes / (1024 * 1024);
    if (mb < 1) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
    return `${mb.toFixed(1)} MB`;
  }
}
