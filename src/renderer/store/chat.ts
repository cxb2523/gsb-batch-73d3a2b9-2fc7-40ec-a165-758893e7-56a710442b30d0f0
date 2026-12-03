// Native chat state per session, kept in sync with the main-process engine via events.
import { create } from 'zustand';
import type { ChatEvent, ChatMessage, ChatState } from '@shared/types';
import { hasBridge, invoke, on } from '@/lib/ipc';

interface ChatStore {
  chats: Record<string, ChatState>;
  load: (sessionId: string) => Promise<void>;
}

function reduce(state: ChatState, e: ChatEvent): ChatState {
  switch (e.type) {
    case 'snapshot':
      return e.state;
    case 'message': {
      const i = state.messages.findIndex((m) => m.id === e.message.id);
      const messages = [...state.messages];
      if (i >= 0) messages[i] = { ...messages[i]!, ...e.message };
      else messages.push({ ...e.message, parts: [] });
      messages.sort((a, b) => a.createdAt - b.createdAt);
      return { ...state, messages };
    }
    case 'part': {
      const messages = [...state.messages];
      let i = messages.findIndex((m) => m.id === e.part.messageId);
      if (i < 0) {
        messages.push({ id: e.part.messageId, role: 'assistant', createdAt: Date.now(), parts: [] });
        i = messages.length - 1;
      }
      const m: ChatMessage = { ...messages[i]!, parts: [...messages[i]!.parts] };
      const j = m.parts.findIndex((p) => p.id === e.part.id);
      if (j >= 0) m.parts[j] = e.part;
      else m.parts.push(e.part);
      messages[i] = m;
      return { ...state, messages };
    }
    case 'delta': {
      if (e.field !== 'text') return state;
      const i = state.messages.findIndex((m) => m.id === e.messageId);
      if (i < 0) return state;
      const m = state.messages[i]!;
      const j = m.parts.findIndex((p) => p.id === e.partId);
      if (j < 0) return state;
      const parts = [...m.parts];
      parts[j] = { ...parts[j]!, text: (parts[j]!.text ?? '') + e.delta };
      const messages = [...state.messages];
      messages[i] = { ...m, parts };
      return { ...state, messages };
    }
    case 'busy':
      return { ...state, busy: e.busy, retry: e.retry };
    case 'permissions':
      return { ...state, permissions: e.permissions };
    case 'questions':
      return { ...state, questions: e.questions };
    case 'error':
      return { ...state, error: e.message };
    case 'selection':
      return { ...state, model: e.model, agent: e.agent };
  }
}

let subscribed = false;

export const useChat = create<ChatStore>((set) => ({
  chats: {},
  load: async (sessionId) => {
    if (!hasBridge) return;
    if (!subscribed) {
      subscribed = true;
      on('chat:event', ({ sessionId: id, event }) =>
        set((s) => {
          const cur = s.chats[id];
          if (!cur && event.type !== 'snapshot') return s;
          return { chats: { ...s.chats, [id]: cur ? reduce(cur, event) : (event as { state: ChatState }).state } };
        }),
      );
    }
    const snap = await invoke('chat:snapshot', { id: sessionId });
    if (snap) set((s) => ({ chats: { ...s.chats, [sessionId]: snap } }));
  },
}));
