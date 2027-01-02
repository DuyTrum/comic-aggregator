const axios = require('axios');
const cheerio = require('cheerio');

// MangaPill scraper extension v1.0.0 (English full-chapter backup for licensed series)
const BASE_URL = 'https://mangapill.com';
const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
  Referer: BASE_URL + '/',
};

function encodeMangaId(href) {
  if (!href) return '';
  const m = href.match(/^\/manga\/([^?#]+)/);
  return m ? m[1].replace(/\/$/, '').replace(/\//g, '__') : '';
}

function encodeChapterId(href) {
  if (!href) return '';
  const m = href.match(/^\/chapters\/([^?#]+)/);
  return m ? m[1].replace(/\/$/, '').replace(/\//g, '__') : '';
}

module.exports = {
  name: 'MangaPill',
  version: '1.2.0',

  async getLatest() {
    const res = await axios.get(`${BASE_URL}/`, { headers: HEADERS, timeout: 15000 });
    const $ = cheerio.load(res.data);
    const comics = [];
    const seen = new Set();

    $('a[href^="/manga/"]').each((_, el) => {
      const href = $(el).attr('href') || '';
      const id = encodeMangaId(href);
      if (!id || seen.has(id)) return;

      const card = $(el).parent().parent();
      const title =
        $(el).find('.font-black, .leading-tight').text().trim() ||
        $(el).text().replace(/\s+/g, ' ').trim();
      const img = $(el).find('img').first().length
        ? $(el).find('img').first()
        : card.find('img').first();
      const coverUrl = img.attr('data-src') || img.attr('src') || '';

      if (title && coverUrl) {
        seen.add(id);
        comics.push({
          id,
          title,
          source: 'MangaPill',
          coverUrl,
          description: '',
          author: 'MangaPill',
          status: 'Đang cập nhật',
          tags: [],
        });
      }
    });

    return comics;
  },

  async getRankings(params = {}) {
    const type = (params.type || 'hot').toLowerCase();
    // MangaPill features Trending / Popular titles at the top of the homepage
    const list = await this.getLatest();
    return list.map((c, idx) => ({
      ...c,
      isHot: type === 'hot' || idx < 10 ? true : undefined,
      rank: idx + 1,
    }));
  },

  async search(params) {
    const query = (params.query || '').trim();
    const sortBy = (params.sortBy || '').toLowerCase();
    if (!query) {
      if (['hot', 'views', 'day', 'week', 'month'].includes(sortBy)) {
        return this.getRankings({ type: sortBy });
      }
      const list = await this.getLatest();
      if (sortBy === 'title_asc') return list.sort((a, b) => a.title.localeCompare(b.title));
      if (sortBy === 'title_desc') return list.sort((a, b) => b.title.localeCompare(a.title));
      return list;
    }

    const url = `${BASE_URL}/search?q=${encodeURIComponent(query)}`;
    const res = await axios.get(url, { headers: HEADERS, timeout: 15000 });
    const $ = cheerio.load(res.data);
    const comics = [];
    const seen = new Set();

    $('div > a[href^="/manga/"]').each((_, el) => {
      const href = $(el).attr('href') || '';
      const id = encodeMangaId(href);
      if (!id || seen.has(id)) return;

      const card = $(el).parent();
      const img = card.find('img').first();
      const coverUrl = img.attr('data-src') || img.attr('src') || '';
      const titleEl = card.find('div.mt-3 a div, a .font-black').first();
      const title =
        titleEl.text().trim() ||
        card.find('a[href^="/manga/"]').last().text().replace(/\s+/g, ' ').trim();

      if (title && coverUrl) {
        seen.add(id);
        comics.push({
          id,
          title,
          source: 'MangaPill',
          coverUrl,
          description: '',
          author: 'MangaPill',
          status: 'Đang cập nhật',
          tags: [],
        });
      }
    });

    return comics;
  },

  async getDetail(params) {
    const comicId = params.comicId;
    if (!comicId) throw new Error('comicId is required');

    const relPath = comicId.replace(/__/g, '/');
    const url = `${BASE_URL}/manga/${relPath}`;
    const res = await axios.get(url, { headers: HEADERS, timeout: 15000 });
    const $ = cheerio.load(res.data);

    const title = $('h1').first().text().trim() || comicId;
    const coverUrl = $('img[data-src]').first().attr('data-src') || '';
    let description = ($('p.text-sm').first().text() || '').replace(/\s+/g, ' ').trim();
    if (description.length > 500) description = description.slice(0, 500) + '...';

    const tags = [];
    $('a[href^="/search?genre="]').each((_, el) => {
      const t = $(el).text().trim();
      if (t && !tags.includes(t)) tags.push(t);
    });

    const chapters = [];
    const seenCh = new Set();
    $('a[href^="/chapters/"]').each((_, el) => {
      const chTitle = $(el).text().replace(/\s+/g, ' ').trim();
      const chHref = $(el).attr('href') || '';
      const chId = encodeChapterId(chHref);
      if (chTitle && chId && !seenCh.has(chId)) {
        seenCh.add(chId);
        chapters.push({
          id: chId,
          title: chTitle,
          comicId,
          source: 'MangaPill',
        });
      }
    });

    return {
      id: comicId,
      title,
      source: 'MangaPill',
      coverUrl,
      description,
      author: 'MangaPill',
      status: 'Đang cập nhật',
      tags: tags.slice(0, 6),
      chapters,
      originalUrl: url,
    };
  },

  async getPages(params) {
    const chapterId = params.chapterId;
    if (!chapterId) throw new Error('chapterId is required');

    const relPath = chapterId.replace(/__/g, '/');
    const url = `${BASE_URL}/chapters/${relPath}`;
    const res = await axios.get(url, { headers: HEADERS, timeout: 15000 });
    const $ = cheerio.load(res.data);

    const pages = [];
    $('chapter-page img, img.js-page').each((_, el) => {
      const src = $(el).attr('data-src') || $(el).attr('src') || '';
      if (src && src.startsWith('http') && !pages.includes(src)) {
        pages.push(src);
      }
    });

    return pages;
  },
};
