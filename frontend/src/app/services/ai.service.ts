import { Injectable, signal } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { CapacitorHttp } from '@capacitor/core';
import { firstValueFrom } from 'rxjs';
import { getApiBaseUrl, isNativeMobile } from '../config';
import { NativeScraperService } from './native-scraper.service';
import type { Comic } from './comic.service';

export interface AiComicCandidate {
  titleVi: string;
  titleAlt: string;
  origin?: string;
  confidence?: number;
  matchScore?: number;
  reason: string;
  genres: string[];
  searchQueries: string[];
  matchedComics?: Comic[];
  isSearchingMatches?: boolean;
}

export interface AiChatMessage {
  role: 'user' | 'model';
  text: string;
  imagePreview?: string;
  imageBase64?: string;
  mimeType?: string;
  suggestedComics?: { titleVi: string; titleAlt?: string; query: string }[];
  timestamp: Date;
}

const GEMINI_KEY_STORAGE = 'comaggref_gemini_key';
const MODELS = ['gemini-helium', 'gemini-3.8-flash', 'gemini-3.5-flash-lite'];

@Injectable({
  providedIn: 'root'
})
export class AiService {
  localApiKey = signal<string>(this.readStoredKey());
  serverHasKey = signal<boolean>(false);
  keySource = signal<string>('none');

  constructor(
    private http: HttpClient,
    private nativeScraper: NativeScraperService
  ) {
    this.refreshStatus();
  }

  private get apiUrl(): string {
    return `${getApiBaseUrl()}/api/ai`;
  }

  private readStoredKey(): string {
    if (typeof localStorage === 'undefined') return '';
    return (localStorage.getItem(GEMINI_KEY_STORAGE) || '').trim();
  }

  saveApiKey(key: string): void {
    const clean = (key || '').trim();
    if (typeof localStorage !== 'undefined') {
      if (clean) localStorage.setItem(GEMINI_KEY_STORAGE, clean);
      else localStorage.removeItem(GEMINI_KEY_STORAGE);
    }
    this.localApiKey.set(clean);
    this.refreshStatus();
  }

  isConfigured(): boolean {
    return Boolean(this.localApiKey() || this.serverHasKey());
  }

  private getHeaders(): HttpHeaders {
    let headers = new HttpHeaders();
    const k = this.localApiKey();
    if (k) headers = headers.set('x-gemini-key', k);
    return headers;
  }

  refreshStatus(): void {
    if (isNativeMobile()) {
      this.keySource.set(this.localApiKey() ? 'client' : 'none');
      return;
    }
    this.http.get<any>(`${this.apiUrl}/status`, { headers: this.getHeaders() }).subscribe({
      next: (res) => {
        this.serverHasKey.set(Boolean(res?.configured));
        this.keySource.set(res?.source || (this.localApiKey() ? 'client' : 'none'));
      },
      error: () => {
        this.serverHasKey.set(false);
        this.keySource.set(this.localApiKey() ? 'client' : 'none');
      }
    });
  }

