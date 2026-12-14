import './styles/design-tokens.css';
import './styles/app.css';

import {
  deleteCheckpoint,
  listCheckpoints,
  type CheckpointRecord,
} from './lib/checkpoints';
import { markdownToDocxBlob } from './lib/docxExport';
import { ModelFallbackManager } from './lib/gemini';
import { t } from './lib/i18n';
import { imagesToPdfBlob } from './lib/imageToPdf';
import {
  runOcrQueue,
  type CompletedDocument,
  type SpeedTier,
} from './lib/ocrRunner';
import type { Language } from './lib/prompts';

type ActiveTab = 'ocr' | 'img2pdf' | 'drafts';

const STORAGE_LANG_KEY = 'pdfscan2word-lang';
const STORAGE_API_KEY = 'pdfscan2word-api-key';
const STORAGE_REMEMBER_KEY = 'pdfscan2word-remember-key';
const STORAGE_THEME_KEY = 'pdfscan2word-theme';

function loadLang(): Language {
  try {
    const saved = localStorage.getItem(STORAGE_LANG_KEY);
    if (saved === 'vi' || saved === 'en') return saved;
  } catch {
    // ignore
  }
  return 'en';
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function formatDuration(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

class AppController {
  private root: HTMLElement;
  private lang: Language = loadLang();
  private activeTab: ActiveTab = 'ocr';
  private modelManager = new ModelFallbackManager();

  private apiKey = '';
  private showApiKey = false;
  private rememberKey = true;

  private pdfQueue: File[] = [];
  private mergePairs = true;
  private solveExercises = false;
  private saveCover = false;
  private speed: SpeedTier = 'balanced';

  private isRunning = false;
  private abortController: AbortController | null = null;
  private elapsedSeconds = 0;
  private timerHandle: number | null = null;
  private progressDone = 0;
  private progressTotal = 0;

  private logs: string[] = [];
  private results: CompletedDocument[] = [];
  private openPreviews = new Set<string>();

  // Image to PDF state
  private imageQueue: File[] = [];
  private imgCompress = true;
  private imgEnhance = false;
  private imgBusy = false;
  private imgStatus = '';
  private lastMergedPdfFile: File | null = null;

  // Drafts state
  private drafts: CheckpointRecord[] = [];
  private draftHint = '';

  constructor(root: HTMLElement) {
    this.root = root;
    try {
      const rem = localStorage.getItem(STORAGE_REMEMBER_KEY);
      this.rememberKey = rem !== 'false';
      if (this.rememberKey) {
        this.apiKey = localStorage.getItem(STORAGE_API_KEY) ?? '';
      }
    } catch {
      // ignore
    }

    this.logs.push(t(this.lang, 'log_ready'));
    this.modelManager.subscribe(() => this.renderModelListOnly());
    this.bindGlobalEvents();
    this.refreshDrafts();
    this.render();
  }

  private bindGlobalEvents(): void {
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.openPreviews.size > 0) {
        this.openPreviews.clear();
        this.renderResultsOnly();
      }
    });

    window.addEventListener('scroll', () => {
      const btn = document.getElementById('scroll-top-btn');
      if (btn) {
        btn.hidden = window.scrollY <= 400;
      }
    });
  }

  private async refreshDrafts(): Promise<void> {
    try {
      this.drafts = await listCheckpoints();
      const badge = document.getElementById('drafts-count-badge');
      if (badge) badge.textContent = String(this.drafts.length);
      if (this.activeTab === 'drafts') {
        this.render();
      }
    } catch {
      this.drafts = [];
    }
  }

  private appendLog(msg: string): void {
    this.logs.push(msg);
    if (this.logs.length > 500) {
      this.logs.shift();
    }
    const pre = document.getElementById('terminal-log-pre');
    if (pre) {
      pre.textContent = this.logs.join('\n');
      pre.scrollTop = pre.scrollHeight;
    }
  }

  private toggleTheme(): void {
    const isDark = document.body.classList.contains('dark');
    const next = isDark ? 'light' : 'dark';
    document.body.classList.remove('light', 'dark');
    document.body.classList.add(next);
    try {
      localStorage.setItem(STORAGE_THEME_KEY, next);
    } catch {
      // ignore
    }
    const icon = document.getElementById('theme-toggle-icon');
    if (icon) {
      icon.className = next === 'dark' ? 'fas fa-sun' : 'fas fa-moon';
    }
  }

  private toggleLang(): void {
    this.lang = this.lang === 'en' ? 'vi' : 'en';
    try {
      localStorage.setItem(STORAGE_LANG_KEY, this.lang);
    } catch {
      // ignore
    }
    document.documentElement.lang = this.lang;
    this.render();
  }

  private saveKeyPref(): void {
    try {
      localStorage.setItem(STORAGE_REMEMBER_KEY, String(this.rememberKey));
      if (this.rememberKey && this.apiKey.trim()) {
        localStorage.setItem(STORAGE_API_KEY, this.apiKey.trim());
      } else {
        localStorage.removeItem(STORAGE_API_KEY);
      }
    } catch {
      // ignore
    }
  }

  private async startOcr(): Promise<void> {
    if (this.isRunning) return;
    if (!this.apiKey.trim()) {
      this.appendLog(t(this.lang, 'err_no_key'));
      return;
    }
    if (this.pdfQueue.length === 0) {
      this.appendLog(t(this.lang, 'err_no_files'));
      return;
    }
    if (!this.modelManager.hasEnabledModels()) {
      this.appendLog(t(this.lang, 'err_no_models'));
      return;
    }

    this.saveKeyPref();
    this.isRunning = true;
    this.progressDone = 0;
    this.progressTotal = 0;
    this.elapsedSeconds = 0;
    this.abortController = new AbortController();

    this.timerHandle = window.setInterval(() => {
      this.elapsedSeconds++;
      const el = document.getElementById('ocr-timer-val');
      if (el) el.textContent = formatDuration(this.elapsedSeconds);
    }, 1000);

    this.render();

    try {
      await runOcrQueue({
        files: [...this.pdfQueue],
        apiKey: this.apiKey.trim(),
        lang: this.lang,
        solveExercises: this.solveExercises,
        saveCover: this.saveCover,
        mergePairs: this.mergePairs,
        speed: this.speed,
        modelManager: this.modelManager,
        signal: this.abortController.signal,
        onLog: (m) => this.appendLog(m),
        onProgress: (done, total) => {
          this.progressDone = done;
          this.progressTotal = total;
          this.updateProgressUi();
        },
        onFileComplete: (doc) => {
          this.results.unshift(doc);
          this.renderResultsOnly();
        },
      });
      if (this.abortController.signal.aborted) {
        this.appendLog(t(this.lang, 'log_cancelled'));
      } else {
        this.appendLog(t(this.lang, 'log_all_done'));
      }
    } catch (err) {
      this.appendLog(`[!] stopped: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (this.timerHandle !== null) {
        clearInterval(this.timerHandle);
        this.timerHandle = null;
      }
      this.isRunning = false;
      this.abortController = null;
      await this.refreshDrafts();
      this.render();
    }
  }

  private stopOcr(): void {
    if (!this.isRunning || !this.abortController) return;
    this.appendLog(t(this.lang, 'log_stop_req'));
    this.abortController.abort();
  }

  private updateProgressUi(): void {
    const label = document.getElementById('ocr-progress-val');
    const fill = document.getElementById('ocr-progress-fill');
    if (label) label.textContent = `${this.progressDone}/${this.progressTotal}`;
    if (fill) {
      const pct = this.progressTotal > 0 ? (this.progressDone / this.progressTotal) * 100 : 0;
      fill.style.width = `${Math.min(100, pct)}%`;
    }
  }

  private renderModelListOnly(): void {
    const container = document.getElementById('model-list-container');
    if (!container) return;
    container.innerHTML = this.buildModelListHtml();
    this.bindModelListEvents(container);
  }

  private renderResultsOnly(): void {
    const container = document.getElementById('results-container');
    if (!container) return;
    container.innerHTML = this.buildResultsHtml();
    this.bindResultsEvents(container);
  }

  private buildModelListHtml(): string {
    const models = this.modelManager.getModels();
    return models
      .map((m, idx) => {
        const statusKey = m.enabled ? `status_${m.status}` : 'status_disabled';
        const statusClass = !m.enabled
          ? 'status-tag--disabled'
          : m.status === 'active'
          ? 'status-tag--active'
          : m.status === 'exhausted' || m.status === 'unavailable'
          ? 'status-tag--exhausted'
          : '';
        return `
          <div class="model-row" data-model-idx="${idx}">
            <input type="checkbox" class="js-model-toggle" data-idx="${idx}" ${
              m.enabled ? 'checked' : ''
            } ${this.isRunning ? 'disabled' : ''} aria-label="toggle ${this.escapeHtml(m.label)}" />
            <div class="model-meta">
              <span class="model-name">${this.escapeHtml(m.label)}</span>
              <span class="model-id">${this.escapeHtml(m.id)}</span>
            </div>
            <span class="status-tag ${statusClass}">${t(this.lang, statusKey)}</span>
            <div class="model-controls">
              <button type="button" class="btn btn--mini js-model-up" data-idx="${idx}" ${
                idx === 0 || this.isRunning ? 'disabled' : ''
              } aria-label="move up"><i class="fas fa-arrow-up" aria-hidden="true"></i></button>
              <button type="button" class="btn btn--mini js-model-down" data-idx="${idx}" ${
                idx === models.length - 1 || this.isRunning ? 'disabled' : ''
              } aria-label="move down"><i class="fas fa-arrow-down" aria-hidden="true"></i></button>
              <button type="button" class="btn btn--mini btn--danger js-model-del" data-idx="${idx}" ${
                models.length <= 1 || this.isRunning ? 'disabled' : ''
              } aria-label="remove model"><i class="fas fa-times" aria-hidden="true"></i></button>
            </div>
          </div>
        `;
      })
      .join('');
  }

  private bindModelListEvents(container: HTMLElement): void {
    container.querySelectorAll<HTMLInputElement>('.js-model-toggle').forEach((el) => {
      el.addEventListener('change', () => {
        this.modelManager.toggleModel(Number(el.dataset.idx));
      });
    });
    container.querySelectorAll<HTMLButtonElement>('.js-model-up').forEach((el) => {
      el.addEventListener('click', () => this.modelManager.moveModel(Number(el.dataset.idx), -1));
    });
    container.querySelectorAll<HTMLButtonElement>('.js-model-down').forEach((el) => {
      el.addEventListener('click', () => this.modelManager.moveModel(Number(el.dataset.idx), 1));
    });
    container.querySelectorAll<HTMLButtonElement>('.js-model-del').forEach((el) => {
      el.addEventListener('click', () => this.modelManager.removeModel(Number(el.dataset.idx)));
    });
  }

  private buildResultsHtml(): string {
    if (this.results.length === 0) return '';
    return `
      <section class="floating-box has-reg-marks" aria-label="${t(this.lang, 'results_heading')}">
        <div class="section__header-bar">
          <h2 class="section__title">${t(this.lang, 'results_heading')}</h2>
          <div class="section__header-actions">
            <span class="muted-note tabular-nums">${this.results.length}</span>
          </div>
        </div>
        <ul class="hairline-list">
          ${this.results
            .map((doc) => {
              const isOpen = this.openPreviews.has(doc.id);
              return `
                <li class="hairline-row" style="flex-direction: column; align-items: stretch;">
                  <div class="row-between">
                    <div>
                      <strong>${this.escapeHtml(doc.docxName)}</strong>
                      <span class="inline-sep">/</span>
                      <span class="muted-note tabular-nums">${formatBytes(doc.docxBlob.size)}</span>
                    </div>
                    <div class="row-wrap">
                      <button type="button" class="btn btn--primary js-dl-docx" data-id="${doc.id}">${t(
                        this.lang,
                        'btn_download_docx'
                      )}</button>
                      <button type="button" class="btn js-dl-md" data-id="${doc.id}">${t(
                        this.lang,
                        'btn_download_md'
                      )}</button>
                      ${
                        doc.coverBlob
                          ? `<button type="button" class="btn js-dl-cover" data-id="${doc.id}">${t(
                              this.lang,
                              'btn_download_cover'
                            )}</button>`
                          : ''
                      }
                      <button type="button" class="btn js-toggle-preview" data-id="${doc.id}" aria-expanded="${isOpen}">${
                        isOpen ? t(this.lang, 'btn_hide_preview') : t(this.lang, 'btn_preview')
                      }</button>
                    </div>
                  </div>
                  ${
                    isOpen
                      ? `<pre class="preview-drawer">${this.escapeHtml(doc.markdown.slice(0, 12000))}</pre>`
                      : ''
                  }
                </li>
              `;
            })
            .join('')}
        </ul>
      </section>
    `;
  }

  private bindResultsEvents(container: HTMLElement): void {
    container.querySelectorAll<HTMLButtonElement>('.js-dl-docx').forEach((btn) => {
      btn.addEventListener('click', () => {
        const doc = this.results.find((r) => r.id === btn.dataset.id);
        if (doc) downloadBlob(doc.docxBlob, doc.docxName);
      });
    });
    container.querySelectorAll<HTMLButtonElement>('.js-dl-md').forEach((btn) => {
      btn.addEventListener('click', () => {
        const doc = this.results.find((r) => r.id === btn.dataset.id);
        if (doc) downloadBlob(doc.mdBlob, doc.mdName);
      });
    });
    container.querySelectorAll<HTMLButtonElement>('.js-dl-cover').forEach((btn) => {
      btn.addEventListener('click', () => {
        const doc = this.results.find((r) => r.id === btn.dataset.id);
        if (doc?.coverBlob && doc.coverName) downloadBlob(doc.coverBlob, doc.coverName);
      });
    });
    container.querySelectorAll<HTMLButtonElement>('.js-toggle-preview').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.id!;
        if (this.openPreviews.has(id)) this.openPreviews.delete(id);
        else this.openPreviews.add(id);
        this.renderResultsOnly();
      });
    });
  }

  private escapeHtml(str: string): string {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  private renderOcrTab(): string {
    const speedDescs: Record<SpeedTier, string> = {
      eco: t(this.lang, 'desc_eco'),
      balanced: t(this.lang, 'desc_balanced'),
      turbo: t(this.lang, 'desc_turbo'),
    };

    return `
      <section class="floating-box has-reg-marks">
        <div class="section__header-bar">
          <div class="section__title-group">
            <h1 class="hero__greeting--index">${t(this.lang, 'app_title')}</h1>
            <p class="muted-note">${t(this.lang, 'app_subtitle')}</p>
          </div>
        </div>

        <div class="two-col-grid">
          <div class="tone-block stack-md">
            <h3>${t(this.lang, 'api_heading')}</h3>
            <label class="stack-sm">
              <span class="muted-note">${t(this.lang, 'api_label')}</span>
              <div class="input-row">
                <input
                  id="api-key-input"
                  class="input"
                  type="${this.showApiKey ? 'text' : 'password'}"
                  value="${this.escapeHtml(this.apiKey)}"
                  placeholder="${t(this.lang, 'api_placeholder')}"
                  ${this.isRunning ? 'disabled' : ''}
                />
                <button type="button" id="btn-toggle-key" class="btn btn--on-tone">${
                  this.showApiKey ? t(this.lang, 'api_hide') : t(this.lang, 'api_show')
                }</button>
                <label class="btn btn--on-tone" style="cursor: pointer;">
                  ${t(this.lang, 'api_load_txt')}
                  <input type="file" id="input-key-file" accept=".txt" hidden />
                </label>
              </div>
            </label>
            <label class="checkbox-row">
              <input type="checkbox" id="chk-remember-key" ${this.rememberKey ? 'checked' : ''} />
              <span class="muted-note">${t(this.lang, 'api_save_local')}</span>
            </label>
          </div>

          <div class="tone-block tone-block--alt stack-md">
            <div class="row-between">
              <h3>${t(this.lang, 'models_heading')}</h3>
              <div class="row-wrap">
                <button type="button" id="btn-reset-quota" class="btn btn--mini btn--on-tone" ${
                  this.isRunning ? 'disabled' : ''
                }>${t(this.lang, 'models_reset_quota')}</button>
                <button type="button" id="btn-reset-models" class="btn btn--mini btn--on-tone" ${
                  this.isRunning ? 'disabled' : ''
                }>${t(this.lang, 'models_reset_chain')}</button>
              </div>
            </div>
            <p class="muted-note">${t(this.lang, 'models_note')}</p>
            <div id="model-list-container" style="border: 1px solid var(--clr-card-inner-border);">
              ${this.buildModelListHtml()}
            </div>
            <div class="input-row">
              <input
                type="text"
                id="input-custom-model"
                class="input"
                placeholder="${t(this.lang, 'models_add_ph')}"
                ${this.isRunning ? 'disabled' : ''}
              />
              <button type="button" id="btn-add-model" class="btn btn--on-tone" ${
                this.isRunning ? 'disabled' : ''
              }>${t(this.lang, 'models_add_btn')}</button>
            </div>
          </div>
        </div>
      </section>

      <section class="floating-box has-reg-marks">
        <div class="section__header-bar">
          <h2 class="section__title">${t(this.lang, 'input_heading')}</h2>
          ${
            this.pdfQueue.length > 0
              ? `<div class="section__header-actions"><button type="button" id="btn-clear-pdfs" class="btn btn--mini btn--danger" ${
                  this.isRunning ? 'disabled' : ''
                }>${t(this.lang, 'file_clear')}</button></div>`
              : ''
          }
        </div>

        <div class="stack-lg">
          <label class="dropzone" id="pdf-dropzone">
            <strong>${t(this.lang, 'dropzone_title')}</strong>
            <span class="muted-note">${t(this.lang, 'dropzone_sub')}</span>
            <input type="file" id="input-pdf-files" accept=".pdf,application/pdf" multiple hidden ${
              this.isRunning ? 'disabled' : ''
            } />
          </label>

          ${
            this.pdfQueue.length > 0
              ? `<ul class="hairline-list">
                  ${this.pdfQueue
                    .map(
                      (f, i) => `
                        <li class="hairline-row">
                          <span>${this.escapeHtml(f.name)} <span class="inline-sep">/</span> <span class="muted-note tabular-nums">${formatBytes(
                            f.size
                          )}</span></span>
                          <button type="button" class="btn btn--mini btn--danger js-remove-pdf" data-idx="${i}" ${
                            this.isRunning ? 'disabled' : ''
                          }>${t(this.lang, 'file_remove')}</button>
                        </li>
                      `
                    )
                    .join('')}
                </ul>`
              : ''
          }

          <div class="two-col-grid">
            <div class="tone-block stack-sm">
              <label class="checkbox-row">
                <input type="checkbox" id="chk-merge-pairs" ${this.mergePairs ? 'checked' : ''} ${
                  this.isRunning ? 'disabled' : ''
                } />
                <div>
                  <div><strong>${t(this.lang, 'opt_merge')}</strong></div>
                  <div class="muted-note">${t(this.lang, 'opt_merge_desc')}</div>
                </div>
              </label>
              <label class="checkbox-row">
                <input type="checkbox" id="chk-solve" ${this.solveExercises ? 'checked' : ''} ${
                  this.isRunning ? 'disabled' : ''
                } />
                <span>${t(this.lang, 'opt_solve')}</span>
              </label>
              <label class="checkbox-row">
                <input type="checkbox" id="chk-cover" ${this.saveCover ? 'checked' : ''} ${
                  this.isRunning ? 'disabled' : ''
                } />
                <span>${t(this.lang, 'opt_cover')}</span>
              </label>
            </div>

            <div class="tone-block tone-block--alt stack-sm">
              <strong>${t(this.lang, 'speed_label')}</strong>
              <div class="segmented-group" role="group" aria-label="${t(this.lang, 'speed_label')}">
                ${(['eco', 'balanced', 'turbo'] as SpeedTier[])
                  .map(
                    (tier) => `
                      <button
                        type="button"
                        class="btn btn--on-tone js-speed-btn ${this.speed === tier ? 'is-active' : ''}"
                        data-tier="${tier}"
                        aria-pressed="${this.speed === tier}"
                        ${this.isRunning ? 'disabled' : ''}
                      >${t(this.lang, `speed_${tier}`)}</button>
                    `
                  )
                  .join('')}
              </div>
              <p class="muted-note">${speedDescs[this.speed]}</p>
            </div>
          </div>

          <div class="row-between">
            <div class="row-wrap">
              <button type="button" id="btn-start-ocr" class="btn btn--primary" ${
                this.isRunning ? 'disabled' : ''
              }>${t(this.lang, 'btn_start')}</button>
              <button type="button" id="btn-stop-ocr" class="btn btn--danger" ${
                !this.isRunning ? 'disabled' : ''
              }>${t(this.lang, 'btn_stop')}</button>
            </div>
            <div class="row-wrap tabular-nums muted-note" aria-live="polite">
              <span>${t(this.lang, 'timer_label')}: <strong id="ocr-timer-val">${formatDuration(
                this.elapsedSeconds
              )}</strong></span>
              <span class="inline-sep">/</span>
              <span>${t(this.lang, 'progress_label')}: <strong id="ocr-progress-val">${
                this.progressDone
              }/${this.progressTotal}</strong></span>
            </div>
          </div>

          <div class="progress-track" aria-hidden="true">
            <div class="progress-fill" id="ocr-progress-fill" style="width: ${
              this.progressTotal > 0 ? Math.min(100, (this.progressDone / this.progressTotal) * 100) : 0
            }%"></div>
          </div>

          <div class="terminal-bar">
            <div class="terminal-bar__chrome">
              <div class="terminal-dots" aria-hidden="true">
                <span class="terminal-dot terminal-dot--crimson"></span>
                <span class="terminal-dot terminal-dot--amber"></span>
                <span class="terminal-dot terminal-dot--primary"></span>
              </div>
              <span class="muted-note"><span class="terminal-prompt" aria-hidden="true">$</span>${t(this.lang, 'console_title')}</span>
              <button type="button" id="btn-clear-log" class="btn btn--mini">${t(
                this.lang,
                'console_clear'
              )}</button>
            </div>
            <pre class="terminal-log" id="terminal-log-pre" aria-live="polite">${this.escapeHtml(
              this.logs.join('\n')
            )}</pre>
          </div>
        </div>
      </section>

      <div id="results-container">${this.buildResultsHtml()}</div>
    `;
  }

  private renderImg2PdfTab(): string {
    return `
      <section class="floating-box has-reg-marks">
        <div class="section__header-bar">
          <h1 class="section__title">${t(this.lang, 'img_heading')}</h1>
          ${
            this.imageQueue.length > 0
              ? `<div class="section__header-actions"><button type="button" id="btn-img-clear" class="btn btn--mini btn--danger" ${
                  this.imgBusy ? 'disabled' : ''
                }>${t(this.lang, 'img_clear')}</button></div>`
              : ''
          }
        </div>

        <div class="stack-lg">
          <label class="dropzone" id="img-dropzone">
            <strong>${t(this.lang, 'img_drop_title')}</strong>
            <span class="muted-note">${t(this.lang, 'img_drop_sub')}</span>
            <input type="file" id="input-img-files" accept="image/*,.heic,.heif" multiple hidden ${
              this.imgBusy ? 'disabled' : ''
            } />
          </label>

          <div class="row-wrap">
            <label class="checkbox-row">
              <input type="checkbox" id="chk-img-compress" ${this.imgCompress ? 'checked' : ''} ${
                this.imgBusy ? 'disabled' : ''
              } />
              <span>${t(this.lang, 'img_compress')}</span>
            </label>
            <label class="checkbox-row">
              <input type="checkbox" id="chk-img-enhance" ${this.imgEnhance ? 'checked' : ''} ${
                this.imgBusy ? 'disabled' : ''
              } />
              <span>${t(this.lang, 'img_enhance')}</span>
            </label>
          </div>

          ${
            this.imageQueue.length === 0
              ? `<p class="muted-note">${t(this.lang, 'img_empty')}</p>`
              : `<ul class="hairline-list">
                  ${this.imageQueue
                    .map(
                      (img, idx) => `
                        <li class="hairline-row">
                          <span><span class="tabular-nums muted-note">${idx + 1}.</span> ${this.escapeHtml(
                            img.name
                          )} <span class="inline-sep">/</span> <span class="muted-note tabular-nums">${formatBytes(
                            img.size
                          )}</span></span>
                          <div class="row-wrap">
                            <button type="button" class="btn btn--mini js-img-up" data-idx="${idx}" ${
                              idx === 0 || this.imgBusy ? 'disabled' : ''
                            } aria-label="move up"><i class="fas fa-arrow-up" aria-hidden="true"></i></button>
                            <button type="button" class="btn btn--mini js-img-down" data-idx="${idx}" ${
                              idx === this.imageQueue.length - 1 || this.imgBusy ? 'disabled' : ''
                            } aria-label="move down"><i class="fas fa-arrow-down" aria-hidden="true"></i></button>
                            <button type="button" class="btn btn--mini btn--danger js-img-del" data-idx="${idx}" ${
                              this.imgBusy ? 'disabled' : ''
                            } aria-label="remove"><i class="fas fa-times" aria-hidden="true"></i></button>
                          </div>
                        </li>
                      `
                    )
                    .join('')}
                </ul>`
          }

          <div class="row-between">
            <div class="row-wrap">
              <button type="button" id="btn-export-pdf" class="btn btn--primary" ${
                this.imageQueue.length === 0 || this.imgBusy ? 'disabled' : ''
              }>${t(this.lang, 'img_export')}</button>
              ${
                this.lastMergedPdfFile
                  ? `<button type="button" id="btn-send-to-ocr" class="btn">${t(
                      this.lang,
                      'img_send_ocr'
                    )}</button>`
                  : ''
              }
            </div>
            ${this.imgStatus ? `<span class="muted-note" aria-live="polite">${this.escapeHtml(this.imgStatus)}</span>` : ''}
          </div>
        </div>
      </section>
    `;
  }

  private renderDraftsTab(): string {
    return `
      <section class="floating-box has-reg-marks">
        <div class="section__header-bar">
          <div class="section__title-group">
            <h1 class="section__title">${t(this.lang, 'drafts_heading')}</h1>
            <p class="muted-note">${t(this.lang, 'drafts_note')}</p>
          </div>
        </div>

        ${this.draftHint ? `<p class="muted-note" style="margin-bottom: 1rem;">${this.escapeHtml(this.draftHint)}</p>` : ''}

        ${
          this.drafts.length === 0
            ? `<p class="muted-note">${t(this.lang, 'drafts_empty')}</p>`
            : `<ul class="hairline-list">
                ${this.drafts
                  .map(
                    (d) => `
                      <li class="hairline-row">
                        <div>
                          <strong>${this.escapeHtml(d.fileName)}</strong>
                          <div class="muted-note tabular-nums">
                            ${t(this.lang, 'drafts_progress', d.currentBlock, d.totalBlocks)}
                            <span class="inline-sep">/</span>
                            ${new Date(d.updatedAt).toLocaleString()}
                          </div>
                        </div>
                        <div class="row-wrap">
                          <button type="button" class="btn btn--primary js-draft-resume" data-id="${this.escapeHtml(
                            d.id
                          )}">${t(this.lang, 'drafts_resume')}</button>
                          <button type="button" class="btn js-draft-docx" data-id="${this.escapeHtml(
                            d.id
                          )}">${t(this.lang, 'drafts_dl_docx')}</button>
                          <button type="button" class="btn js-draft-md" data-id="${this.escapeHtml(
                            d.id
                          )}">${t(this.lang, 'drafts_dl_md')}</button>
                          <button type="button" class="btn btn--danger js-draft-del" data-id="${this.escapeHtml(
                            d.id
                          )}">${t(this.lang, 'drafts_delete')}</button>
                        </div>
                      </li>
                    `
                  )
                  .join('')}
              </ul>`
        }
      </section>
    `;
  }

  private render(): void {
    const isDark = document.body.classList.contains('dark');
    const contentHtml =
      this.activeTab === 'ocr'
        ? this.renderOcrTab()
        : this.activeTab === 'img2pdf'
        ? this.renderImg2PdfTab()
        : this.renderDraftsTab();

    this.root.innerHTML = `
      <header class="header-wrapper">
        <div class="header">
          <a href="#main-content" class="brand-mark">
            <span>pdfscan2word</span>
            <span class="brand-version">web</span>
          </a>

          <nav class="nav" aria-label="primary navigation">
            <ul class="nav__list">
              <li>
                <button type="button" class="link--nav js-nav-tab ${
                  this.activeTab === 'ocr' ? 'link--active' : ''
                }" data-tab="ocr" ${this.activeTab === 'ocr' ? 'aria-current="page"' : ''}>${t(
                  this.lang,
                  'nav_ocr'
                )}</button>
              </li>
              <li>
                <button type="button" class="link--nav js-nav-tab ${
                  this.activeTab === 'img2pdf' ? 'link--active' : ''
                }" data-tab="img2pdf" ${
                  this.activeTab === 'img2pdf' ? 'aria-current="page"' : ''
                }>${t(this.lang, 'nav_img2pdf')}</button>
              </li>
              <li>
                <button type="button" class="link--nav js-nav-tab ${
                  this.activeTab === 'drafts' ? 'link--active' : ''
                }" data-tab="drafts" ${this.activeTab === 'drafts' ? 'aria-current="page"' : ''}>
                  ${t(this.lang, 'nav_drafts')}
                  <span class="nav__badge" id="drafts-count-badge">${this.drafts.length}</span>
                </button>
              </li>
            </ul>
          </nav>

          <div class="header-actions">
            <button type="button" id="btn-lang-toggle" class="btn" aria-label="${t(
              this.lang,
              'toggle_lang'
            )}">${this.lang === 'en' ? 'en / vi' : 'vi / en'}</button>
            <button type="button" id="btn-theme-toggle" class="btn btn--square" aria-label="${t(
              this.lang,
              'toggle_theme'
            )}">
              <i id="theme-toggle-icon" class="${isDark ? 'fas fa-sun' : 'fas fa-moon'}" aria-hidden="true"></i>
            </button>
          </div>
        </div>
      </header>

      <main id="main-content" tabindex="-1">
        ${contentHtml}
      </main>

      <footer class="footer">
        <span>${t(this.lang, 'footer_note')}</span>
      </footer>

      <button type="button" id="scroll-top-btn" class="scroll-top" hidden aria-label="scroll to top">
        <i class="fas fa-arrow-up" aria-hidden="true"></i>
      </button>
    `;

    this.bindRenderedEvents();
  }

  private bindRenderedEvents(): void {
    // Header
    this.root.querySelectorAll<HTMLButtonElement>('.js-nav-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.activeTab = btn.dataset.tab as ActiveTab;
        if (this.activeTab === 'drafts') {
          void this.refreshDrafts();
        }
        this.render();
      });
    });

    document.getElementById('btn-lang-toggle')?.addEventListener('click', () => this.toggleLang());
    document.getElementById('btn-theme-toggle')?.addEventListener('click', () => this.toggleTheme());
    document.getElementById('scroll-top-btn')?.addEventListener('click', () => {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });

    if (this.activeTab === 'ocr') {
      this.bindOcrTabEvents();
    } else if (this.activeTab === 'img2pdf') {
      this.bindImg2PdfEvents();
    } else {
      this.bindDraftsEvents();
    }
  }

  private bindOcrTabEvents(): void {
    const keyInput = document.getElementById('api-key-input') as HTMLInputElement | null;
    keyInput?.addEventListener('input', () => {
      this.apiKey = keyInput.value;
    });

    document.getElementById('btn-toggle-key')?.addEventListener('click', () => {
      this.showApiKey = !this.showApiKey;
      this.render();
    });

    const keyFileInput = document.getElementById('input-key-file') as HTMLInputElement | null;
    keyFileInput?.addEventListener('change', async () => {
      const file = keyFileInput.files?.[0];
      if (!file) return;
      this.apiKey = (await file.text()).trim();
      this.saveKeyPref();
      this.render();
    });

    const chkRemember = document.getElementById('chk-remember-key') as HTMLInputElement | null;
    chkRemember?.addEventListener('change', () => {
      this.rememberKey = chkRemember.checked;
      this.saveKeyPref();
    });

    // Model fallback controls
    const modelContainer = document.getElementById('model-list-container');
    if (modelContainer) this.bindModelListEvents(modelContainer);

    document.getElementById('btn-reset-quota')?.addEventListener('click', () => {
      this.modelManager.clearQuotaFlags();
    });
    document.getElementById('btn-reset-models')?.addEventListener('click', () => {
      this.modelManager.resetDefaults();
    });

    const customModelInput = document.getElementById('input-custom-model') as HTMLInputElement | null;
    const addCustomModel = () => {
      if (!customModelInput) return;
      if (this.modelManager.addModel(customModelInput.value)) {
        customModelInput.value = '';
      }
    };
    document.getElementById('btn-add-model')?.addEventListener('click', addCustomModel);
    customModelInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        addCustomModel();
      }
    });

    // PDF dropzone & queue
    const pdfInput = document.getElementById('input-pdf-files') as HTMLInputElement | null;
    const pdfDrop = document.getElementById('pdf-dropzone');
    const addPdfFiles = (list: FileList | null) => {
      if (!list) return;
      for (const f of Array.from(list)) {
        if (f.name.toLowerCase().endsWith('.pdf') || f.type === 'application/pdf') {
          this.pdfQueue.push(f);
        }
      }
      this.render();
    };
    pdfInput?.addEventListener('change', () => addPdfFiles(pdfInput.files));
    if (pdfDrop) {
      pdfDrop.addEventListener('dragover', (e) => {
        e.preventDefault();
        pdfDrop.classList.add('is-dragover');
      });
      pdfDrop.addEventListener('dragleave', () => pdfDrop.classList.remove('is-dragover'));
      pdfDrop.addEventListener('drop', (e) => {
        e.preventDefault();
        pdfDrop.classList.remove('is-dragover');
        addPdfFiles(e.dataTransfer?.files ?? null);
      });
    }

    document.getElementById('btn-clear-pdfs')?.addEventListener('click', () => {
      this.pdfQueue = [];
      this.render();
    });
    this.root.querySelectorAll<HTMLButtonElement>('.js-remove-pdf').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.pdfQueue.splice(Number(btn.dataset.idx), 1);
        this.render();
      });
    });

    // Options
    const chkMerge = document.getElementById('chk-merge-pairs') as HTMLInputElement | null;
    chkMerge?.addEventListener('change', () => {
      this.mergePairs = chkMerge.checked;
    });
    const chkSolve = document.getElementById('chk-solve') as HTMLInputElement | null;
    chkSolve?.addEventListener('change', () => {
      this.solveExercises = chkSolve.checked;
    });
    const chkCover = document.getElementById('chk-cover') as HTMLInputElement | null;
    chkCover?.addEventListener('change', () => {
      this.saveCover = chkCover.checked;
    });

    this.root.querySelectorAll<HTMLButtonElement>('.js-speed-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.speed = btn.dataset.tier as SpeedTier;
        this.render();
      });
    });

    document.getElementById('btn-start-ocr')?.addEventListener('click', () => void this.startOcr());
    document.getElementById('btn-stop-ocr')?.addEventListener('click', () => this.stopOcr());
    document.getElementById('btn-clear-log')?.addEventListener('click', () => {
      this.logs = [];
      const pre = document.getElementById('terminal-log-pre');
      if (pre) pre.textContent = '';
    });

    const resultsContainer = document.getElementById('results-container');
    if (resultsContainer) this.bindResultsEvents(resultsContainer);
  }

  private bindImg2PdfEvents(): void {
    const imgInput = document.getElementById('input-img-files') as HTMLInputElement | null;
    const imgDrop = document.getElementById('img-dropzone');
    const addImages = (list: FileList | null) => {
      if (!list) return;
      for (const f of Array.from(list)) {
        this.imageQueue.push(f);
      }
      this.render();
    };
    imgInput?.addEventListener('change', () => addImages(imgInput.files));
    if (imgDrop) {
      imgDrop.addEventListener('dragover', (e) => {
        e.preventDefault();
        imgDrop.classList.add('is-dragover');
      });
      imgDrop.addEventListener('dragleave', () => imgDrop.classList.remove('is-dragover'));
      imgDrop.addEventListener('drop', (e) => {
        e.preventDefault();
        imgDrop.classList.remove('is-dragover');
        addImages(e.dataTransfer?.files ?? null);
      });
    }

    const chkCompress = document.getElementById('chk-img-compress') as HTMLInputElement | null;
    chkCompress?.addEventListener('change', () => {
      this.imgCompress = chkCompress.checked;
    });
    const chkEnhance = document.getElementById('chk-img-enhance') as HTMLInputElement | null;
    chkEnhance?.addEventListener('change', () => {
      this.imgEnhance = chkEnhance.checked;
    });

    document.getElementById('btn-img-clear')?.addEventListener('click', () => {
      this.imageQueue = [];
      this.imgStatus = '';
      this.lastMergedPdfFile = null;
      this.render();
    });

    this.root.querySelectorAll<HTMLButtonElement>('.js-img-up').forEach((btn) => {
      btn.addEventListener('click', () => {
        const i = Number(btn.dataset.idx);
        if (i > 0) {
          [this.imageQueue[i - 1], this.imageQueue[i]] = [this.imageQueue[i], this.imageQueue[i - 1]];
          this.render();
        }
      });
    });
    this.root.querySelectorAll<HTMLButtonElement>('.js-img-down').forEach((btn) => {
      btn.addEventListener('click', () => {
        const i = Number(btn.dataset.idx);
        if (i < this.imageQueue.length - 1) {
          [this.imageQueue[i + 1], this.imageQueue[i]] = [this.imageQueue[i], this.imageQueue[i + 1]];
          this.render();
        }
      });
    });
    this.root.querySelectorAll<HTMLButtonElement>('.js-img-del').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.imageQueue.splice(Number(btn.dataset.idx), 1);
        this.render();
      });
    });

    document.getElementById('btn-export-pdf')?.addEventListener('click', async () => {
      if (this.imageQueue.length === 0 || this.imgBusy) return;
      this.imgBusy = true;
      this.imgStatus = t(this.lang, 'img_exporting');
      this.render();
      try {
        const blob = await imagesToPdfBlob(this.imageQueue, {
          compress: this.imgCompress,
          enhance: this.imgEnhance,
        });
        const fileName = `merged-${Date.now()}.pdf`;
        downloadBlob(blob, fileName);
        this.lastMergedPdfFile = new File([blob], fileName, { type: 'application/pdf' });
        this.imgStatus = t(this.lang, 'img_done', this.imageQueue.length);
      } catch (err) {
        this.imgStatus = err instanceof Error ? err.message : String(err);
      } finally {
        this.imgBusy = false;
        this.render();
      }
    });

    document.getElementById('btn-send-to-ocr')?.addEventListener('click', () => {
      if (!this.lastMergedPdfFile) return;
      this.pdfQueue.push(this.lastMergedPdfFile);
      this.activeTab = 'ocr';
      this.render();
    });
  }

  private bindDraftsEvents(): void {
    this.root.querySelectorAll<HTMLButtonElement>('.js-draft-resume').forEach((btn) => {
      btn.addEventListener('click', () => {
        const draft = this.drafts.find((d) => d.id === btn.dataset.id);
        if (!draft) return;
        this.mergePairs = draft.options.merge;
        this.solveExercises = draft.options.solve;
        this.saveCover = draft.options.cover;
        this.draftHint = t(this.lang, 'drafts_resume_hint', draft.fileName, draft.currentBlock);
        this.appendLog(`[*] ${this.draftHint}`);
        this.activeTab = 'ocr';
        this.render();
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>('.js-draft-docx').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const draft = this.drafts.find((d) => d.id === btn.dataset.id);
        if (!draft) return;
        const blob = await markdownToDocxBlob(draft.content);
        const base = draft.fileName.replace(/\.pdf$/i, '');
        downloadBlob(blob, `${base}_draft.docx`);
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>('.js-draft-md').forEach((btn) => {
      btn.addEventListener('click', () => {
        const draft = this.drafts.find((d) => d.id === btn.dataset.id);
        if (!draft) return;
        const base = draft.fileName.replace(/\.pdf$/i, '');
        const blob = new Blob([draft.content], { type: 'text/markdown;charset=utf-8' });
        downloadBlob(blob, `${base}_draft.md`);
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>('.js-draft-del').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!btn.dataset.id) return;
        await deleteCheckpoint(btn.dataset.id);
        await this.refreshDrafts();
      });
    });
  }
}

const mount = document.getElementById('app');
if (mount) {
  new AppController(mount);
}
