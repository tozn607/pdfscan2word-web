export type ModelStatus = 'standby' | 'active' | 'exhausted' | 'unavailable';

export interface GeminiModelEntry {
  id: string;
  label: string;
  enabled: boolean;
  status: ModelStatus;
  lastError?: string;
}

export const STORAGE_MODELS_KEY = 'pdfscan2word-models';

export const DEFAULT_MODEL_DEFINITIONS: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen' },
  { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash' },
  { id: 'gemini-3.6-flash', label: 'Gemini 3.6 Flash' },
  { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash Lite' },
];

export class AuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuthError';
  }
}

export class EmptyResponseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EmptyResponseError';
  }
}

export interface GenerateOcrParams {
  apiKey: string;
  prompt: string;
  base64Jpeg: string;
  signal?: AbortSignal;
  onLog?: (msg: string) => void;
  maxQuotaRounds?: number;
  backoffBaseMs?: number;
}

export interface GenerateOcrResult {
  text: string;
  modelId: string;
}

type FetchLike = typeof fetch;

const SAFETY_SETTINGS = [
  { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_NONE' },
  { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'BLOCK_NONE' },
  { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'BLOCK_NONE' },
  { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_NONE' },
];

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function isQuotaError(status: number, message: string): boolean {
  if (status === 429) return true;
  return /quota|429|too many requests|rate.?limit|resource.?exhausted|exhausted/i.test(message);
}

function isUnavailableError(status: number, message: string): boolean {
  if (status === 404 || status === 503) return true;
  return /not found|unavailable|overloaded|model.*not.*supported/i.test(message);
}

function isAuthError(status: number, message: string): boolean {
  if (status === 401 || status === 403) return true;
  if (status === 400 && /api.?key|permission|invalid.*key/i.test(message)) return true;
  return /api_key_invalid|invalid api key/i.test(message);
}

export class ModelFallbackManager {
  private models: GeminiModelEntry[];
  private listeners: Set<() => void> = new Set();
  private fetchImpl: FetchLike;

  constructor(initial?: GeminiModelEntry[], fetchImpl?: FetchLike) {
    this.fetchImpl = fetchImpl ?? ((...args) => fetch(...args));
    this.models = initial ? initial.map((m) => ({ ...m })) : this.loadFromStorage();
  }

  private loadFromStorage(): GeminiModelEntry[] {
    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem(STORAGE_MODELS_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as Array<{ id: string; label?: string; enabled?: boolean }>;
          if (Array.isArray(parsed) && parsed.length > 0) {
            return parsed
              .filter((m) => typeof m.id === 'string' && m.id.trim().length > 0)
              .map((m) => ({
                id: m.id.trim(),
                label: (m.label || m.id).trim(),
                enabled: m.enabled !== false,
                status: 'standby' as const,
              }));
          }
        }
      }
    } catch {
      // ignore storage errors
    }
    return DEFAULT_MODEL_DEFINITIONS.map((m) => ({
      id: m.id,
      label: m.label,
      enabled: true,
      status: 'standby' as const,
    }));
  }

  private persist(): void {
    try {
      if (typeof localStorage !== 'undefined') {
        const compact = this.models.map((m) => ({
          id: m.id,
          label: m.label,
          enabled: m.enabled,
        }));
        localStorage.setItem(STORAGE_MODELS_KEY, JSON.stringify(compact));
      }
    } catch {
      // ignore storage errors
    }
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  getModels(): GeminiModelEntry[] {
    return this.models.map((m) => ({ ...m }));
  }

  hasEnabledModels(): boolean {
    return this.models.some((m) => m.enabled);
  }

  moveModel(index: number, delta: -1 | 1): void {
    const target = index + delta;
    if (index < 0 || index >= this.models.length) return;
    if (target < 0 || target >= this.models.length) return;
    const next = [...this.models];
    [next[index], next[target]] = [next[target], next[index]];
    this.models = next;
    this.persist();
    this.emit();
  }

  toggleModel(index: number): void {
    const item = this.models[index];
    if (!item) return;
    item.enabled = !item.enabled;
    if (!item.enabled && item.status === 'active') {
      item.status = 'standby';
    }
    this.persist();
    this.emit();
  }

  addModel(id: string, label?: string): boolean {
    const cleanId = id.trim();
    if (!cleanId) return false;
    if (this.models.some((m) => m.id === cleanId)) return false;
    this.models.push({
      id: cleanId,
      label: (label || cleanId).trim(),
      enabled: true,
      status: 'standby',
    });
    this.persist();
    this.emit();
    return true;
  }

  removeModel(index: number): void {
    if (index < 0 || index >= this.models.length) return;
    this.models.splice(index, 1);
    this.persist();
    this.emit();
  }

  resetDefaults(): void {
    this.models = DEFAULT_MODEL_DEFINITIONS.map((m) => ({
      id: m.id,
      label: m.label,
      enabled: true,
      status: 'standby',
    }));
    this.persist();
    this.emit();
  }

  clearQuotaFlags(): void {
    for (const m of this.models) {
      if (m.status === 'exhausted' || m.status === 'unavailable' || m.status === 'active') {
        m.status = 'standby';
        delete m.lastError;
      }
    }
    this.emit();
  }

  private setActive(modelId: string): void {
    for (const m of this.models) {
      if (m.id === modelId) {
        m.status = 'active';
      } else if (m.status === 'active') {
        m.status = 'standby';
      }
    }
    this.emit();
  }

  private markStatus(modelId: string, status: 'exhausted' | 'unavailable', errorMsg: string): void {
    const item = this.models.find((m) => m.id === modelId);
    if (item) {
      item.status = status;
      item.lastError = errorMsg;
      this.emit();
    }
  }

  async generateOcr(params: GenerateOcrParams): Promise<GenerateOcrResult> {
    const {
      apiKey,
      prompt,
      base64Jpeg,
      signal,
      onLog,
      maxQuotaRounds = 3,
      backoffBaseMs = 10_000,
    } = params;

    if (!this.hasEnabledModels()) {
      throw new Error('No enabled Gemini models in fallback chain.');
    }

    for (let round = 0; round < maxQuotaRounds; round++) {
      if (signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }

      let candidates = this.models.filter(
        (m) => m.enabled && m.status !== 'exhausted' && m.status !== 'unavailable'
      );

      if (candidates.length === 0) {
        const anyRecoverable = this.models.some((m) => m.enabled && m.status === 'exhausted');
        if (!anyRecoverable) {
          throw new Error('All enabled Gemini models are quota-exhausted or unavailable.');
        }
        const waitMs = (round + 1) * backoffBaseMs;
        onLog?.(`      [!] All models quota-exhausted. Waiting ${Math.round(waitMs / 1000)}s before retrying chain...`);
        await sleepAbortable(waitMs, signal);
        for (const m of this.models) {
          if (m.status === 'exhausted') {
            m.status = 'standby';
            delete m.lastError;
          }
        }
        this.emit();
        candidates = this.models.filter(
          (m) => m.enabled && m.status !== 'exhausted' && m.status !== 'unavailable'
        );
      }

      for (let i = 0; i < candidates.length; i++) {
        if (signal?.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }
        const candidate = candidates[i];
        this.setActive(candidate.id);

        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
          candidate.id
        )}:generateContent?key=${encodeURIComponent(apiKey)}`;

        let resp: Response;
        try {
          resp = await this.fetchImpl(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal,
            body: JSON.stringify({
              contents: [
                {
                  parts: [
                    { text: prompt },
                    { inline_data: { mime_type: 'image/jpeg', data: base64Jpeg } },
                  ],
                },
              ],
              safetySettings: SAFETY_SETTINGS,
            }),
          });
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') throw err;
          throw err;
        }

        if (!resp.ok) {
          let errText = `HTTP ${resp.status}`;
          try {
            const errJson = (await resp.json()) as { error?: { message?: string } };
            if (errJson?.error?.message) errText = errJson.error.message;
          } catch {
            // ignore non-json error body
          }

          if (isAuthError(resp.status, errText)) {
            throw new AuthError(`API key error (${resp.status}): ${errText}`);
          }

          if (isQuotaError(resp.status, errText)) {
            this.markStatus(candidate.id, 'exhausted', errText);
            const nextModel = candidates[i + 1];
            if (nextModel) {
              onLog?.(
                `      [!] ${candidate.label} quota exhausted (${resp.status}). Downgrading to ${nextModel.label}...`
              );
            } else {
              onLog?.(`      [!] ${candidate.label} quota exhausted (${resp.status}).`);
            }
            continue;
          }

          if (isUnavailableError(resp.status, errText)) {
            this.markStatus(candidate.id, 'unavailable', errText);
            const nextModel = candidates[i + 1];
            if (nextModel) {
              onLog?.(
                `      [!] ${candidate.label} unavailable (${resp.status}). Falling back to ${nextModel.label}...`
              );
            }
            continue;
          }

          throw new Error(`Gemini API error (${resp.status}) on ${candidate.id}: ${errText}`);
        }

        const data = (await resp.json()) as {
          candidates?: Array<{
            finishReason?: string;
            content?: { parts?: Array<{ text?: string }> };
          }>;
        };

        const first = data?.candidates?.[0];
        const text = first?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
        const finishReason = first?.finishReason ?? '';

        if (!text.trim()) {
          const nextModel = candidates[i + 1];
          if (nextModel && finishReason.endsWith('RECITATION')) {
            onLog?.(
              `      [!] ${candidate.label} hit RECITATION. Trying lower model ${nextModel.label}...`
            );
            continue;
          }
          throw new EmptyResponseError(
            `Empty response from ${candidate.id} (finishReason=${finishReason || 'unknown'})`
          );
        }

        return { text, modelId: candidate.id };
      }
    }

    throw new Error('All enabled Gemini models failed after quota retries.');
  }
}
