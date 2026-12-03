/**
 * OpenQoE SDK - Public API
 */

// Main SDK class
export { OpenQoE } from './OpenQoE';

// Core pipeline modules (exported for advanced wiring and testing)
export { BatchManager } from './core/BatchManager';
export type {
  BatchManagerOptions,
  AsyncFlushCallback,
  SyncFlushCallback,
  EventAttributionProvider,
} from './core/BatchManager';
export { QueueManager } from './core/QueueManager';
export type { QueuedBatch } from './core/QueueManager';
export { Transport } from './core/Transport';
export { SessionManager } from './core/SessionManager';
export { EventCollector } from './core/EventCollector';
export { RetryManager } from './core/RetryManager';
export type { RetryConfig } from './core/RetryManager';

// Types
export type {
  OpenQoEConfig,
  RetryConfigOptions,
  VideoMetadata,
  PlayerType,
  BaseEvent,
  PlayerAdapter,
  PlayerInfo,
  DeviceInfo,
  OSInfo,
  BrowserInfo,
  NetworkInfo,
  PlayerState,
  Resolution,
  CMCDData,
  PlayerError,
  Environment
} from './types';

// Adapters (exported for advanced usage)
export { HTML5Adapter } from './adapters/HTML5Adapter';
export { VideoJsAdapter } from './adapters/VideoJsAdapter';
export { HlsJsAdapter } from './adapters/HlsJsAdapter';
export { DashJsAdapter } from './adapters/DashJsAdapter';
export { ShakaAdapter } from './adapters/ShakaAdapter';