  /**
   * Compress & resize uploaded/pasted image to max 1024px JPEG (~120KB) to save RAM and speed up Vision API.
   */
  async compressImageFile(file: File): Promise<{ base64: string; mimeType: string; dataUrl: string }> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Không thể đọc tệp hình ảnh.'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('Định dạng ảnh không hợp lệ.'));
        img.onload = () => {
          const maxDim = 1024;
          let { width, height } = img;
          if (width > maxDim || height > maxDim) {
            if (width >= height) {
              height = Math.round((height * maxDim) / width);
              width = maxDim;
            } else {
              width = Math.round((width * maxDim) / height);
              height = maxDim;
            }
          }
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            const raw = String(reader.result);
            resolve({
              base64: raw.replace(/^data:[^;]+;base64,/, ''),
              mimeType: file.type || 'image/jpeg',
              dataUrl: raw
            });
            return;
          }
          ctx.drawImage(img, 0, 0, width, height);
          const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
          resolve({
            base64: dataUrl.replace(/^data:[^;]+;base64,/, ''),
            mimeType: 'image/jpeg',
            dataUrl
          });
        };
        img.src = String(reader.result);
      };
      reader.readAsDataURL(file);
    });
  }

  /**
   * Direct client-side Gemini Interactions API v1 call (used on Android APK or when backend server is offline).
   */
  private async callGeminiDirect(options: {
    systemInstruction?: string;
    input: any;
    jsonMode?: boolean;
  }): Promise<string> {
    const key = this.localApiKey();
    if (!key) {
      throw new Error('Vui lòng nhập Gemini API Key miễn phí trong mục Cài đặt AI.');
    }

    let lastErr: any = null;
    for (const model of MODELS) {
      try {
        const url = `https://generativelanguage.googleapis.com/v1/interactions?key=${encodeURIComponent(key)}`;
        const body: any = {
          model,
          input: options.input,
          store: false
        };
        if (options.systemInstruction) {
          body.system_instruction = options.systemInstruction;
        }
        if (options.jsonMode) {
          body.response_format = { type: 'text', mime_type: 'application/json' };
        }

        const resp = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Api-Revision': '2026-05-20'
          },
          body: JSON.stringify(body)
        });
        const data = await resp.json();
        if (resp.ok && Array.isArray(data?.steps)) {
          // Extract text from trailing model_output step(s)
          for (let i = data.steps.length - 1; i >= 0; i--) {
            const step = data.steps[i];
            if (step?.type === 'model_output' && Array.isArray(step.content)) {
              const txt = step.content
                .filter((c: any) => c.type === 'text' && c.text)
                .map((c: any) => c.text)
                .join('')
                .trim();
              if (txt) return txt;
            }
          }
        }
        lastErr = new Error(data?.error?.message || `HTTP ${resp.status}`);
        if (resp.status === 400 && /API_KEY_INVALID|API key not valid/i.test(lastErr.message)) {
          throw lastErr;
        }
      } catch (e: any) {
        lastErr = e;
        if (/API_KEY_INVALID|API key not valid/i.test(e?.message || '')) break;
      }
    }
    throw lastErr || new Error('Không thể kết nối tới Gemini Interactions API.');
  }

  private safeParseJson<T>(raw: string, fallback: T): T {
    try {
      const cleaned = raw
        .replace(/^```json\s*/i, '')
        .replace(/^```\s*/i, '')
        .replace(/```$/i, '')
        .trim();
      return JSON.parse(cleaned) as T;
    } catch {
      return fallback;
    }
  }

  async identifyComic(payload: {
    description?: string;
    imageBase64?: string;
    mimeType?: string;
  }): Promise<{ summary: string; candidates: AiComicCandidate[] }> {
    if (!isNativeMobile()) {
      try {
        return await firstValueFrom(
          this.http.post<{ summary: string; candidates: AiComicCandidate[] }>(
            `${this.apiUrl}/identify`,
            payload,
            { headers: this.getHeaders() }
          )
        );
      } catch (err: any) {
        // Fallback to direct call if backend unreachable and client key is set
        if (!this.localApiKey() || err?.status === 400 || err?.status === 500) {
          throw new Error(err?.error?.error || err?.message || 'Lỗi nhận diện truyện.');
        }
      }
    }

    const sys = `Bạn là chuyên gia nhận diện truyện tranh (Manga, Manhwa, Manhua, Webtoon).
Xác định chính xác bộ truyện từ ảnh và/hoặc mô tả. Trả về ĐÚNG JSON:
{
  "summary": "Nhận xét ngắn gọn tiếng Việt",
  "candidates": [
    {
      "titleVi": "Tên tiếng Việt phổ biến",
      "titleAlt": "Tên gốc / Tiếng Anh",
      "origin": "Manga | Manhwa | Manhua",
      "confidence": 95,
      "reason": "Lý do khớp ngắn gọn",
      "genres": ["Action", "Fantasy"],
      "searchQueries": ["Tên tiếng Việt", "Tên tiếng Anh"]
    }
  ]
}`;
    const inputContent: any[] = [];
    if (payload.imageBase64) {
      inputContent.push({
        type: 'image',
        mime_type: payload.mimeType || 'image/jpeg',
        data: payload.imageBase64.replace(/^data:[^;]+;base64,/, '')
      });
    }
    inputContent.push({
      type: 'text',
      text: payload.description
        ? `Mô tả: "${payload.description}". Hãy tìm chính xác bộ truyện này.`
        : 'Hãy nhận diện đây là bộ truyện tranh nào từ bức ảnh này.'
    });

    const text = await this.callGeminiDirect({
      systemInstruction: sys,
      input: inputContent,
      jsonMode: true
    });
    return this.safeParseJson(text, { summary: text, candidates: [] });
  }

  async recommendComics(payload: {
    mode: 'similar' | 'personal';
    comic?: { title: string; source?: string; tags?: string[]; description?: string };
    history?: { title: string; tags?: string }[];
  }): Promise<{ tasteSummary: string; recommendations: AiComicCandidate[] }> {
    if (!isNativeMobile()) {
      try {
        return await firstValueFrom(
          this.http.post<{ tasteSummary: string; recommendations: AiComicCandidate[] }>(
            `${this.apiUrl}/recommend`,
            payload,
            { headers: this.getHeaders() }
          )
        );
      } catch (err: any) {
        if (!this.localApiKey() || err?.status === 400 || err?.status === 500) {
          throw new Error(err?.error?.error || err?.message || 'Lỗi gợi ý truyện.');
        }
      }
    }

    const sys = `Bạn là chuyên gia gợi ý truyện tranh. Trả về ĐÚNG JSON 5 bộ truyện:
{
  "tasteSummary": "Nhận xét ngắn gọn về gu đọc truyện",
  "recommendations": [
    {
      "titleVi": "Tên tiếng Việt",
      "titleAlt": "Tên tiếng Anh",
      "origin": "Manga | Manhwa | Manhua",
      "matchScore": 94,
      "reason": "Lý do hấp dẫn ngắn gọn",
      "genres": ["Action"],
      "searchQueries": ["Tên tiếng Việt", "Tên tiếng Anh"]
    }
  ]
}`;
    const prompt =
      payload.mode === 'similar' && payload.comic
        ? `Gợi ý 5 bộ truyện tương tự nhất với "${payload.comic.title}" (Thể loại: ${(payload.comic.tags || []).join(', ')}, Mô tả: ${(payload.comic.description || '').slice(0, 350)}).`
        : `Dựa trên các truyện người dùng đã đọc:\n${(payload.history || []).slice(0, 15).map((h) => `- ${h.title} (${h.tags || ''})`).join('\n') || 'Truyện hành động, giả tưởng, hệ thống'}\nHãy gợi ý 5 bộ truyện xuất sắc hợp gu nhất.`;

    const text = await this.callGeminiDirect({
      systemInstruction: sys,
      input: prompt,
      jsonMode: true
    });
    return this.safeParseJson(text, { tasteSummary: '', recommendations: [] });
  }

  async chat(
    messages: AiChatMessage[],
    recentReads: string[] = []
  ): Promise<{ reply: string; suggestedComics: { titleVi: string; titleAlt?: string; query: string }[] }> {
    const cleanMsgs = messages.map((m) => ({
      role: m.role,
      text: m.text,
      imageBase64: m.imageBase64,
      mimeType: m.mimeType
    }));

    if (!isNativeMobile()) {
      try {
        return await firstValueFrom(
          this.http.post<any>(
            `${this.apiUrl}/chat`,
            { messages: cleanMsgs, context: { recentReads } },
            { headers: this.getHeaders() }
          )
        );
      } catch (err: any) {
        if (!this.localApiKey() || err?.status === 400 || err?.status === 500) {
          throw new Error(err?.error?.error || err?.message || 'Lỗi trò chuyện AI.');
        }
      }
    }

    const sys = `Bạn là "ComAggref AI" — trợ lý truyện tranh thông minh, thân thiện, trả lời tiếng Việt súc tích, không spoil nặng.
${recentReads.length ? 'Truyện đọc gần đây: ' + recentReads.join(', ') : ''}
Trả về ĐÚNG JSON:
{
  "reply": "Câu trả lời chi tiết rõ ràng",
  "suggestedComics": [{ "titleVi": "Tên Việt", "titleAlt": "Tên Anh", "query": "Từ khóa ngắn" }]
}`;
    const steps = cleanMsgs.slice(-10).map((m) => {
      const content: any[] = [];
      if (m.imageBase64) {
        content.push({ type: 'image', mime_type: m.mimeType || 'image/jpeg', data: m.imageBase64 });
      }
      content.push({ type: 'text', text: m.text || 'Xem bức ảnh này' });
      return { type: m.role === 'model' ? 'model_output' : 'user_input', content };
    });

    const text = await this.callGeminiDirect({
      systemInstruction: sys,
      input: steps,
      jsonMode: true
    });
    return this.safeParseJson(text, { reply: text, suggestedComics: [] });
  }

  async recapStory(payload: { title: string; description?: string; currentChapter?: string }): Promise<string> {
    if (!isNativeMobile()) {
      try {
        const res = await firstValueFrom(
          this.http.post<{ recap: string }>(`${this.apiUrl}/recap`, payload, {
            headers: this.getHeaders()
          })
        );
        return res.recap;
      } catch (err: any) {
        if (!this.localApiKey() || err?.status === 400 || err?.status === 500) {
          throw new Error(err?.error?.error || err?.message || 'Lỗi tóm tắt truyện.');
        }
      }
    }

    const prompt = payload.currentChapter
      ? `Người đọc đang đọc "${payload.title}" tới "${payload.currentChapter}". Hãy tóm tắt bối cảnh và mạch truyện TỚI TRƯỚC "${payload.currentChapter}", TUYỆT ĐỐI KHÔNG SPOIL các chương sau.`
      : `Tóm tắt hấp dẫn tiền đề cốt truyện không spoil của "${payload.title}" (${(payload.description || '').slice(0, 350)}).`;
    return this.callGeminiDirect({
      systemInstruction: 'Bạn là người dẫn chuyện truyện tranh súc tích, chống spoiler tuyệt đối.',
      input: prompt,
      jsonMode: false
    });
  }

  async translatePage(imageUrl: string): Promise<string> {
    if (!isNativeMobile()) {
      const res = await firstValueFrom(
        this.http.post<{ translation: string }>(
          `${this.apiUrl}/translate-page`,
          { imageUrl },
          { headers: this.getHeaders() }
        )
      );
      return res.translation;
    }

    // On Android APK: fetch page image bytes natively with Referer via CapacitorHttp
    const imgRes = await CapacitorHttp.get({
      url: imageUrl,
      responseType: 'blob',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/124.0.0.0 Mobile Safari/537.36',
        Referer: this.nativeScraper.getRefererForUrl(imageUrl)
      }
    });
    const base64 = typeof imgRes.data === 'string' ? imgRes.data : '';
    const mimeType =
      (imgRes.headers['Content-Type'] || imgRes.headers['content-type'] || 'image/jpeg')
        .split(';')[0]
        .trim();

    return this.callGeminiDirect({
      systemInstruction:
        'Bạn là biên dịch viên truyện tranh. Hãy dịch toàn bộ khung thoại và dẫn chuyện trên trang này sang tiếng Việt tự nhiên từ trên xuống dưới.',
      input: [
        { type: 'image', mime_type: mimeType, data: base64 },
        { type: 'text', text: 'Dịch các khung thoại trên trang truyện này sang tiếng Việt.' }
      ],
      jsonMode: false
    });
  }
}
