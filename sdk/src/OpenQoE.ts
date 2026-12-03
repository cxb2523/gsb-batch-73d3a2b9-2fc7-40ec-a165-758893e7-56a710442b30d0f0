/**
 * OpenQoE - Main SDK class
 */
import { OpenQoEConfig, VideoMetadata, PlayerType } from "./types";
import { Logger } from "./utils/logger";
import { PrivacyModule } from "./utils/privacy";
import { DeviceDetector } from "./utils/device";
import { SessionManager } from "./core/SessionManager";
import { BatchManager } from "./core/BatchManager";
import { QueueManager } from "./core/QueueManager";
import { RetryManager } from "./core/RetryManager";
import { Transport } from "./core/Transport";
import { EventCollector } from "./core/EventCollector";
import { PlayerAdapter } from "./types";

// Import adapters
import { HTML5Adapter } from "./adapters/HTML5Adapter";
import { VideoJsAdapter } from "./adapters/VideoJsAdapter";
import { HlsJsAdapter } from "./adapters/HlsJsAdapter";
import { DashJsAdapter } from "./adapters/DashJsAdapter";
import { ShakaAdapter } from "./adapters/ShakaAdapter";

// Internal config type with defaults applied
type InternalConfig = Required<
  Omit<OpenQoEConfig, "appName" | "appVersion" | "retryConfig">
> & {
  appName?: string;
  appVersion?: string;
  retryConfig: OpenQoEConfig["retryConfig"];
};

export class OpenQoE {
  private config: InternalConfig;
  private logger: Logger;
  private privacy: PrivacyModule;
  private deviceDetector: DeviceDetector;
  private sessionManager: SessionManager;
  private batchManager: BatchManager;
  private queueManager: QueueManager;
  private retryManager: RetryManager;
  private transport: Transport;
  private eventCollector: EventCollector;
  private currentAdapter: PlayerAdapter | null = null;
  private samplingRate: number;

  /** Lifecycle guards so endSession/destroy close out exactly once. */
  private endSessionCalled = false;
  private endSessionCloseOut: Promise<void> | null = null;
  private destroyed = false;
  private destroyPromise: Promise<void> | null = null;

  constructor(config: OpenQoEConfig) {
    // Validate required config
    if (!config.orgId || !config.playerId || !config.endpointUrl) {
      throw new Error("OpenQoE: orgId, playerId, and endpointUrl are required");
    }

    // Set defaults
    this.config = {
      orgId: config.orgId,
      playerId: config.playerId,
      endpointUrl: config.endpointUrl,
      env: config.env || "prod",
      appName: config.appName,
      appVersion: config.appVersion,
      samplingRate: config.samplingRate ?? 1.0,
      enablePII: config.enablePII || false,
      hashSalt: config.hashSalt || config.orgId, // Use orgId as default salt
      batchSize: config.batchSize || 10,
      batchInterval: config.batchInterval || 5000,
      maxQueueSize: config.maxQueueSize || 100,
      retryConfig: config.retryConfig ?? {},
      debug: config.debug || false,
      logLevel: config.logLevel || "warn",
    };

    this.samplingRate = this.config.samplingRate;

    // Initialize logger
    this.logger = new Logger(this.config.debug, this.config.logLevel);
    this.logger.info("OpenQoE SDK initialized", {
      version: "1.0.0",
      orgId: this.config.orgId,
      playerId: this.config.playerId,
      env: this.config.env,
    });

    // Initialize utilities
    this.privacy = new PrivacyModule(this.config.hashSalt);
    this.deviceDetector = new DeviceDetector();

    // Initialize core modules
    this.sessionManager = new SessionManager(this.privacy);
    this.queueManager = new QueueManager(
      this.config.maxQueueSize,
      true,
      this.logger,
    );
    this.retryManager = new RetryManager(this.logger, this.config.retryConfig);
    this.transport = new Transport(
      this.config.endpointUrl,
      this.retryManager,
      this.queueManager,
      this.logger,
    );

    // Initialize batch manager with flush callback.
    //
    // Attribution is pinned at ingestion via the SessionManager provider, and
    // a flush callback failure is routed into the durable offline queue so
    // events are never silently dropped.
    this.batchManager = new BatchManager(
      this.config.batchSize,
      this.config.batchInterval,
      async (events) => await this.transport.send(events),
      (events) => this.transport.sendSync(events),
      this.logger,
      {
        attribution: this.sessionManager,
        onFlushError: (events) => {
          this.logger.warn(
            `Batch flush failed; enqueueing ${events.length} events to offline queue`,
          );
          this.queueManager.enqueue(events);
          void this.transport.processQueue();
        },
      },
    );

    // Initialize event collector
    this.eventCollector = new EventCollector(
      this.config.orgId,
      this.config.playerId,
      this.sessionManager,
      this.privacy,
      this.deviceDetector,
      this.logger,
      this.config.env,
      this.config.appName,
      this.config.appVersion,
    );

    // Start session
    const sessionId = this.sessionManager.startSession();
    this.logger.info("New session started:", sessionId);
  }

