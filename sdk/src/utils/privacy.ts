/**
 * Privacy utilities - Hashing and PII protection
 */

export class PrivacyModule {
  private salt: string;

  constructor(salt: string = "") {
    this.salt = salt;
  }

  /**
   * Hash a value using SHA-256
   */
  async hash(value: string): Promise<string> {
    if (!value) return "";

    const text = value + this.salt;

    // Use Web Crypto API if available (browser secure context / Node 18+).
    // Note: some test environments (e.g. jsdom) expose crypto.randomUUID but
    // not crypto.subtle; the pure-TS fallback below covers those.
    const cryptoApi: Crypto | undefined =
      typeof crypto !== "undefined"
        ? crypto
        : typeof globalThis !== "undefined"
          ? (globalThis as { crypto?: Crypto }).crypto
          : undefined;

    if (cryptoApi?.subtle) {
      try {
        const encoder =
          typeof TextEncoder !== "undefined"
            ? new TextEncoder()
            : PrivacyModule.createUtf8Encoder();
        const data = encoder.encode(text);
        const hashBuffer = await cryptoApi.subtle.digest("SHA-256", data);
        const hashArray = Array.from(new Uint8Array(hashBuffer));
        return hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");
      } catch (error) {
        // Fall through to the pure-TS implementation.
      }
    }

    return PrivacyModule.simpleSHA256(text);
  }

  /**
   * Pure TypeScript SHA-256 (FIPS 180-4) used when Web Crypto is
   * unavailable. Synchronous and dependency-free so the SDK keeps working
   * in jsdom/test runtimes and non-secure browser contexts.
   */
  private static simpleSHA256(message: string): string {
    const bytes = PrivacyModule.utf8Encode(message);

    const K = new Uint32Array([
      0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5,
      0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
      0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
      0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
      0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc,
      0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
      0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
      0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
      0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
      0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
      0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3,
      0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5,
      0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
      0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
      0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ]);

    const H = new Uint32Array([
      0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
      0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ]);

    // Pad: 0x80 then zeros then 64-bit big-endian bit length.
    const bitLength = bytes.length * 8;
    const paddedLength = ((bytes.length + 9 + 63) >> 6) << 6;
    const buffer = new Uint8Array(paddedLength);
    buffer.set(bytes);
    buffer[bytes.length] = 0x80;
    const view = new DataView(buffer.buffer);
    view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x100000000), false);
    view.setUint32(paddedLength - 4, bitLength >>> 0, false);

    const W = new Uint32Array(64);

    for (let offset = 0; offset < paddedLength; offset += 64) {
      for (let i = 0; i < 16; i++) {
        W[i] = view.getUint32(offset + i * 4, false);
      }
      for (let i = 16; i < 64; i++) {
        const x = W[i - 15];
        const y = W[i - 2];
        const s0 =
          ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
        const s1 =
          ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
        W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
      }

      let [a, b, c, d, e, f, g, h] = H;

      for (let i = 0; i < 64; i++) {
        const s1 =
          ((e >>> 6) | (e << 26)) ^
          ((e >>> 11) | (e << 21)) ^
          ((e >>> 25) | (e << 7));
        const choice = (e & f) ^ (~e & g);
        const temp1 = (h + s1 + choice + K[i] + W[i]) >>> 0;

        const s0 =
          ((a >>> 2) | (a << 30)) ^
          ((a >>> 13) | (a << 19)) ^
          ((a >>> 22) | (a << 10));
        const majority = (a & b) ^ (a & c) ^ (b & c);
        const temp2 = (s0 + majority) >>> 0;

        h = g;
        g = f;
        f = e;
        e = (d + temp1) >>> 0;
        d = c;
        c = b;
        b = a;
        a = (temp1 + temp2) >>> 0;
      }

      H[0] = (H[0] + a) >>> 0;
      H[1] = (H[1] + b) >>> 0;
      H[2] = (H[2] + c) >>> 0;
      H[3] = (H[3] + d) >>> 0;
      H[4] = (H[4] + e) >>> 0;
      H[5] = (H[5] + f) >>> 0;
      H[6] = (H[6] + g) >>> 0;
      H[7] = (H[7] + h) >>> 0;
    }

    return Array.from(H)
      .map((word) => word.toString(16).padStart(8, "0"))
      .join("");
  }

  /**
   * Minimal UTF-8 encoder used when the global TextEncoder is unavailable.
   */
  private static createUtf8Encoder(): TextEncoder {
    return {
      encode(input?: string): Uint8Array {
        return PrivacyModule.utf8Encode(input ?? "");
      },
      encoding: "utf-8",
    } as TextEncoder;
  }

  private static utf8Encode(message: string): Uint8Array {
    const output: number[] = [];
    for (let i = 0; i < message.length; i++) {
      let code = message.charCodeAt(i);
      if (code < 0x80) {
        output.push(code);
      } else if (code < 0x800) {
        output.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
      } else if (code >= 0xd800 && code <= 0xdbff) {
        const low = message.charCodeAt(++i);
        code = 0x10000 + ((code & 0x3ff) << 10) + (low & 0x3ff);
        output.push(
          0xf0 | (code >> 18),
          0x80 | ((code >> 12) & 0x3f),
          0x80 | ((code >> 6) & 0x3f),
          0x80 | (code & 0x3f),
        );
      } else {
        output.push(
          0xe0 | (code >> 12),
          0x80 | ((code >> 6) & 0x3f),
          0x80 | (code & 0x3f),
        );
      }
    }
    return new Uint8Array(output);
  }

  /**
   * Generate a unique viewer ID
   */
  async generateViewerId(): Promise<string> {
    // Try to get from localStorage first
    if (typeof localStorage !== "undefined") {
      let viewerId = localStorage.getItem("openqoe_viewer_id");
      if (viewerId) {
        return await this.hash(viewerId);
      }

      // Generate new viewer ID
      viewerId = this.generateUUID();
      try {
        localStorage.setItem("openqoe_viewer_id", viewerId);
      } catch (e) {
        // localStorage might be disabled
      }
      return await this.hash(viewerId);
    }

    // Fallback: generate temporary ID
    return await this.hash(this.generateUUID());
  }

  /**
   * Generate UUID v4
   */
  generateUUID(): string {
    if (typeof crypto !== "undefined" && crypto.randomUUID) {
      return crypto.randomUUID();
    }

    // Fallback UUID generation
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      const v = c === "x" ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }

  /**
   * Sanitize URL - remove query params and hash
   */
  static sanitizeUrl(url: string): string {
    try {
      const urlObj = new URL(url);
      return `${urlObj.protocol}//${urlObj.host}${urlObj.pathname}`;
    } catch (e) {
      return url;
    }
  }

  /**
   * Instance form of {@link PrivacyModule.sanitizeUrl}.
   */
  sanitizeUrl(url: string): string {
    return PrivacyModule.sanitizeUrl(url);
  }

  /**
   * Sanitize event data - remove potential PII
   */
  sanitizeEvent(event: any): any {
    const sanitized = { ...event };

    // Sanitize URLs
    if (sanitized.video?.source_url) {
      sanitized.video.source_url = PrivacyModule.sanitizeUrl(
        sanitized.video.source_url,
      );
    }

    // Remove potentially sensitive data from error context
    if (sanitized.data?.error_context) {
      const context = { ...sanitized.data.error_context };
      if (context.url) {
        context.url = PrivacyModule.sanitizeUrl(context.url);
      }
      // Remove raw error stack traces
      delete context.stack;
      sanitized.data.error_context = context;
    }

    return sanitized;
  }
}
