// Built-in provider profiles. Base URLs verified on 2026-11-30 (official docs and a live
// request to each models endpoint). Every value is editable in Settings → Providers, because
// providers change URLs and free tiers without notice.
import type { PrivacyClass, RateLimitHints } from '@shared/types';

export interface BuiltinProfile {
  id: string;
  label: string;
  baseURL: string;
  modelsURL: string | null;
  privacyClass: PrivacyClass;
  rateLimitHints: RateLimitHints;
  injectUsage: boolean;
  help: string;
}

export const BUILTIN_PROFILES: BuiltinProfile[] = [
  {
    id: 'opencode',
    label: 'OpenCode (console models)',
    // https://opencode.ai/docs/console/api/inference: OpenAI-compatible endpoint under /inference/openai/v1.
    baseURL: 'https://opencode.ai/inference/openai/v1',
    modelsURL: 'https://opencode.ai/inference/openai/v1/models',
    privacyClass: 'free-cloud',
    rateLimitHints: {},
    injectUsage: true,
    help:
      'Create a key at https://opencode.ai/console (Account → API keys). Note: OpenCode documents that its FREE ' +
      'models only answer requests made from inside OpenCode, so through the AgentBase gateway they return HTTP 403. ' +
      'To use OpenCode free models, set the workspace to "Direct" mode. Paid console models work through the gateway. ' +
      'This profile was formerly called "OpenCode Zen" (older URL forms such as /zen/v1 are undocumented).',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    baseURL: 'https://openrouter.ai/api/v1',
    modelsURL: 'https://openrouter.ai/api/v1/models',
    privacyClass: 'free-cloud',
    rateLimitHints: {},
    injectUsage: true,
    help: 'Create a key at https://openrouter.ai/keys. Models whose id ends in ":free" cost nothing but have low, changing rate limits.',
  },
  {
    id: 'google',
    label: 'Google AI Studio',
    // Per Google's OpenAI-compatibility docs; the models list needs a key (verify with "Test connection").
    baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai',
    modelsURL: 'https://generativelanguage.googleapis.com/v1beta/openai/models',
    privacyClass: 'free-cloud',
    rateLimitHints: {},
    injectUsage: false,
    help: 'Create a key at https://aistudio.google.com/apikey. The free tier may use prompts to improve Google products.',
  },
  {
    id: 'nvidia',
    label: 'NVIDIA NIM',
    baseURL: 'https://integrate.api.nvidia.com/v1',
    modelsURL: 'https://integrate.api.nvidia.com/v1/models',
    privacyClass: 'free-cloud',
    rateLimitHints: {},
    injectUsage: true,
    help: 'Create a key at https://build.nvidia.com. Free trial credits and rate limits apply.',
  },
  {
    id: 'mistral',
    label: 'Mistral',
    baseURL: 'https://api.mistral.ai/v1',
    modelsURL: 'https://api.mistral.ai/v1/models',
    privacyClass: 'free-cloud',
    rateLimitHints: {},
    injectUsage: false,
    help: 'Create a key at https://console.mistral.ai. The free "Experiment" plan may use data for training.',
  },
  {
    id: 'ollama',
    label: 'Ollama (local)',
    baseURL: 'http://127.0.0.1:11434/v1',
    modelsURL: 'http://127.0.0.1:11434/v1/models',
    privacyClass: 'local',
    rateLimitHints: {},
    injectUsage: true,
    help: 'Runs on your machine. Install from https://ollama.com and pull a model (e.g. "ollama pull qwen2.5-coder").',
  },
  {
    id: 'lmstudio',
    label: 'LM Studio (local)',
    baseURL: 'http://127.0.0.1:1234/v1',
    modelsURL: 'http://127.0.0.1:1234/v1/models',
    privacyClass: 'local',
    rateLimitHints: {},
    injectUsage: true,
    help: 'Start the local server in LM Studio (Developer tab). Default port 1234.',
  },
  {
    id: 'llamacpp',
    label: 'llama.cpp server (local)',
    baseURL: 'http://127.0.0.1:8080/v1',
    modelsURL: 'http://127.0.0.1:8080/v1/models',
    privacyClass: 'local',
    rateLimitHints: {},
    injectUsage: true,
    help: 'Run "llama-server -m model.gguf". Default port 8080.',
  },
];