  /**
   * Attach player
   *
   * Switching from a previously attached player detaches the old adapter and
   * opens a new view (new view_id, same session_id). Events already batched
   * under the previous view keep their pinned identifiers.
   */
  attachPlayer(
    playerType: PlayerType,
    playerInstance: any,
    metadata?: VideoMetadata,
  ): void {
    if (this.destroyed) {
      throw new Error("OpenQoE: cannot attach a player after destroy()");
    }

    this.logger.info(`Attaching ${playerType} player`);

    // Apply sampling
    if (!this.shouldSample()) {
      this.logger.info(
        `Skipping tracking due to sampling rate (${this.samplingRate})`,
      );
      return;
    }

    // Detach existing adapter
    if (this.currentAdapter) {
      this.currentAdapter.detach();
      this.currentAdapter = null;
    }

    // A new player / playback surface is a new view within the current
    // session. Existing batch events were pinned at ingestion and are
    // unaffected by this rotation.
    if (this.sessionManager.getSessionId()) {
      this.sessionManager.startView();
    }

    // Set video metadata
    if (metadata) {
      this.eventCollector.setVideoMetadata(metadata);
    }

    // Create appropriate adapter
    switch (playerType) {
      case "html5":
        this.currentAdapter = new HTML5Adapter(
          this.eventCollector,
          this.batchManager,
          this.logger,
        );
        break;
      case "hlsjs":
        this.currentAdapter = new HlsJsAdapter(
          this.eventCollector,
          this.batchManager,
          this.logger,
        );
        break;
      case "dashjs":
        this.currentAdapter = new DashJsAdapter(
          this.eventCollector,
          this.batchManager,
          this.logger,
        );
        break;
      case "shaka":
        this.currentAdapter = new ShakaAdapter(
          this.eventCollector,
          this.batchManager,
          this.logger,
        );
        break;
      case "videojs":
        this.currentAdapter = new VideoJsAdapter(
          this.eventCollector,
          this.batchManager,
          this.logger,
        );
        break;
      default:
        throw new Error(`Unsupported player type: ${playerType}`);
    }

    // Attach adapter to player
    this.currentAdapter.attach(playerInstance, metadata);
    this.logger.info(`${playerType} player attached successfully`);
  }

  /**
   * Track custom event manually. The session/view identifiers are pinned by
   * the BatchManager when the event enters the batch.
   */
  async trackEvent(
    eventType: string,
    data?: Record<string, any>,
  ): Promise<void> {
    if (this.destroyed) {
      return;
    }

    if (!this.shouldSample()) {
      return;
    }

    const event = await this.eventCollector.trackEvent(eventType, data);
    this.batchManager.addEvent(event);
  }

