const axios = require('axios');
const cheerio = require('cheerio');

// NetTruyen scraper extension v1.0.0
// Auto-discovers active domain via gonettruyen.com redirect, fallback to hinettruyen.com
const FALLBACK_BASE_URL = 'https://hinettruyen.com';
const PORTAL_URL = 'https://gonettruyen.com/';
let cachedBaseUrl = null;
let cachedAt = 0;

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

async function getBaseUrl() {
  if (cachedBaseUrl && Date.now() - cachedAt < 30 * 60 * 1000) {
    return cachedBaseUrl;
  }
  try {
    const r = await axios.get(PORTAL_URL, {
      headers: { 'User-Agent': UA },
      timeout: 6000,
      maxRedirects: 5,
    });
    const finalUrl = (r.request && r.request.res && r.request.res.responseUrl) || FALLBACK_BASE_URL;
    const origin = new URL(finalUrl).origin;
    if (origin && origin.startsWith('http')) {
      cachedBaseUrl = origin;
      cachedAt = Date.now();
      return cachedBaseUrl;
    }
  } catch {
    // Use fallback domain
  }
  cachedBaseUrl = FALLBACK_BASE_URL;
  cachedAt = Date.now();
  return cachedBaseUrl;
}

function normalizeImg(url, baseUrl) {
  if (!url) return '';
  if (url.startsWith('//')) return 'https:' + url;
  if (url.startsWith('/')) return baseUrl + url;
  return url;
}

