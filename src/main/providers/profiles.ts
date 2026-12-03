import { randomUUID } from 'node:crypto';
import type { ChainEntry, ModelInfo, PrivacyClass, ProviderProfile, RateLimitHints, RoutingRule } from '@shared/types';
import type { DB } from '../db/connection';
import { BUILTIN_PROFILES } from './builtins';
import { hasApiKey } from './secrets';

interface ProfileRow {
  id: string;
  label: string;
  kind: 'openai-compatible';
  base_url: string;
  models_url: string | null;
  privacy_class: PrivacyClass;
  rate_limit_json: string;
  inject_usage: number;
  builtin: number;
  help: string | null;
}

function json<T>(s: string, f: T): T {
  try {
    return JSON.parse(s) as T;
  } catch {
    return f;
  }
}

export class Providers {
  constructor(private db: DB) {}

  /** Insert built-in profiles that do not exist yet (user edits are never overwritten). */
  seedBuiltins(): void {
    const stmt = this.db.prepare(
      `INSERT OR IGNORE INTO provider_profiles (id,label,base_url,models_url,privacy_class,rate_limit_json,inject_usage,builtin,help,sort_order,created_at)
       VALUES (?,?,?,?,?,?,?,1,?,?,?)`,
    );
    BUILTIN_PROFILES.forEach((p, i) =>
      stmt.run(
        p.id,
        p.label,
        p.baseURL,
        p.modelsURL,
        p.privacyClass,
        JSON.stringify(p.rateLimitHints),
        p.injectUsage ? 1 : 0,
        p.help,
        i,
        Date.now(),
      ),
    );
  }

  private map(r: ProfileRow): ProviderProfile {
    return {
      id: r.id,
      label: r.label,
      kind: r.kind,
      baseURL: r.base_url,
      modelsURL: r.models_url,
      privacyClass: r.privacy_class,
      rateLimitHints: json<RateLimitHints>(r.rate_limit_json, {}),
      injectUsage: !!r.inject_usage,
      builtin: !!r.builtin,
      help: r.help,
      hasKey: hasApiKey(this.db, r.id),
    };
  }

  list(): ProviderProfile[] {
    return (
      this.db.prepare('SELECT * FROM provider_profiles ORDER BY sort_order, created_at').all() as ProfileRow[]
    ).map((r) => this.map(r));
  }

  get(id: string): ProviderProfile | undefined {
    const r = this.db.prepare('SELECT * FROM provider_profiles WHERE id = ?').get(id) as ProfileRow | undefined;
    return r && this.map(r);
  }

  upsert(p: {
    id?: string;
    label: string;
    baseURL: string;
    modelsURL?: string | null;
    privacyClass: PrivacyClass;
    rateLimitHints?: RateLimitHints;
    injectUsage?: boolean;
  }): ProviderProfile {
    const id = p.id ?? randomUUID();
    const existing = this.get(id);
    if (existing) {
      this.db
        .prepare(
          'UPDATE provider_profiles SET label=?, base_url=?, models_url=?, privacy_class=?, rate_limit_json=?, inject_usage=? WHERE id=?',
        )
        .run(
          p.label,
          p.baseURL,
          p.modelsURL ?? null,
          p.privacyClass,
          JSON.stringify(p.rateLimitHints ?? {}),
          (p.injectUsage ?? existing.injectUsage) ? 1 : 0,
          id,
        );
    } else {
      this.db
        .prepare(
          `INSERT INTO provider_profiles (id,label,base_url,models_url,privacy_class,rate_limit_json,inject_usage,builtin,sort_order,created_at)
           VALUES (?,?,?,?,?,?,?,0,1000,?)`,
        )
        .run(
          id,
          p.label,
          p.baseURL,
          p.modelsURL ?? null,
          p.privacyClass,
          JSON.stringify(p.rateLimitHints ?? {}),
          (p.injectUsage ?? true) ? 1 : 0,
          Date.now(),
        );
    }
    return this.get(id)!;
  }

  remove(id: string): void {
    this.db.prepare('DELETE FROM provider_profiles WHERE id = ?').run(id);
  }

