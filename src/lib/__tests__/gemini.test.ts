import { describe, it, expect, vi } from 'vitest';
import {
  AuthError,
  DEFAULT_MODEL_DEFINITIONS,
  EmptyResponseError,
  ModelFallbackManager,
  type GeminiModelEntry,
} from '../gemini';

function makeDefaultEntries(): GeminiModelEntry[] {
  return DEFAULT_MODEL_DEFINITIONS.map((m) => ({
    id: m.id,
    label: m.label,
    enabled: true,
    status: 'standby',
  }));
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('ModelFallbackManager', () => {
  it('uses the highest enabled model first when healthy', async () => {
    const calledUrls: string[] = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      calledUrls.push(String(input));
      return jsonResponse({
        candidates: [{ content: { parts: [{ text: '# Page 1' }] } }],
      });
    });

    const mgr = new ModelFallbackManager(makeDefaultEntries(), mockFetch as unknown as typeof fetch);
    const res = await mgr.generateOcr({
      apiKey: 'test-key',
      prompt: 'extract',
      base64Jpeg: 'abc',
      backoffBaseMs: 1,
    });

    expect(res.modelId).toBe('gemini-4-hydrogen');
    expect(res.text).toBe('# Page 1');
    expect(calledUrls[0]).toContain('gemini-4-hydrogen:generateContent');
  });

  it('automatically downgrades on 429 quota error and skips exhausted models on subsequent calls', async () => {
    const calledModels: string[] = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const match = url.match(/models\/([^:]+):generateContent/);
      const modelId = match?.[1] ?? '';
      calledModels.push(modelId);

      if (modelId === 'gemini-4-hydrogen' || modelId === 'gemini-3.8-flash') {
        return jsonResponse({ error: { message: 'Quota exceeded (429)' } }, 429);
      }
      return jsonResponse({
        candidates: [{ content: { parts: [{ text: 'Extracted text' }] } }],
      });
    });

    const mgr = new ModelFallbackManager(makeDefaultEntries(), mockFetch as unknown as typeof fetch);
    const logs: string[] = [];

    const first = await mgr.generateOcr({
      apiKey: 'test-key',
      prompt: 'extract',
      base64Jpeg: 'abc',
      onLog: (m) => logs.push(m),
      backoffBaseMs: 1,
    });

    expect(first.modelId).toBe('gemini-3.6-flash');
    expect(calledModels).toEqual([
      'gemini-4-hydrogen',
      'gemini-3.8-flash',
      'gemini-3.6-flash',
    ]);
    expect(logs.some((l) => l.includes('Downgrading to Gemini 3.8 Flash'))).toBe(true);

    // Second call should go directly to gemini-3.6-flash without retrying exhausted models
    calledModels.length = 0;
    const second = await mgr.generateOcr({
      apiKey: 'test-key',
      prompt: 'extract',
      base64Jpeg: 'def',
      backoffBaseMs: 1,
    });
    expect(second.modelId).toBe('gemini-3.6-flash');
    expect(calledModels).toEqual(['gemini-3.6-flash']);
  });

  it('recovers after all models hit 429 once quota resets on next round', async () => {
    let callCount = 0;
    const mockFetch = vi.fn(async () => {
      callCount++;
      // First 4 calls exhaust all 4 models; 5th call succeeds
      if (callCount <= 4) {
        return jsonResponse({ error: { message: 'RESOURCE_EXHAUSTED' } }, 429);
      }
      return jsonResponse({
        candidates: [{ content: { parts: [{ text: 'Recovered' }] } }],
      });
    });

    const mgr = new ModelFallbackManager(makeDefaultEntries(), mockFetch as unknown as typeof fetch);
    const res = await mgr.generateOcr({
      apiKey: 'test-key',
      prompt: 'extract',
      base64Jpeg: 'abc',
      backoffBaseMs: 5,
      maxQuotaRounds: 2,
    });

    expect(res.text).toBe('Recovered');
    expect(callCount).toBe(5);
  });

  it('throws AuthError immediately on invalid API key without falling back', async () => {
    const mockFetch = vi.fn(async () =>
      jsonResponse({ error: { message: 'API_KEY_INVALID' } }, 400)
    );

    const mgr = new ModelFallbackManager(makeDefaultEntries(), mockFetch as unknown as typeof fetch);
    await expect(
      mgr.generateOcr({
        apiKey: 'bad-key',
        prompt: 'extract',
        base64Jpeg: 'abc',
        backoffBaseMs: 1,
      })
    ).rejects.toBeInstanceOf(AuthError);

    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('falls back on RECITATION and throws EmptyResponseError if all models return empty', async () => {
    const mockFetch = vi.fn(async () =>
      jsonResponse({
        candidates: [{ finishReason: 'RECITATION', content: { parts: [] } }],
      })
    );

    const mgr = new ModelFallbackManager(makeDefaultEntries(), mockFetch as unknown as typeof fetch);
    await expect(
      mgr.generateOcr({
        apiKey: 'test-key',
        prompt: 'extract',
        base64Jpeg: 'abc',
        backoffBaseMs: 1,
      })
    ).rejects.toBeInstanceOf(EmptyResponseError);
  });
});
