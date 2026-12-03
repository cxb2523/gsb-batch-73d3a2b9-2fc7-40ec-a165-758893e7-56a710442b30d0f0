// Shared between main and renderer: spotting malformed tool calls and suggesting a better
// model when the current one keeps producing them.
import type { ChatMessage, ChatModelOption, ChatModelRef, ChatPart } from './types';

/** A tool error caused by the model sending a call that does not match the tool's schema. */
const MALFORMED =
  /invalid arguments|schemaerror|invalid input|missing (required )?(key|param|argument)|unknown tool|is not a valid tool|failed to parse/i;

export function isMalformedToolCall(p: ChatPart): boolean {
  return p.type === 'tool' && p.tool?.status === 'error' && MALFORMED.test(p.tool.error ?? '');
}

/** Malformed tool calls made by `model` since the last user message. */
export function malformedThisTurn(messages: ChatMessage[], model: ChatModelRef | null): number {
  let n = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role === 'user') break;
    if (model && (m.providerId !== model.providerID || m.modelId !== model.modelID)) continue;
    n += m.parts.filter(isMalformedToolCall).length;
  }
  return n;
}

const rank = (m: ChatModelOption): number => (m.toolHealth === 'good' ? 0 : m.toolHealth === 'bad' ? 2 : 1);

/** Sort order for the picker: proven tool use first, then speed, unmeasured last. */
export function compareModels(a: ChatModelOption, b: ChatModelOption): number {
  return rank(a) - rank(b) || (a.speedMs ?? Infinity) - (b.speedMs ?? Infinity);
}

/** The model to offer instead of `current`: a free one with working tool calls, fastest first. */
export function suggestModel(models: ChatModelOption[], current: ChatModelRef | null): ChatModelOption | undefined {
  return models
    .filter((m) => m.free && m.toolHealth !== 'bad')
    .filter((m) => !current || m.providerId !== current.providerID || m.id !== current.modelID)
    .sort(compareModels)[0];
}
