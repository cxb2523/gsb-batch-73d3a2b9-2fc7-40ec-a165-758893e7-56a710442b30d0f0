// Incremental tap on an OpenAI-style SSE stream. Bytes are passed through untouched; this only
// observes `data:` lines to pick up token usage when the provider reports it.
export interface Usage {
  promptTokens: number | null;
  completionTokens: number | null;
}

export class SseUsageTap {
  private buf = '';
  private decoder = new TextDecoder();
  usage: Usage = { promptTokens: null, completionTokens: null };
  sawDone = false;
  chunks = 0;

  push(bytes: Uint8Array): void {
    this.buf += this.decoder.decode(bytes, { stream: true });
    let nl: number;
    while ((nl = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, nl).replace(/\r$/, '');
      this.buf = this.buf.slice(nl + 1);
      this.line(line);
    }
    if (this.buf.length > 1_000_000) this.buf = ''; // pathological line, stop buffering
  }

  end(): void {
    if (this.buf) this.line(this.buf);
    this.buf = '';
  }

  private line(line: string): void {
    if (!line.startsWith('data:')) return;
    const payload = line.slice(5).trim();
    if (!payload) return;
    if (payload === '[DONE]') {
      this.sawDone = true;
      return;
    }
    this.chunks++;
    try {
      const obj = JSON.parse(payload) as { usage?: Record<string, unknown> };
      if (obj.usage) Object.assign(this.usage, readUsage(obj.usage));
    } catch {
      /* not JSON: ignore */
    }
  }
}

export function readUsage(u: Record<string, unknown> | undefined | null): Usage {
  if (!u) return { promptTokens: null, completionTokens: null };
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  return {
    promptTokens: num(u.prompt_tokens) ?? num(u.input_tokens),
    completionTokens: num(u.completion_tokens) ?? num(u.output_tokens),
  };
}
