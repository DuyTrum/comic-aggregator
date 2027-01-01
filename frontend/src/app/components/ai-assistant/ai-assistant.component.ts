import { Component, OnInit, HostListener } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { AiService, AiComicCandidate, AiChatMessage } from '../../services/ai.service';
import { ComicService, Comic } from '../../services/comic.service';
import { HistoryService } from '../../services/history.service';
import { SmartImgDirective } from '../../directives/smart-img.directive';

@Component({
  selector: 'app-ai-assistant',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink, SmartImgDirective],
  templateUrl: './ai-assistant.component.html',
  styleUrls: ['./ai-assistant.component.css']
})
export class AiAssistantComponent implements OnInit {
  activeTab: 'finder' | 'chat' | 'foryou' = 'finder';

  // API Key config UI
  showKeyPanel = false;
  apiKeyInput = '';
  keySavedMsg = '';

  // Available extension names for 7-source search
  sourceNames: string[] = [];

  // --- Tab 1: Image & Plot Finder ---
  finderDescription = '';
  finderImagePreview = '';
  finderImageBase64 = '';
  finderImageMime = 'image/jpeg';
  isDragging = false;
  isIdentifying = false;
  finderError = '';
  finderSummary = '';
  finderCandidates: AiComicCandidate[] = [];

  samplePrompts = [
    'Main là thợ săn yếu nhất thế giới, sống sót qua hầm ngục kép có bức tượng thần khổng lồ mỉm cười rồi thức tỉnh hệ thống thăng cấp',
    'Cậu bé có khứu giác siêu nhạy, gia đình bị quỷ sát hại còn mỗi cô em gái hóa quỷ ngậm ống tre',
    'Main trùng sinh về quá khứ làm ma hoàng quản gia trong gia tộc nhỏ, mưu mô cực kỳ bá đạo',
    'Thế giới hậu tận thế nơi tiểu thuyết trở thành hiện thực và chỉ một nhân viên văn phòng đọc hết bộ truyện đó'
  ];

  // --- Tab 2: Free Multi-turn Chat ---
  chatMessages: AiChatMessage[] = [
    {
      role: 'model',
      text: 'Xin chào! Mình là ComAggref AI. Bạn có thể gửi ảnh khung tranh, mô tả cốt truyện mơ hồ, hỏi hệ thống cảnh giới/nhân vật, hoặc nhờ mình gợi ý truyện theo tâm trạng hôm nay nhé!',
      timestamp: new Date()
    }
  ];
  chatInput = '';
  chatImagePreview = '';
  chatImageBase64 = '';
  chatImageMime = 'image/jpeg';
  isChatting = false;
  chatError = '';
  quickSearchModalTitle = '';
  quickSearchResults: Comic[] = [];
  isQuickSearching = false;

  // --- Tab 3: Personalized "For You" ---
  isRecommending = false;
  forYouError = '';
  tasteSummary = '';
  personalRecs: AiComicCandidate[] = [];

  constructor(
    public aiService: AiService,
    private comicService: ComicService,
    public historyService: HistoryService
  ) {}

  ngOnInit(): void {
    this.apiKeyInput = this.aiService.localApiKey();
    this.aiService.refreshStatus();
    if (!this.aiService.isConfigured()) {
      this.showKeyPanel = true;
    }

    this.comicService.getExtensions().subscribe((exts) => {
      this.sourceNames = exts.map((e) => e.name);
    });
  }

  switchTab(tab: 'finder' | 'chat' | 'foryou'): void {
    this.activeTab = tab;
    if (tab === 'foryou' && this.personalRecs.length === 0 && this.aiService.isConfigured()) {
      this.loadPersonalRecommendations();
    }
  }

  saveKey(): void {
    this.aiService.saveApiKey(this.apiKeyInput);
    this.keySavedMsg = this.apiKeyInput.trim()
      ? 'Đã lưu Gemini API Key trên thiết bị này!'
      : 'Đã xóa khóa cục bộ.';
    setTimeout(() => {
      this.keySavedMsg = '';
      if (this.aiService.isConfigured()) {
        this.showKeyPanel = false;
      }
    }, 1500);
  }

