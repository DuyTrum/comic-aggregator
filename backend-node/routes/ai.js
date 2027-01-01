const express = require('express');
const fs = require('fs');
const os = require('os');
const path = require('path');
const axios = require('axios');
const { GoogleGenAI } = require('@google/genai');
const { getRefererForUrl, isSafeExternalUrl } = require('../utils');

// Current active Gemini models (Free Tier supported, non-deprecated)
const MODELS = ['gemini-helium', 'gemini-3.8-flash', 'gemini-3.5-flash-lite'];

/**
 * Resolve Gemini API key from request header, process.env, or ~/.env without ever logging it.
 */
function resolveGeminiKey(req) {
  const headerKey = (req.headers['x-gemini-key'] || '').toString().trim();
  if (headerKey) return { key: headerKey, source: 'client' };

  const envKey = (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '').trim();
  if (envKey) return { key: envKey, source: 'env' };

  try {
    const homeEnv = path.join(os.homedir(), '.env');
    if (fs.existsSync(homeEnv)) {
      const content = fs.readFileSync(homeEnv, 'utf8');
      const match = content.match(/^(?:GEMINI_API_KEY|GOOGLE_API_KEY)=(.+)$/m);
      if (match && match[1].trim()) {
        return { key: match[1].trim().replace(/^["']|["']$/g, ''), source: 'home_env' };
      }
    }
  } catch {
    // ignore
  }

  return { key: '', source: 'none' };
}

/**
 * Call Gemini Interactions API via official @google/genai SDK (>= 3.8.0) with model fallback.
 */
async function callGemini(apiKey, { systemInstruction, input, jsonMode = false }) {
  const client = new GoogleGenAI({ apiKey });
  let lastError = null;

  for (const model of MODELS) {
    try {
      const params = {
        model,
        input,
        store: false,
      };

      if (systemInstruction) {
        params.system_instruction = systemInstruction;
      }

      if (jsonMode) {
        params.response_format = {
          type: 'text',
          mime_type: 'application/json',
        };
      }

      const interaction = await client.interactions.create(params);
      const text = (interaction.output_text || '').trim();
      if (text) {
        return { text, model };
      }
      lastError = new Error('Model returned empty output');
    } catch (err) {
      lastError = err;
      const msg = String(err?.message || '');
      if (/API_KEY_INVALID|API key not valid/i.test(msg)) {
        break;
      }
    }
  }

  throw lastError || new Error('Không thể kết nối tới Gemini Interactions API.');
}

function safeParseJson(text, fallback) {
  try {
    const cleaned = String(text)
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/```$/i, '')
      .trim();
    return JSON.parse(cleaned);
  } catch {
    return fallback;
  }
}

const router = express.Router();

router.get('/status', (req, res) => {
  const resolved = resolveGeminiKey(req);
  res.json({
    configured: Boolean(resolved.key),
    source: resolved.source,
    defaultModel: MODELS[0],
  });
});

/**
 * 1. Identify comic from image and/or text description
 */
router.post('/identify', async (req, res) => {
  const { key } = resolveGeminiKey(req);
  if (!key) {
    return res.status(400).json({
      error: 'Chưa cấu hình GEMINI_API_KEY. Hãy nhập Gemini API Key miễn phí trong mục Cài đặt AI.',
      code: 'MISSING_API_KEY',
    });
  }

  const { description, imageBase64, mimeType } = req.body || {};
  if (!description && !imageBase64) {
    return res.status(400).json({ error: 'Vui lòng cung cấp ảnh hoặc mô tả truyện cần tìm.' });
  }

  try {
    const systemInstruction = `Bạn là chuyên gia nhận diện truyện tranh (Manga Nhật, Manhwa Hàn, Manhua Trung, Webtoon) hàng đầu tại Việt Nam.
Nhiệm vụ: Dựa trên hình ảnh trang truyện/bìa truyện/nhân vật và/hoặc mô tả cốt truyện của người dùng, xác định chính xác bộ truyện đó.
Hãy đọc kỹ lời thoại trên ảnh (nếu có), tên nhân vật, phong cách nét vẽ, bối cảnh, hệ thống chiêu thức.
Trả về ĐÚNG định dạng JSON sau (không thêm markdown):
{
  "summary": "Nhận xét ngắn gọn bằng tiếng Việt về những gì bạn nhận thấy trong ảnh/mô tả",
  "candidates": [
    {
      "titleVi": "Tên tiếng Việt phổ biến nhất trên các web truyện Việt (TruyenQQ, NetTruyen...)",
      "titleAlt": "Tên gốc / Tiếng Anh / Romaji phổ biến",
      "origin": "Manga | Manhwa | Manhua",
      "confidence": 95,
      "reason": "Giải thích ngắn gọn vì sao khớp (nhân vật, cảnh truyện, cốt truyện...)",
      "genres": ["Action", "Fantasy"],
      "searchQueries": ["Tên tiếng Việt ngắn gọn dễ tìm", "Tên tiếng Anh/Romaji"]
    }
  ]
}
Lưu ý: Đưa ra từ 1 đến 4 ứng viên khả dĩ nhất, sắp xếp theo độ chính xác giảm dần. searchQueries phải ngắn gọn, không chứa ký tự đặc biệt thừa để tìm trên thanh search web truyện Việt và quốc tế đạt tỷ lệ trúng cao nhất.`;

    const inputContent = [];
    if (imageBase64) {
      const cleanB64 = String(imageBase64).replace(/^data:[^;]+;base64,/, '');
      inputContent.push({
        type: 'image',
        mime_type: mimeType || 'image/jpeg',
        data: cleanB64,
      });
    }
    inputContent.push({
      type: 'text',
      text: description
        ? `Mô tả của người dùng: "${description}". Hãy tìm chính xác bộ truyện này.`
        : 'Hãy nhận diện đây là bộ truyện tranh nào từ bức ảnh này.',
    });

    const { text, model } = await callGemini(key, {
      systemInstruction,
      input: inputContent,
      jsonMode: true,
    });

    const parsed = safeParseJson(text, { summary: text, candidates: [] });
    return res.json({ ...parsed, model });
  } catch (err) {
    console.error('[AI/Identify]', err.message);
    return res.status(500).json({ error: 'Lỗi AI nhận diện truyện: ' + err.message });
  }
});

/**
 * 2. Recommend similar comics OR personalized "For You" comics
 */
router.post('/recommend', async (req, res) => {
  const { key } = resolveGeminiKey(req);
  if (!key) {
    return res.status(400).json({
      error: 'Chưa cấu hình GEMINI_API_KEY.',
      code: 'MISSING_API_KEY',
    });
  }

  const { mode, comic, history } = req.body || {};

  try {
    const systemInstruction = `Bạn là chuyên gia gợi ý truyện tranh (Manga, Manhwa, Manhua) tinh tế.
Trả về ĐÚNG JSON theo cấu trúc:
{
  "tasteSummary": "Một câu nhận xét thú vị về gu đọc truyện hoặc điểm đặc sắc của bộ truyện gốc",
  "recommendations": [
    {
      "titleVi": "Tên tiếng Việt phổ biến trên web truyện Việt",
      "titleAlt": "Tên tiếng Anh / Romaji",
      "origin": "Manga | Manhwa | Manhua",
      "matchScore": 94,
      "reason": "Lý do ngắn gọn, hấp dẫn vì sao người đọc sẽ thích bộ này (nêu điểm tương đồng về motif/nhịp truyện)",
      "genres": ["Action", "Fantasy"],
      "searchQueries": ["Tên tiếng Việt", "Tên tiếng Anh"]
    }
  ]
}
Trả về đúng 5 bộ truyện chất lượng cao, không trùng với truyện gốc hay truyện đã có trong lịch sử.`;

    let promptText = '';
    if (mode === 'similar' && comic) {
      promptText = `Hãy gợi ý 5 bộ truyện tương tự nhất với bộ: "${comic.title}" (Nguồn: ${comic.source || ''}, Thể loại: ${(comic.tags || []).join(', ')}, Mô tả: ${(comic.description || '').slice(0, 400)}).`;
    } else {
      const listStr =
        Array.isArray(history) && history.length > 0
          ? history
              .slice(0, 15)
              .map((h) => `- ${h.title} (${h.tags || ''})`)
              .join('\n')
          : 'Người dùng mới bắt đầu đọc truyện hành động, phiêu lưu, giả tưởng, manhwa hệ thống và manga kinh điển.';
      promptText = `Dựa trên danh sách các truyện người dùng đã đọc & yêu thích dưới đây, hãy phân tích gu của họ và gợi ý 5 bộ truyện xuất sắc nhất hợp gu:\n${listStr}`;
    }

    const { text, model } = await callGemini(key, {
      systemInstruction,
      input: promptText,
      jsonMode: true,
    });

    const parsed = safeParseJson(text, { tasteSummary: '', recommendations: [] });
    return res.json({ ...parsed, model });
  } catch (err) {
    console.error('[AI/Recommend]', err.message);
    return res.status(500).json({ error: 'Lỗi AI gợi ý truyện: ' + err.message });
  }
});

/**
 * 3. Multi-turn free chat with AI Comic Assistant (supports image attachment + comic chips extraction)
 */
router.post('/chat', async (req, res) => {
  const { key } = resolveGeminiKey(req);
  if (!key) {
    return res.status(400).json({
      error: 'Chưa cấu hình GEMINI_API_KEY.',
      code: 'MISSING_API_KEY',
    });
  }

  const { messages, context } = req.body || {};
  if (!Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ error: 'Messages are required' });
  }

  try {
    const recentStr =
      context?.recentReads?.length > 0
        ? `Người dùng gần đây đang đọc: ${context.recentReads.join(', ')}.`
        : '';

    const systemInstruction = `Bạn là "ComAggref AI" — trợ lý truyện tranh thông minh, thân thiện, am hiểu sâu sắc Manga, Manhwa, Manhua, Light Novel.
${recentStr}
Quy tắc trả lời:
1. Trả lời bằng tiếng Việt tự nhiên, súc tích, trình bày thoáng đẹp, KHÔNG tiết lộ spoiler nặng trừ khi người dùng yêu cầu rõ.
2. Khi nhắc tới hoặc gợi ý bất kỳ tên bộ truyện cụ thể nào, hãy liệt kê tối đa 5 tên truyện tiêu biểu nhất vào mảng "suggestedComics" để người dùng có thể bấm nút đọc ngay trong ứng dụng.
3. Trả về ĐÚNG định dạng JSON:
{
  "reply": "Nội dung câu trả lời dành cho người dùng (có thể xuống dòng, dùng gạch đầu dòng rõ ràng)",
  "suggestedComics": [
    { "titleVi": "Tên tiếng Việt", "titleAlt": "Tên tiếng Anh/gốc", "query": "Từ khóa ngắn dễ tìm nhất" }
  ]
}`;

    const steps = messages.slice(-12).map((m) => {
      const content = [];
      if (m.imageBase64) {
        const cleanB64 = String(m.imageBase64).replace(/^data:[^;]+;base64,/, '');
        content.push({
          type: 'image',
          mime_type: m.mimeType || 'image/jpeg',
          data: cleanB64,
        });
      }
      content.push({ type: 'text', text: m.text || 'Hãy xem bức ảnh này.' });
      return {
        type: m.role === 'model' ? 'model_output' : 'user_input',
        content,
      };
    });

    const { text, model } = await callGemini(key, {
      systemInstruction,
      input: steps,
      jsonMode: true,
    });

    const parsed = safeParseJson(text, { reply: text, suggestedComics: [] });
    return res.json({ ...parsed, model });
  } catch (err) {
    console.error('[AI/Chat]', err.message);
    return res.status(500).json({ error: 'Lỗi trò chuyện AI: ' + err.message });
  }
});

/**
 * 4. Story Recap without spoilers OR Page Translation in Reader
 */
router.post('/recap', async (req, res) => {
  const { key } = resolveGeminiKey(req);
  if (!key) {
    return res.status(400).json({ error: 'Chưa cấu hình GEMINI_API_KEY.', code: 'MISSING_API_KEY' });
  }

  const { title, description, currentChapter } = req.body || {};
  try {
    const prompt = currentChapter
      ? `Người đọc đang đọc bộ truyện "${title}" tới "${currentChapter}" nhưng tạm nghỉ nên quên mạch truyện trước đó. Dựa trên kiến thức của bạn và mô tả ("${(description || '').slice(0, 400)}"), hãy tóm tắt ngắn gọn bối cảnh, nhân vật chính và diễn biến chính TỚI TRƯỚC "${currentChapter}". TUYỆT ĐỐI KHÔNG SPOIL bất kỳ tình tiết nào sau "${currentChapter}" (nếu không chắc chắn mốc chương, chỉ tóm tắt tiền đề cốt truyện ban đầu an toàn).`
      : `Hãy giới thiệu hấp dẫn, tóm tắt tiền đề cốt truyện và điểm đáng đọc nhất (không spoil kết thúc) của bộ truyện "${title}" (Mô tả: "${(description || '').slice(0, 400)}").`;

    const { text, model } = await callGemini(key, {
      systemInstruction:
        'Bạn là người dẫn chuyện truyện tranh súc tích, tuyệt đối tôn trọng nguyên tắc chống spoiler.',
      input: prompt,
      jsonMode: false,
    });

    return res.json({ recap: text, model });
  } catch (err) {
    return res.status(500).json({ error: 'Lỗi tóm tắt AI: ' + err.message });
  }
});

router.post('/translate-page', async (req, res) => {
  const { key } = resolveGeminiKey(req);
  if (!key) {
    return res.status(400).json({ error: 'Chưa cấu hình GEMINI_API_KEY.', code: 'MISSING_API_KEY' });
  }

  let { imageBase64, mimeType, imageUrl } = req.body || {};

  try {
    if (!imageBase64 && imageUrl) {
      let targetUrl = String(imageUrl);
      if (targetUrl.includes('/api/proxy/image?url=')) {
        const u = new URL(targetUrl, 'http://localhost:8080');
        targetUrl = u.searchParams.get('url') || targetUrl;
      }
      if (!isSafeExternalUrl(targetUrl)) {
        return res.status(400).json({ error: 'URL ảnh không hợp lệ để dịch.' });
      }
      const imgResp = await axios.get(targetUrl, {
        responseType: 'arraybuffer',
        timeout: 15000,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36',
          Referer: getRefererForUrl(targetUrl),
        },
      });
      imageBase64 = Buffer.from(imgResp.data).toString('base64');
      mimeType = (imgResp.headers['content-type'] || 'image/jpeg').split(';')[0].trim();
    }

    if (!imageBase64) {
      return res.status(400).json({ error: 'Không có dữ liệu ảnh trang truyện để dịch.' });
    }

    const cleanB64 = String(imageBase64).replace(/^data:[^;]+;base64,/, '');
    const { text, model } = await callGemini(key, {
      systemInstruction:
        'Bạn là biên dịch viên truyện tranh chuyên nghiệp. Hãy dịch toàn bộ lời thoại, khung dẫn chuyện và âm thanh hiệu ứng quan trọng trong trang truyện này sang tiếng Việt tự nhiên, đúng ngữ cảnh nhân vật, sắp xếp theo thứ tự đọc từ trên xuống dưới.',
      input: [
        { type: 'image', mime_type: mimeType || 'image/jpeg', data: cleanB64 },
        { type: 'text', text: 'Hãy dịch chi tiết các khung thoại trên trang truyện này sang tiếng Việt.' },
      ],
      jsonMode: false,
    });

    return res.json({ translation: text, model });
  } catch (err) {
    console.error('[AI/TranslatePage]', err.message);
    return res.status(500).json({ error: 'Lỗi dịch trang truyện: ' + err.message });
  }
});

module.exports = router;