function extractComicId(href) {
  if (!href) return '';
  const m = href.match(/\/truyen-tranh\/([^/?#]+)/);
  return m ? m[1] : '';
}

function extractChapterId(href) {
  if (!href) return '';
  const m = href.match(/\/truyen-tranh\/([^?#]+)/);
  if (!m) return '';
  return m[1].replace(/\/$/, '').replace(/\//g, '__');
}

function buildHeaders(baseUrl) {
  return {
    'User-Agent': UA,
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
    'Accept-Language': 'vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7',
    Referer: `${baseUrl}/`,
  };
}

function parseList($, baseUrl, withRank = false) {
  const comics = [];
  const seen = new Set();

  $('.items .item').each((_, el) => {
    const $el = $(el);
    const titleLink = $el.find('figcaption h3 a, .image a').first();
    const title = ($el.find('figcaption h3 a').text() || titleLink.attr('title') || '')
      .replace(/^Truyện tranh\s+/i, '')
      .trim();
    const href = titleLink.attr('href') || '';
    const id = extractComicId(href);
    const img = $el.find('.image img').first();
    const rawCover =
      img.attr('data-original') ||
      img.attr('data-src') ||
      img.attr('data-retries') ||
      img.attr('src') ||
      '';
    const coverUrl = normalizeImg(rawCover, baseUrl);
    const viewRaw = ($el.find('.pull-left').first().text() || '').trim().split(/\s+/)[0] || '';
    const latestChapter = $el.find('.chapter a').first().text().trim();
    const isHot = $el.find('.icon-hot, .hot').length > 0;

    if (title && id && !seen.has(id)) {
      seen.add(id);
      comics.push({
        id,
        title,
        source: 'NetTruyen',
        coverUrl,
        description: ($el.find('.box_text').text() || '').trim(),
        author: 'NetTruyen',
        status: 'Đang cập nhật',
        tags: [],
        views: viewRaw || undefined,
        latestChapter: latestChapter || undefined,
        isHot: isHot || undefined,
        rank: withRank ? comics.length + 1 : undefined,
      });
    }
  });

  return comics;
}

module.exports = {
  name: 'NetTruyen',
  version: '1.2.0',

  async getLatest() {
    const baseUrl = await getBaseUrl();
    const res = await axios.get(`${baseUrl}/tim-truyen`, {
      headers: buildHeaders(baseUrl),
      timeout: 15000,
    });
    return parseList(cheerio.load(res.data), baseUrl, false);
  },

  async getRankings(params = {}) {
    const baseUrl = await getBaseUrl();
    const type = (params.type || 'week').toLowerCase();
    let path = '/tim-truyen?sort=12';
    if (type === 'hot') path = '/truyen-tranh-hot';
    else if (type === 'views') path = '/tim-truyen?sort=10';
    else if (type === 'month') path = '/tim-truyen?sort=11';
    else if (type === 'week') path = '/tim-truyen?sort=12';
    else if (type === 'day') path = '/tim-truyen?sort=13';
    else if (type === 'favorite') path = '/tim-truyen?sort=20';

    const res = await axios.get(`${baseUrl}${path}`, {
      headers: buildHeaders(baseUrl),
      timeout: 15000,
    });
    const list = parseList(cheerio.load(res.data), baseUrl, true);
    return type === 'hot' ? list.map((c) => ({ ...c, isHot: true })) : list;
  },

  async search(params) {
    const baseUrl = await getBaseUrl();
    const query = (params.query || '').trim();
    const status = params.status || '';
    const sortBy = (params.sortBy || '').toLowerCase();

    if (!query && !status && ['hot', 'views', 'day', 'week', 'month'].includes(sortBy)) {
      return this.getRankings({ type: sortBy });
    }

    let url = `${baseUrl}/tim-truyen?`;
    const qs = [];
    if (query) qs.push(`keyword=${encodeURIComponent(query)}`);
    if (status === 'completed' || status === 'Đã hoàn thành') qs.push('status=2');
    else if (status === 'ongoing') qs.push('status=1');
    if (sortBy === 'title_asc') qs.push('sort=5');
    else if (sortBy === 'views' || sortBy === 'hot') qs.push('sort=10');

    url += qs.join('&');
    const res = await axios.get(url, {
      headers: buildHeaders(baseUrl),
      timeout: 15000,
    });
    const list = parseList(cheerio.load(res.data), baseUrl, false);
    if (sortBy === 'title_desc') list.sort((a, b) => b.title.localeCompare(a.title));
    return list;
  },

  async getDetail(params) {
    const comicId = params.comicId;
    if (!comicId) throw new Error('comicId is required');
    const baseUrl = await getBaseUrl();
    const url = `${baseUrl}/truyen-tranh/${comicId}`;

    const res = await axios.get(url, {
      headers: { 'User-Agent': UA, Referer: `${baseUrl}/` },
      timeout: 15000,
    });
    const $ = cheerio.load(res.data);

    const title = $('h1.title-detail, h1').first().text().trim() || comicId;
    const img = $('.col-image img, .detail-info img').first();
    const coverUrl = normalizeImg(
      img.attr('data-original') || img.attr('data-src') || img.attr('src') || '',
      baseUrl
    );

    let description = ($('.detail-content p').text() || $('.detail-content').text() || '')
      .replace(/\s+/g, ' ')
      .trim();
    if (description.length > 500) description = description.slice(0, 500) + '...';

    const author =
      $('li.author p.col-xs-8, .author p').last().text().replace(/Tác giả/i, '').trim() ||
      'Đang cập nhật';
    const statusRaw = $('li.status p.col-xs-8, .status p').last().text().trim();
    const status = statusRaw.includes('Hoàn thành') ? 'Đã hoàn thành' : 'Đang cập nhật';

    const tags = [];
    $('li.kind a, .kind a').each((_, el) => {
      const t = $(el).text().trim();
      if (t && !tags.includes(t)) tags.push(t);
    });

    const chapters = [];
    const seenCh = new Set();
    $('#nt_listchapter .chapter a, .list-chapter a').each((_, el) => {
      const chTitle = $(el).text().replace(/\s+/g, ' ').trim();
      const chHref = $(el).attr('href') || '';
      const chId = extractChapterId(chHref);
      if (chTitle && chId && !/^Đọc\s/i.test(chTitle) && !seenCh.has(chId)) {
        seenCh.add(chId);
        chapters.push({
          id: chId,
          title: chTitle,
          comicId,
          source: 'NetTruyen',
        });
      }
    });

    return {
      id: comicId,
      title,
      source: 'NetTruyen',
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
    const baseUrl = await getBaseUrl();
    const relPath = chapterId.replace(/__/g, '/');
    const url = `${baseUrl}/truyen-tranh/${relPath}`;

    const res = await axios.get(url, {
      headers: { 'User-Agent': UA, Referer: `${baseUrl}/` },
      timeout: 15000,
    });
    const $ = cheerio.load(res.data);

    const pages = [];
    $('.page-chapter img, .reading-detail img').each((_, el) => {
      const raw =
        $(el).attr('data-original') || $(el).attr('data-src') || $(el).attr('src') || '';
      const src = normalizeImg(raw, baseUrl);
      if (src && src.startsWith('http') && !src.includes('logo') && !pages.includes(src)) {
        pages.push(src);
      }
    });

    return pages;
  },
};