  // Support Ctrl+V image paste anywhere on the AI page
  @HostListener('window:paste', ['$event'])
  async onPaste(event: ClipboardEvent): Promise<void> {
    const items = event.clipboardData?.items;
    if (!items) return;
    for (let i = 0; i < items.length; i++) {
      if (items[i].type.startsWith('image/')) {
        const file = items[i].getAsFile();
        if (file) {
          event.preventDefault();
          if (this.activeTab === 'chat') {
            await this.attachChatImage(file);
          } else {
            this.activeTab = 'finder';
            await this.attachFinderImage(file);
          }
          break;
        }
      }
    }
  }

  onDragOver(event: DragEvent): void {
    event.preventDefault();
    this.isDragging = true;
  }

  onDragLeave(event: DragEvent): void {
    event.preventDefault();
    this.isDragging = false;
  }

  async onDrop(event: DragEvent): Promise<void> {
    event.preventDefault();
    this.isDragging = false;
    const file = event.dataTransfer?.files?.[0];
    if (file && file.type.startsWith('image/')) {
      await this.attachFinderImage(file);
    }
  }

  async onFinderFileChange(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (file) {
      await this.attachFinderImage(file);
      input.value = '';
    }
  }

  private async attachFinderImage(file: File): Promise<void> {
    try {
      const compressed = await this.aiService.compressImageFile(file);
      this.finderImagePreview = compressed.dataUrl;
      this.finderImageBase64 = compressed.base64;
      this.finderImageMime = compressed.mimeType;
      this.finderError = '';
    } catch (e: any) {
      this.finderError = e.message || 'Không thể xử lý ảnh.';
    }
  }

  clearFinderImage(): void {
    this.finderImagePreview = '';
    this.finderImageBase64 = '';
  }

  useSamplePrompt(sample: string): void {
    this.finderDescription = sample;
  }

  async runIdentify(): Promise<void> {
    if (!this.finderDescription.trim() && !this.finderImageBase64) {
      this.finderError = 'Hãy tải/dán một bức ảnh hoặc nhập vài dòng mô tả truyện nhé!';
      return;
    }
    if (!this.aiService.isConfigured()) {
      this.showKeyPanel = true;
      this.finderError = 'Vui lòng nhập Gemini API Key miễn phí ở khung phía trên trước khi tìm.';
      return;
    }

    this.isIdentifying = true;
    this.finderError = '';
    this.finderSummary = '';
    this.finderCandidates = [];

    try {
      const res = await this.aiService.identifyComic({
        description: this.finderDescription.trim() || undefined,
        imageBase64: this.finderImageBase64 || undefined,
        mimeType: this.finderImageMime
      });
      this.finderSummary = res.summary || '';
      this.finderCandidates = (res.candidates || []).map((c) => ({
        ...c,
        matchedComics: [],
        isSearchingMatches: true
      }));
      this.isIdentifying = false;

      // Automatically search top candidates across all 7 live sources!
      for (const candidate of this.finderCandidates.slice(0, 3)) {
        this.findLiveMatchesForCandidate(candidate);
      }
      for (const rest of this.finderCandidates.slice(3)) {
        rest.isSearchingMatches = false;
      }
    } catch (err: any) {
      this.isIdentifying = false;
      this.finderError = err.message || 'Không thể nhận diện truyện lúc này.';
    }
  }

  async findLiveMatchesForCandidate(candidate: AiComicCandidate): Promise<void> {
    candidate.isSearchingMatches = true;
    const queries = [
      ...(candidate.searchQueries || []),
      candidate.titleVi,
      candidate.titleAlt
    ].filter((q) => q && q.trim().length > 1);

    const uniqueQueries = Array.from(new Set(queries));

    try {
      for (const q of uniqueQueries.slice(0, 2)) {
        const results = await firstValueFrom(
          this.comicService.searchAllSources(q, this.sourceNames)
        );
        if (results && results.length > 0) {
          candidate.matchedComics = results.slice(0, 6);
          break;
        }
      }
    } catch {
      // ignore
    } finally {
      candidate.isSearchingMatches = false;
    }
  }

