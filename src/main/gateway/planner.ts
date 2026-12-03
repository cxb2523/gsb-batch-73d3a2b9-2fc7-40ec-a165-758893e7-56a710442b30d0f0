// Decides the ordered list of upstream targets for one request (pure logic, unit-tested).
import type { ChainEntry, PrivacyClass, RateLimitHints, RoutingRule } from '@shared/types';

export interface TargetProfile {
  id: string;
  label: string;
  baseURL: string;
  privacyClass: PrivacyClass;
  rateLimitHints: RateLimitHints;
  injectUsage: boolean;
}

export interface Target {
  profile: TargetProfile;
  modelId: string;
  apiKey: string | null;
  ruleName?: string;
}

export interface PlanInput {
  chain: ChainEntry[];
  profiles: Map<string, TargetProfile>;
  keys: (providerId: string) => string | null;
  providerMode: 'cloud' | 'local';
  blockFreeCloud: boolean;
  /** Model requested by the agent: "agentbase-auto" or an explicit "<providerId>::<modelId>". */
  requestedModel: string | undefined;
  /** Optional smart-routing pick, placed first. */
  routed?: { entry: ChainEntry; ruleName: string } | null;
}

export interface Plan {
  targets: Target[];
  skipped: { entry: ChainEntry; reason: string }[];
}

export const AUTO_MODEL = 'agentbase-auto';
export const explicitModelId = (e: ChainEntry) => `${e.providerId}::${e.modelId}`;

export function parseExplicit(model: string | undefined): ChainEntry | null {
  if (!model) return null;
  const i = model.indexOf('::');
  if (i <= 0) return null;
  return { providerId: model.slice(0, i), modelId: model.slice(i + 2) };
}

export function plan(input: PlanInput): Plan {
  const skipped: Plan['skipped'] = [];
  let entries: { entry: ChainEntry; ruleName?: string }[] = input.chain.map((entry) => ({ entry }));

  const explicit = parseExplicit(input.requestedModel);
  if (explicit) {
    // Explicit pick first, then the rest of the chain as fallback.
    entries = [
      { entry: explicit },
      ...entries.filter((e) => !(e.entry.providerId === explicit.providerId && e.entry.modelId === explicit.modelId)),
    ];
  } else if (input.routed) {
    const r = input.routed;
    entries = [
      { entry: r.entry, ruleName: r.ruleName },
      ...entries.filter((e) => !(e.entry.providerId === r.entry.providerId && e.entry.modelId === r.entry.modelId)),
    ];
  }

  const targets: Target[] = [];
  for (const { entry, ruleName } of entries) {
    const profile = input.profiles.get(entry.providerId);
    if (!profile) {
      skipped.push({ entry, reason: 'provider profile not found' });
      continue;
    }
    if (input.providerMode === 'local' && profile.privacyClass !== 'local') {
      skipped.push({ entry, reason: 'workspace is set to local providers only' });
      continue;
    }
    // A free-cloud profile is a free tier as a whole (reclassify it as paid-cloud if you pay for it).
    if (input.blockFreeCloud && profile.privacyClass === 'free-cloud') {
      skipped.push({ entry, reason: 'free cloud providers are blocked for this project' });
      continue;
    }
    targets.push({
      profile,
      modelId: entry.modelId,
      apiKey: input.keys(profile.id),
      ...(ruleName ? { ruleName } : {}),
    });
  }
  return { targets, skipped };
}

/** Routing rules: first enabled rule whose match applies to the request wins. */
export function pickRoute(rules: RoutingRule[], body: unknown): { entry: ChainEntry; ruleName: string } | null {
  const info = describeRequest(body);
  for (const r of rules) {
    if (!r.enabled) continue;
    const m = r.match;
    if (m.kind && m.kind !== 'any' && m.kind !== info.kind) continue;
    if (m.hasToolResults !== undefined && m.hasToolResults !== info.hasToolResults) continue;
    if (m.minPromptChars !== undefined && info.promptChars < m.minPromptChars) continue;
    if (m.textPattern) {
      let re: RegExp;
      try {
        re = new RegExp(m.textPattern, 'i');
      } catch {
        continue;
      }
      if (!re.test(info.lastUserText)) continue;
    }
    return { entry: { providerId: r.providerId, modelId: r.modelId }, ruleName: r.name };
  }
  return null;
}

const PLANNING_HINTS =
  /\b(plan|design|architect|approach|strategy|investigate|analy[sz]e|why|explain|review|trade-?offs?|break (it|this) down|figure out)\b/i;

/**
 * Classify a chat request: "execution" when the agent is in its tool loop (last message is a
 * tool result) or the user text is a routine edit; "planning" for open-ended reasoning asks.
 */
export function describeRequest(body: unknown): {
  kind: 'planning' | 'execution';
  hasToolResults: boolean;
  lastUserText: string;
  promptChars: number;
} {
  const messages = Array.isArray((body as { messages?: unknown })?.messages)
    ? (body as { messages: { role?: string; content?: unknown }[] }).messages
    : [];
  const text = (c: unknown): string =>
    typeof c === 'string'
      ? c
      : Array.isArray(c)
        ? c
            .map((p) =>
              typeof p === 'string'
                ? p
                : typeof (p as { text?: unknown })?.text === 'string'
                  ? (p as { text: string }).text
                  : '',
            )
            .join(' ')
        : '';
  const last = messages[messages.length - 1];
  const hasToolResults = last?.role === 'tool' || messages.slice(-3).some((m) => m.role === 'tool');
  const lastUser = [...messages].reverse().find((m) => m.role === 'user');
  const lastUserText = text(lastUser?.content).slice(0, 20_000);
  const promptChars = messages.reduce((n, m) => n + text(m.content).length, 0);
  const kind = last?.role === 'tool' ? 'execution' : PLANNING_HINTS.test(lastUserText) ? 'planning' : 'execution';
  return { kind, hasToolResults, lastUserText, promptChars };
}
