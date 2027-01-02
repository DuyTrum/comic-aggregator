const axios = require('axios');
const cheerio = require('cheerio');

// FoxTruyen / TruyenGG scraper extension v1.1.0
// Updated to active reader domain truyenggvn.com (official reader room of foxtruyen.co.uk)
const BASE_URL = 'https://truyenggvn.com';

const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
  'Accept-Language': 'vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7',
  Referer: BASE_URL + '/',
};

function extractSlug(href) {
  if (!href) return '';
  const match = href.match(/truyen-tranh\/([^/?#]+)/);
  return match ? match[1].replace(/\.html$/i, '') : '';
}

function formatViewCount(raw) {
  if (!raw) return '';
  const cleaned = String(raw).trim();
  if (/[KMB]$/i.test(cleaned)) return cleaned.toUpperCase();
  const num = parseInt(cleaned.replace(/[^\d]/g, ''), 10);
  if (!num || isNaN(num)) return '';
  if (num >= 1_000_000) return (num / 1_000_000).toFixed(1).replace(/\.0$/, '') + 'M';
  if (num >= 1_000) return (num / 1_000).toFixed(1).replace(/\.0$/, '') + 'K';
  return String(num);
}

function parseFoxList($, selector, withRank = false) {
  const comics = [];
  const seen = new Set();

  $(selector).each((_, el) => {
    const $el = $(el);
    const titleEl = $el.find('.book_name a, a.book_name').first();
    const title = titleEl.text().trim();
    const href = titleEl.attr('href') || $el.find('.book_avatar a').attr('href') || '';
    const slug = extractSlug(href);
    const img = $el.find('.book_avatar img, .image-cover img').first();
    const coverUrl =
      img.attr('src') || img.attr('data-src') || img.attr('data-original') || '';
    const latestChapter = $el.find('.last_chapter a').first().text().trim();
    const isHot = $el.find('.type-label.hot, .hot').length > 0;
    const moreText = $el.find('.more-info').text() || '';
    const vm = moreText.match(/Lượt xem:\s*([\d,.\sKMB]+)/i);
    const views = vm ? formatViewCount(vm[1]) : '';

    if (title && slug && !seen.has(slug)) {
      seen.add(slug);
      comics.push({
        id: slug,
        title,
        source: 'FoxTruyen',
        coverUrl,
        description: '',
        author: 'FoxTruyen',
        status: 'Đang cập nhật',
        tags: [],
        views: views || undefined,
        latestChapter: latestChapter || undefined,
        isHot: isHot || undefined,
        rank: withRank ? comics.length + 1 : undefined,
      });
    }
  });

  return comics;
}

module.exports = {
  name: 'FoxTruyen',
  version: '1.2.0',

  async getLatest() {
    const res = await axios.get(`${BASE_URL}/`, { headers: HEADERS, timeout: 15000 });
    return parseFoxList(cheerio.load(res.data), 'ul.list_grid li, .comic-item', false);
  },

  async getRankings(params = {}) {
    const type = (params.type || 'week').toLowerCase();
    if (type === 'hot') {
      const res = await axios.get(`${BASE_URL}/`, { headers: HEADERS, timeout: 15000 });
      const $ = cheerio.load(res.data);
      let comics = parseFoxList($, '#div_suggest li', true);
      if (comics.length === 0) {
        const fav = await axios.get(`${BASE_URL}/truyen-yeu-thich.html`, { headers: HEADERS, timeout: 15000 });
        comics = parseFoxList(cheerio.load(fav.data), 'ul.list_grid li, .comic-item', true);
      }
      return comics.map((c, idx) => ({ ...c, isHot: true, rank: idx + 1 }));
    }

    let path = '/top-tuan.html';
    if (type === 'day') path = '/top-ngay.html';
    else if (type === 'week') path = '/top-tuan.html';
    else if (type === 'month') path = '/top-thang.html';
    else if (type === 'views' || type === 'favorite') path = '/truyen-yeu-thich.html';

    const res = await axios.get(`${BASE_URL}${path}`, { headers: HEADERS, timeout: 15000 });
    return parseFoxList(cheerio.load(res.data), 'ul.list_grid li, .comic-item', true);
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

    const res = await axios.post(
      `${BASE_URL}/frontend/search/search`,
      'search=' + encodeURIComponent(query),
      {
        headers: { ...HEADERS, 'Content-Type': 'application/x-www-form-urlencoded' },
        timeout: 15000,
      }
    );
    const $ = cheerio.load(res.data);
    const comics = [];
    const seen = new Set();

    $('li').each((_, el) => {
      const $el = $(el);
      const title = $el.find('.search_info p.name, p.name').first().text().trim();
      const href = $el.find('a').first().attr('href') || '';
      const slug = extractSlug(href);
      const img = $el.find('.search_avatar img, img').first();
      const coverUrl = img.attr('src') || img.attr('data-original') || '';

      if (title && slug && !seen.has(slug)) {
        seen.add(slug);
        comics.push({
          id: slug,
          title,
          source: 'FoxTruyen',
          coverUrl,
          description: '',
          author: 'FoxTruyen',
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

    const cleanId = comicId.replace(/\.html$/i, '');
    const url = `${BASE_URL}/truyen-tranh/${cleanId}.html`;
    const res = await axios.get(url, { headers: HEADERS, timeout: 15000 });
    const $ = cheerio.load(res.data);

    const title = $('h1').first().text().trim() || cleanId;
    const img = $('.book_avatar img, .fx-cover img').first();
    const coverUrl = img.attr('src') || img.attr('data-original') || img.attr('data-src') || '';

    let description = (
      $('.story-detail-info').text() ||
      $('.detail-content').text() ||
      $('meta[name="description"]').attr('content') ||
      ''
    )
      .replace(/\s+/g, ' ')
      .trim();
    if (description.length > 500) description = description.slice(0, 500) + '...';

    let author = 'Đang cập nhật';
    let status = 'Đang cập nhật';
    $('.list01 li, .list-info li').each((_, el) => {
      const txt = $(el).text().replace(/\s+/g, ' ').trim();
      if (txt.includes('Tác giả')) {
        const val = $(el).find('p.col-xs-9, a.org, span').last().text().trim();
        if (val && !val.includes('Tác giả')) author = val;
      }
      if (txt.includes('Tình trạng')) {
        status = txt.includes('Hoàn thành') ? 'Đã hoàn thành' : 'Đang cập nhật';
      }
    });

    const tags = [];
    $('.list01 a[href*="the-loai"], a[href*="the-loai"]').each((_, el) => {
      const t = $(el).text().trim();
      if (t && !tags.includes(t) && tags.length < 6) tags.push(t);
    });

    const chapters = [];
    const seenCh = new Set();
    $('.works-chapter-item a, .name-chap a').each((_, el) => {
      const chTitle = $(el).text().replace(/\s+/g, ' ').trim();
      const chHref = $(el).attr('href') || '';
      const chSlug = extractSlug(chHref);
      if (chTitle && chSlug && !/^Đọc\s/i.test(chTitle) && !seenCh.has(chSlug)) {
        seenCh.add(chSlug);
        chapters.push({
          id: chSlug,
          title: chTitle,
          comicId: cleanId,
          source: 'FoxTruyen',
        });
      }
    });

    return {
      id: cleanId,
      title,
      source: 'FoxTruyen',
      coverUrl,
      description,
      author,
      status,
      tags,
      chapters,
      originalUrl: url,
    };
  },

  async getPages(params) {
    const chapterId = params.chapterId;
    if (!chapterId) throw new Error('chapterId is required');

    const cleanSlug = chapterId.replace(/\.html$/i, '');
    const url = `${BASE_URL}/truyen-tranh/${cleanSlug}.html`;
    const res = await axios.get(url, { headers: HEADERS, timeout: 15000 });
    const $ = cheerio.load(res.data);

      const pages = [];
      $('.page-chapter img, .chapter_content img, .content_detail img').each((_, el) => {
        const src = (
          $(el).attr('data-original') || $(el).attr('data-src') || $(el).attr('src') || ''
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
  },
};
