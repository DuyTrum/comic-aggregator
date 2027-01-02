const axios = require('axios');
const cheerio = require('cheerio');

// TruyenQQ scraper extension v1.0.0
// Scrapes Vietnamese manga from truyenqqko.com
const BASE_URL = 'https://truyenqqko.com';

const HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
    'Accept-Language': 'vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7',
    'Referer': BASE_URL + '/'
};

function extractComicSlug(href) {
    // Extract slug from URL like /truyen-tranh/one-piece-1-128 or full URL
    if (!href) return '';
    const match = href.match(/truyen-tranh\/([^\/\?#]+)/);
    return match ? match[1] : '';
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

function parseGridItems($, selector, withRank = false) {
    const comics = [];
    const seen = new Set();

    $(selector).each((i, el) => {
        const $el = $(el);
        const titleEl = $el.find('.book_name a').first();
        const title = titleEl.text().trim();
        const href = titleEl.attr('href') || $el.find('.book_avatar a').attr('href') || '';
        const slug = extractComicSlug(href);
        const coverImg = $el.find('.book_avatar img').first();
        const coverUrl = coverImg.attr('src') || coverImg.attr('data-original') || coverImg.attr('data-src') || '';
        const latestChapter = $el.find('.last_chapter a').first().text().trim();
        const isHot = $el.find('.type-label.hot, .hot').length > 0;

        const moreText = $el.find('.more-info').text() || '';
        const viewsMatch = moreText.match(/Lượt xem:\s*([\d,.\sKMB]+)/i);
        const views = viewsMatch ? formatViewCount(viewsMatch[1]) : '';
        const statusMatch = moreText.match(/Tình trạng:\s*([^\n]+)/i);
        const statusRaw = statusMatch ? statusMatch[1].trim() : '';
        const status = statusRaw.includes('Hoàn Thành') || statusRaw.includes('Hoàn thành')
            ? 'Đã hoàn thành'
            : 'Đang cập nhật';

        if (title && slug && !seen.has(slug)) {
            seen.add(slug);
            comics.push({
                id: slug,
                title: title,
                source: "TruyenQQ",
                coverUrl: coverUrl,
                description: '',
                author: 'TruyenQQ',
                status: status,
                tags: [],
                views: views || undefined,
                latestChapter: latestChapter || undefined,
                isHot: isHot || undefined,
                rank: withRank ? comics.length + 1 : undefined
            });
        }
    });

    return comics;
}

module.exports = {
    name: "TruyenQQ",
    version: "1.2.0",

    async getLatest() {
        try {
            const url = BASE_URL + '/truyen-moi-cap-nhat/trang-1.html';
            const response = await axios.get(url, { headers: HEADERS, timeout: 15000 });
            const $ = cheerio.load(response.data);
            return parseGridItems($, 'ul.list_grid li', false);
        } catch (error) {
            throw new Error("Failed to fetch latest from TruyenQQ: " + error.message);
        }
    },

    async getRankings(params = {}) {
        const type = (params.type || 'week').toLowerCase();
        try {
            if (type === 'hot') {
                // Fetch homepage featured/recommended ("Truyện hay được đọc nhiều") + fallback to /truyen-yeu-thich.html
                const response = await axios.get(BASE_URL + '/', { headers: HEADERS, timeout: 15000 });
                const $ = cheerio.load(response.data);
                let comics = parseGridItems($, '#div_suggest li', true);
                if (comics.length === 0) {
                    const favRes = await axios.get(BASE_URL + '/truyen-yeu-thich.html', { headers: HEADERS, timeout: 15000 });
                    comics = parseGridItems(cheerio.load(favRes.data), 'ul.list_grid li', true);
                }
                return comics.map((c, idx) => ({ ...c, isHot: true, rank: idx + 1 }));
            }

            let path = '/top-tuan.html';
            if (type === 'day') path = '/top-ngay.html';
            else if (type === 'week') path = '/top-tuan.html';
            else if (type === 'month') path = '/top-thang.html';
            else if (type === 'views') path = '/tim-kiem-nang-cao.html?sort=4';
            else if (type === 'favorite') path = '/truyen-yeu-thich.html';

            const response = await axios.get(BASE_URL + path, { headers: HEADERS, timeout: 15000 });
            const $ = cheerio.load(response.data);
            return parseGridItems($, 'ul.list_grid li', true);
        } catch (error) {
            throw new Error("Failed to fetch rankings (" + type + ") from TruyenQQ: " + error.message);
        }
    },

    async search(params) {
        const query = (params.query || '').trim();
        const sortBy = (params.sortBy || '').toLowerCase();
        if (!query) {
            if (sortBy === 'hot' || sortBy === 'views' || sortBy === 'week' || sortBy === 'month' || sortBy === 'day') {
                return this.getRankings({ type: sortBy });
            }
            const list = await this.getLatest();
            if (sortBy === 'title_asc') return list.sort((a, b) => a.title.localeCompare(b.title));
            if (sortBy === 'title_desc') return list.sort((a, b) => b.title.localeCompare(a.title));
            return list;
        }

        try {
            const url = BASE_URL + '/frontend/search/search';
            const payload = 'search=' + encodeURIComponent(query);
            
            const response = await axios.post(url, payload, { 
                headers: { 
                    ...HEADERS, 
                    'Content-Type': 'application/x-www-form-urlencoded' 
                }, 
                timeout: 15000 
            });
            
            const $ = cheerio.load(response.data);
            const comics = [];

            $('li').each((i, el) => {
                const $el = $(el);
                const titleEl = $el.find('.search_info p.name').first();
                const title = titleEl.text().trim();
                const hrefEl = $el.find('a').first();
                const href = hrefEl.attr('href') || '';
                const slug = extractComicSlug(href);
                const coverImg = $el.find('.search_avatar img').first();
                const coverUrl = coverImg.attr('src') || coverImg.attr('data-original') || '';

                if (title && slug) {
                    comics.push({
                        id: slug,
                        title: title,
                        source: "TruyenQQ",
                        coverUrl: coverUrl,
                        description: '',
                        author: 'TruyenQQ',
                        status: 'Đang cập nhật',
                        tags: []
                    });
                }
            });

            if (sortBy === 'title_asc') comics.sort((a, b) => a.title.localeCompare(b.title));
            if (sortBy === 'title_desc') comics.sort((a, b) => b.title.localeCompare(a.title));
            return comics;
        } catch (error) {
            throw new Error("Failed to search TruyenQQ: " + error.message);
        }
    },

    async getDetail(params) {
        const comicId = params.comicId;
        if (!comicId) {
            throw new Error("comicId is required");
        }

        try {
            const url = BASE_URL + '/truyen-tranh/' + comicId;
            const response = await axios.get(url, { headers: HEADERS, timeout: 15000 });
            const $ = cheerio.load(response.data);

            // Title
            const title = $('h1').first().text().trim() || comicId;

            // Cover image
            const coverImg = $('.book_avatar img').first();
            const coverUrl = coverImg.attr('src') || coverImg.attr('data-original') || '';

            // Description from .story-detail-info
            let description = '';
            const storyDetail = $('.story-detail-info');
            if (storyDetail.length > 0) {
                description = storyDetail.find('p').first().text().trim();
                if (!description) {
                    description = storyDetail.text().trim();
                }
            }
            if (!description) {
                const detailContent = $('.detail-content');
                if (detailContent.length > 0) {
                    description = detailContent.find('p').first().text().trim();
                }
            }
            if (description.length > 500) {
                description = description.substring(0, 500) + '...';
            }

            // Author from .list01 li (li[1] contains author info)
            let author = 'Đang cập nhật';
            $('.list01 li').each((i, el) => {
                const label = $(el).find('p.name').text().trim();
                if (label.includes('Tác giả')) {
                    const authorText = $(el).find('p.col-xs-9, a.org').text().trim();
                    if (authorText) author = authorText;
                }
            });

            // Status from .list01 li (li with 'Tình trạng' label)
            let status = 'Đang cập nhật';
            $('.list01 li').each((i, el) => {
                const label = $(el).find('p.name').text().trim();
                if (label.includes('Tình trạng')) {
                    const statusText = $(el).find('p.col-xs-9').text().trim();
                    if (statusText) {
                        status = statusText.includes('Hoàn thành') ? 'Đã hoàn thành' : 'Đang cập nhật';
                    }
                }
            });

            // Tags from .list01 links with /the-loai/ in href
            const tags = [];
            const seenTags = new Set();
            $('.list01 a').each((i, el) => {
                const href = $(el).attr('href') || '';
                const tagText = $(el).text().trim();
                if (href.includes('the-loai') && tagText && !seenTags.has(tagText)) {
                    seenTags.add(tagText);
                    tags.push(tagText);
                }
            });

            // Chapters from .works-chapter-item
            const chapters = [];
            $('.works-chapter-item').each((i, el) => {
                const chapterLink = $(el).find('.name-chap a').first();
                const chapterTitle = chapterLink.text().trim();
                const chapterHref = chapterLink.attr('href') || '';
                const chapterSlug = extractComicSlug(chapterHref);

                if (chapterTitle && chapterHref) {
                    // Use the full chapter path as the chapterId
                    // e.g. "cau-be-cua-than-chet-9441-chap-330"
                    chapters.push({
                        id: chapterSlug || chapterHref,
                        title: chapterTitle,
                        comicId: comicId,
                        source: "TruyenQQ"
                    });
                }
            });

            return {
                id: comicId,
                title: title,
                source: "TruyenQQ",
                coverUrl: coverUrl,
                description: description,
                author: author,
                status: status,
                tags: tags.slice(0, 6),
                chapters: chapters,
                originalUrl: url
            };
        } catch (error) {
            throw new Error("Failed to load TruyenQQ details for: " + comicId + ". Error: " + error.message);
        }
    },

    async getPages(params) {
        const chapterId = params.chapterId;
        if (!chapterId) {
            throw new Error("chapterId is required");
        }

        try {
            // chapterId is the slug like "cau-be-cua-than-chet-9441-chap-1"
            const url = BASE_URL + '/truyen-tranh/' + chapterId;
            const response = await axios.get(url, { headers: HEADERS, timeout: 15000 });
            const $ = cheerio.load(response.data);

            const pages = [];
            $('.page-chapter img, .chapter_content img').each((i, el) => {
                const src = ($(el).attr('data-original') || $(el).attr('data-src') || $(el).attr('src') || '').trim();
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
        } catch (error) {
            throw new Error("Failed to fetch pages for chapter: " + chapterId + ". Error: " + error.message);
        }
    }
};