  // ==================== TAB 2: CHAT ====================
  async onChatFileChange(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (file) {
      await this.attachChatImage(file);
      input.value = '';
    }
  }

  private async attachChatImage(file: File): Promise<void> {
    try {
      const compressed = await this.aiService.compressImageFile(file);
      this.chatImagePreview = compressed.dataUrl;
      this.chatImageBase64 = compressed.base64;
      this.chatImageMime = compressed.mimeType;
    } catch (e: any) {
      this.chatError = e.message || 'Không thể đính kèm ảnh.';
    }
  }

  clearChatImage(): void {
    this.chatImagePreview = '';
    this.chatImageBase64 = '';
  }

  async sendChat(preset?: string): Promise<void> {
    const text = (preset ?? this.chatInput).trim();
    if ((!text && !this.chatImageBase64) || this.isChatting) return;

    if (!this.aiService.isConfigured()) {
      this.showKeyPanel = true;
      this.chatError = 'Vui lòng nhập Gemini API Key ở khung cấu hình phía trên.';
      return;
    }

    const userMsg: AiChatMessage = {
      role: 'user',
      text: text || 'Nhận diện / phân tích giúp mình bức ảnh này.',
      imagePreview: this.chatImagePreview || undefined,
      imageBase64: this.chatImageBase64 || undefined,
      mimeType: this.chatImageMime,
      timestamp: new Date()
    };

    this.chatMessages.push(userMsg);
    this.chatInput = '';
    this.clearChatImage();
    this.chatError = '';
    this.isChatting = true;

    const recentReads = this.historyService
      .history()
      .slice(0, 6)
      .map((h) => h.comicTitle);

    try {
      const res = await this.aiService.chat(this.chatMessages.slice(1), recentReads);
      this.chatMessages.push({
        role: 'model',
        text: res.reply || 'Mình chưa tìm được câu trả lời phù hợp.',
        suggestedComics: res.suggestedComics || [],
        timestamp: new Date()
      });
    } catch (err: any) {
      this.chatError = err.message || 'Lỗi kết nối AI.';
    } finally {
      this.isChatting = false;
    }
  }

  async openQuickSearch(title: string, query?: string): Promise<void> {
    this.quickSearchModalTitle = title;
    this.quickSearchResults = [];
    this.isQuickSearching = true;

    try {
      let found = await firstValueFrom(
        this.comicService.searchAllSources(query || title, this.sourceNames)
      );
      if ((!found || found.length === 0) && query && query !== title) {
        found = await firstValueFrom(this.comicService.searchAllSources(title, this.sourceNames));
      }
      this.quickSearchResults = (found || []).slice(0, 12);
    } finally {
      this.isQuickSearching = false;
    }
  }

  closeQuickSearch(): void {
    this.quickSearchModalTitle = '';
    this.quickSearchResults = [];
  }

  // ==================== TAB 3: FOR YOU ====================
  async loadPersonalRecommendations(): Promise<void> {
    if (!this.aiService.isConfigured()) {
      this.showKeyPanel = true;
      this.forYouError = 'Vui lòng nhập Gemini API Key để AI phân tích gu đọc truyện của bạn.';
      return;
    }

    this.isRecommending = true;
    this.forYouError = '';

    const historyPayload = this.historyService
      .history()
      .slice(0, 15)
      .map((h) => ({ title: h.comicTitle, tags: h.tags }));

    try {
      const res = await this.aiService.recommendComics({
        mode: 'personal',
        history: historyPayload
      });
      this.tasteSummary = res.tasteSummary || '';
      this.personalRecs = (res.recommendations || []).map((r) => ({
        ...r,
        matchedComics: [],
        isSearchingMatches: false
      }));
      this.isRecommending = false;

      // Auto-fetch live matches for top 3 recommendations
      for (const rec of this.personalRecs.slice(0, 3)) {
        this.findLiveMatchesForCandidate(rec);
      }
    } catch (err: any) {
      this.isRecommending = false;
      this.forYouError = err.message || 'Không thể tải gợi ý lúc này.';
    }
  }
}