  // ---- models
  models(providerId?: string): ModelInfo[] {
    const rows = (
      providerId
        ? this.db.prepare('SELECT * FROM models WHERE provider_id = ? ORDER BY pinned DESC, model_id').all(providerId)
        : this.db.prepare('SELECT * FROM models ORDER BY provider_id, pinned DESC, model_id').all()
    ) as {
      provider_id: string;
      model_id: string;
      display_name: string | null;
      is_free: number;
      free_override: number | null;
      pinned: number;
      context_length: number | null;
      fetched_at: number;
    }[];
    return rows.map((r) => ({
      providerId: r.provider_id,
      modelId: r.model_id,
      displayName: r.display_name,
      isFree: r.free_override === null ? !!r.is_free : !!r.free_override,
      pinned: !!r.pinned,
      contextLength: r.context_length,
      fetchedAt: r.fetched_at,
    }));
  }

  replaceModels(
    providerId: string,
    list: { id: string; name?: string | null; free: boolean; context?: number | null }[],
  ): void {
    const now = Date.now();
    const upsert = this.db.prepare(
      `INSERT INTO models (provider_id, model_id, display_name, is_free, context_length, fetched_at) VALUES (?,?,?,?,?,?)
       ON CONFLICT(provider_id, model_id) DO UPDATE SET display_name=excluded.display_name, is_free=excluded.is_free,
         context_length=excluded.context_length, fetched_at=excluded.fetched_at`,
    );
    this.db.transaction(() => {
      for (const m of list) upsert.run(providerId, m.id, m.name ?? null, m.free ? 1 : 0, m.context ?? null, now);
      // Drop models that disappeared, unless the user pinned them.
      this.db
        .prepare('DELETE FROM models WHERE provider_id = ? AND fetched_at < ? AND pinned = 0')
        .run(providerId, now);
    })();
  }

  setModelFlags(providerId: string, modelId: string, flags: { pinned?: boolean; free?: boolean | null }): void {
    this.db
      .prepare('INSERT OR IGNORE INTO models (provider_id, model_id, fetched_at) VALUES (?,?,?)')
      .run(providerId, modelId, Date.now());
    if (flags.pinned !== undefined)
      this.db
        .prepare('UPDATE models SET pinned = ? WHERE provider_id = ? AND model_id = ?')
        .run(flags.pinned ? 1 : 0, providerId, modelId);
    if (flags.free !== undefined)
      this.db
        .prepare('UPDATE models SET free_override = ? WHERE provider_id = ? AND model_id = ?')
        .run(flags.free === null ? null : flags.free ? 1 : 0, providerId, modelId);
  }

  isFree(providerId: string, modelId: string): boolean {
    return this.models(providerId).some((m) => m.modelId === modelId && m.isFree);
  }

  // ---- fallback chain
  chain(workspaceId: string): ChainEntry[] {
    return (
      this.db
        .prepare('SELECT provider_id, model_id FROM fallback_entries WHERE workspace_id = ? ORDER BY position')
        .all(workspaceId) as { provider_id: string; model_id: string }[]
    ).map((r) => ({ providerId: r.provider_id, modelId: r.model_id }));
  }

  setChain(workspaceId: string, entries: ChainEntry[]): void {
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM fallback_entries WHERE workspace_id = ?').run(workspaceId);
      const ins = this.db.prepare(
        'INSERT INTO fallback_entries (workspace_id, position, provider_id, model_id) VALUES (?,?,?,?)',
      );
      entries.forEach((e, i) => ins.run(workspaceId, i, e.providerId, e.modelId));
    })();
  }

  // ---- routing rules (used by smart routing)
  rules(workspaceId: string): RoutingRule[] {
    return (
      this.db.prepare('SELECT * FROM routing_rules WHERE workspace_id = ? ORDER BY position').all(workspaceId) as {
        id: string;
        name: string;
        match_json: string;
        provider_id: string;
        model_id: string;
        enabled: number;
      }[]
    ).map((r) => ({
      id: r.id,
      name: r.name,
      match: json(r.match_json, {}),
      providerId: r.provider_id,
      modelId: r.model_id,
      enabled: !!r.enabled,
    }));
  }

  setRules(workspaceId: string, rules: Omit<RoutingRule, 'id'>[]): void {
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM routing_rules WHERE workspace_id = ?').run(workspaceId);
      const ins = this.db.prepare(
        'INSERT INTO routing_rules (id, workspace_id, position, name, match_json, provider_id, model_id, enabled) VALUES (?,?,?,?,?,?,?,?)',
      );
      rules.forEach((r, i) =>
        ins.run(
          randomUUID(),
          workspaceId,
          i,
          r.name,
          JSON.stringify(r.match),
          r.providerId,
          r.modelId,
          r.enabled ? 1 : 0,
        ),
      );
    })();
  }
}
