const axios = require('axios');
const cheerio = require('cheerio');

// DocTruyen3Q scraper extension v1.0.0
const BASE_URL = 'https://doctruyen3qhub.co';
const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
  'Accept-Language': 'vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7',
  Referer: BASE_URL + '/',
};

function normalizeImg(url) {
  if (!url) return '';
  if (url.startsWith('//')) return 'https:' + url;
  if (url.startsWith('/')) return BASE_URL + url;
  return url;
}

function encodeRelPath(href) {
  if (!href) return '';
  const m = href.match(/\/truyen-tranh\/([^?#]+)/);
  if (!m) return '';
  return m[1].replace(/\/$/, '').replace(/\//g, '__');
}

function parseList($, withRank = false) {
  const comics = [];
  const seen = new Set();

  $('.item-manga').each((_, el) => {
    const $el = $(el);
    const linkEl = $el.find('h3 a, .caption h3 a, .image-item a').first();
    const title = (
      $el.find('h3 a, .caption a').first().text() ||
      linkEl.attr('title') ||
      ''
    ).trim();
    const href = linkEl.attr('href') || '';
    const id = encodeRelPath(href);
    const img = $el.find('.image-item img, img').first();
    const coverUrl = normalizeImg(
      img.attr('data-original') || img.attr('data-src') || img.attr('src') || ''
    );
    const views = $el.find('.info-manga span').first().text().trim();
    const latestChapter = $el.find('.chapter-detail a').first().text().trim();
    const isHot = $el.find('.manga-hot').length > 0;

    if (title && id && !seen.has(id)) {
      seen.add(id);
      comics.push({
        id,
        title,
        source: 'DocTruyen3Q',
        coverUrl,
        description: '',
        author: 'DocTruyen3Q',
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
  name: 'DocTruyen3Q',
  version: '1.2.0',

  async getLatest() {
    const res = await axios.get(`${BASE_URL}/`, { headers: HEADERS, timeout: 15000 });
    return parseList(cheerio.load(res.data), false);
  },

  async getRankings(params = {}) {
    const type = (params.type || 'week').toLowerCase();
    let path = '/tim-truyen?sort=5';
    if (type === 'hot') path = '/hot';
    else if (type === 'views') path = '/tim-truyen?sort=2';
    else if (type === 'month') path = '/tim-truyen?sort=3';
    else if (type === 'week') path = '/tim-truyen?sort=5';
    else if (type === 'day') path = '/tim-truyen?sort=6';
    else if (type === 'favorite') path = '/tim-truyen?sort=9';

    const res = await axios.get(`${BASE_URL}${path}`, { headers: HEADERS, timeout: 15000 });
    const list = parseList(cheerio.load(res.data), true);
    return type === 'hot' ? list.map((c) => ({ ...c, isHot: true })) : list;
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

    const url = `${BASE_URL}/tim-truyen?keyword=${encodeURIComponent(query)}`;
    const res = await axios.get(url, { headers: HEADERS, timeout: 15000 });
    const list = parseList(cheerio.load(res.data), false);
    if (sortBy === 'title_asc') list.sort((a, b) => a.title.localeCompare(b.title));
    if (sortBy === 'title_desc') list.sort((a, b) => b.title.localeCompare(a.title));
    return list;
  },

  async getDetail(params) {
    const comicId = params.comicId;
    if (!comicId) throw new Error('comicId is required');

    const relPath = comicId.replace(/__/g, '/');
    const url = `${BASE_URL}/truyen-tranh/${relPath}`;
    const res = await axios.get(url, { headers: HEADERS, timeout: 15000 });
    const $ = cheerio.load(res.data);

    const title = $('h1.title-manga, h1').first().text().trim() || comicId;
    const img = $('.image-info img, .detail-info img').first();
    const coverUrl = normalizeImg(
      img.attr('data-original') || img.attr('data-src') || img.attr('src') || ''
    );

    let description = ($('.detail-summary, .summary-content p').text() || '')
      .replace(/\s+/g, ' ')
      .trim();
    if (description.length > 500) description = description.slice(0, 500) + '...';

    const author =
      $('.author .col-8, .author p').last().text().replace(/Tác giả/i, '').trim() ||
      'Đang cập nhật';
    const statusRaw = $('.status .col-8, .status p').last().text().trim();
    const status = statusRaw.includes('Hoàn thành') ? 'Đã hoàn thành' : 'Đang cập nhật';

    const tags = [];
    $('.category a, .list-genres a').each((_, el) => {
      const t = $(el).text().trim();
      if (t && !tags.includes(t)) tags.push(t);
    });

    const chapters = [];
    const seenCh = new Set();
    $('.list-chapter .chapters a, .row .chapters a').each((_, el) => {
      const chTitle = $(el).text().replace(/\s+/g, ' ').trim();
      const chHref = $(el).attr('href') || '';
      if (!chHref.includes('doctruyen3qhub.co/truyen-tranh/') && !chHref.startsWith('/truyen-tranh/')) {
        return;
      }
      const chId = encodeRelPath(chHref);
      if (chTitle && chId && !seenCh.has(chId)) {
        seenCh.add(chId);
        chapters.push({
          id: chId,
          title: chTitle,
          comicId,
          source: 'DocTruyen3Q',
        });
      }
    });

    return {
      id: comicId,
      title,
      source: 'DocTruyen3Q',
      coverUrl,
      description,
      author,
      status,
      tags: tags.slice(0, 6),
      chapters,
      originalUrl: url,
    };
  },

  async getPages(params) {
    const chapterId = params.chapterId;
    if (!chapterId) throw new Error('chapterId is required');

    const relPath = chapterId.replace(/__/g, '/');
    const url = `${BASE_URL}/truyen-tranh/${relPath}`;
    const res = await axios.get(url, { headers: HEADERS, timeout: 15000 });
    const $ = cheerio.load(res.data);

    const pages = [];
    $('.page-chapter img').each((_, el) => {
      const raw =
        $(el).attr('data-original') || $(el).attr('data-src') || $(el).attr('src') || '';
      const src = normalizeImg(raw);
      if (
        src &&
        src.startsWith('http') &&
        !src.includes('3qhubco.jpg') &&
        !src.includes('logo') &&
        !pages.includes(src)
      ) {
        pages.push(src);
      }
    });

    return pages;
  },
};