  /**
   * Start new session.
   *
   * The previous session's batched events already carry their pinned
   * session_id/view_id and will be reported under the old attribution when
   * the batch is flushed (manually, by size/interval, or at endSession).
   */
  startSession(): string {
    if (this.destroyed) {
      throw new Error("OpenQoE: cannot start a session after destroy()");
    }

    const sessionId = this.sessionManager.startSession();
    this.endSessionCalled = false;
    this.endSessionCloseOut = null;
    this.logger.info("New session started:", sessionId);
    return sessionId;
  }

  /**
   * End current session.
   *
   * Performs exactly one close-out of pending batch events through the
   * queue-backed transport and then clears the session identity. Repeated
   * calls await the same close-out and never produce duplicate batches.
   */
  async endSession(): Promise<void> {
    if (this.destroyed) {
      return;
    }

    if (this.endSessionCalled) {
      if (this.endSessionCloseOut) {
        await this.endSessionCloseOut;
      }
      return;
    }

    this.endSessionCalled = true;
    this.logger.info("Ending session");

    // Stop the active adapter so no late events race the close-out.
    if (this.currentAdapter) {
      this.currentAdapter.detach();
      this.currentAdapter = null;
    }

    // Single close-out: drains the in-memory batch into the transport/queue
    // (events keep the ids pinned at ingestion). BatchManager.flush awaits
    // the Transport.send pump, so delivery/retention is settled here.
    this.endSessionCloseOut = this.batchManager.flush();
    await this.endSessionCloseOut;

    // Seal the session identity after the batch has been handed off.
    this.sessionManager.endSession();
    this.logger.info("Session ended");
  }

  /**
   * Flush the current in-memory batch and pump the offline queue.
   *
   * Useful for tests and for integrations that want an explicit boundary
   * after recording events.
   */
  async flush(): Promise<void> {
    await this.batchManager.flush();
    await this.transport.processQueue();
  }

  /**
   * Pump the persisted/offline queue without touching the in-memory batch.
   */
  async flushQueue(): Promise<void> {
    await this.transport.processQueue();
  }

  /**
   * Get current session ID
   */
  getSessionId(): string | null {
    return this.sessionManager.getSessionId();
  }

  /**
   * Get current view ID
   */
  getViewId(): string | null {
    return this.sessionManager.getViewId();
  }

  /**
   * Access the offline queue (observability / tests).
   */
  getQueueManager(): QueueManager {
    return this.queueManager;
  }

  /**
   * Get current config
   */
  getConfig(): Readonly<InternalConfig> {
    return { ...this.config };
  }

  /**
   * Destroy SDK instance.
   *
   * Terminal, idempotent close-out: detaches the adapter, drains pending
   * events once through the queue-backed pipeline (waiting for delivery),
   * tears down transport listeners and ends the session. Repeated calls
   * share the same destruction promise and never send duplicates.
   */
  destroy(): Promise<void> {
    if (this.destroyPromise) {
      return this.destroyPromise;
    }
    this.destroyed = true;
    this.logger.info("Destroying OpenQoE SDK instance");

    this.destroyPromise = this.performDestroy();
    return this.destroyPromise;
  }

  private async performDestroy(): Promise<void> {
    // Detach adapter
    if (this.currentAdapter) {
      this.currentAdapter.detach();
      this.currentAdapter = null;
    }

    // If endSession already ran its close-out, await that same drain;
    // otherwise perform the terminal BatchManager close-out. Both paths
    // await the queue-backed delivery pump inside BatchManager. Then close
    // the BatchManager itself to remove its beforeunload listener and mark
    // it terminated (close is idempotent and never re-delivers an empty
    // batch).
    if (this.endSessionCalled && this.endSessionCloseOut) {
      await this.endSessionCloseOut;
      await this.batchManager.close();
    } else {
      await this.batchManager.close();
    }

    // Tear down transport listeners / retry timers.
    this.transport.destroy();

    // End session
    this.sessionManager.endSession();

    this.logger.info("OpenQoE SDK instance destroyed");
  }

  /**
   * Check if should sample this session
   */
  private shouldSample(): boolean {
    return Math.random() < this.samplingRate;
  }
}
