/**
 * Session Manager - Manages session and view IDs
 */

import { SessionData } from '../types';
import { PrivacyModule } from '../utils/privacy';

export class SessionManager {
  private privacy: PrivacyModule;
  private currentSession: SessionData | null = null;
  private SESSION_TIMEOUT = 30 * 60 * 1000; // 30 minutes

  constructor(privacy: PrivacyModule) {
    this.privacy = privacy;
  }

  /**
   * Start a new session
   */
  startSession(): string {
    const sessionId = this.privacy.generateUUID();

    this.currentSession = {
      sessionId,
      viewId: this.privacy.generateUUID(),
      viewStart: Date.now(),
      playbackPosition: 0,
      lastHeartbeat: Date.now()
    };

    return sessionId;
  }

  /**
   * Start a new view (within the same session)
   */
  startView(): string {
    if (!this.currentSession) {
      this.startSession();
    }

    const viewId = this.privacy.generateUUID();
    this.currentSession!.viewId = viewId;
    this.currentSession!.viewStart = Date.now();
    this.currentSession!.playbackPosition = 0;

    return viewId;
  }

  /**
   * Alias for {@link startView}. Switching the attached player / video source
   * opens a new view while keeping the same session id.
   */
  startNewView(): string {
    return this.startView();
  }

  /**
   * Snapshot of the current attribution identity.
   *
   * Used by the BatchManager to pin `session_id` / `view_id` on events at
   * batch-ingestion time. Returns `null` when no session is active.
   */
  getAttribution(): { sessionId: string; viewId: string } | null {
    if (!this.currentSession) {
      return null;
    }
    return {
      sessionId: this.currentSession.sessionId,
      viewId: this.currentSession.viewId,
    };
  }

  /**
   * End the current session
   */
  endSession(): void {
    if (this.currentSession) {
      this.currentSession.viewEnd = Date.now();
      this.currentSession = null;
    }
  }

  /**
   * Update heartbeat
   */
  updateHeartbeat(): void {
    if (this.currentSession) {
      this.currentSession.lastHeartbeat = Date.now();
    }
  }

  /**
   * Update playback position
   */
  updatePlaybackPosition(position: number): void {
    if (this.currentSession) {
      this.currentSession.playbackPosition = position;
    }
  }

  /**
   * Alias for {@link updatePlaybackPosition}.
   */
  setPlaybackPosition(position: number): void {
    this.updatePlaybackPosition(position);
  }

  /**
   * Get the last known playback position (ms).
   */
  getPlaybackPosition(): number {
    return this.currentSession?.playbackPosition ?? 0;
  }

  /**
   * Get current session ID
   */
  getSessionId(): string | null {
    return this.currentSession?.sessionId || null;
  }

  /**
   * Get current view ID
   */
  getViewId(): string | null {
    return this.currentSession?.viewId || null;
  }

  /**
   * Get current session data
   */
  getSessionData(): SessionData | null {
    return this.currentSession;
  }

  /**
   * Check if session has expired
   */
  isSessionExpired(): boolean {
    if (!this.currentSession) return true;

    const now = Date.now();
    const timeSinceLastHeartbeat = now - this.currentSession.lastHeartbeat;

    return timeSinceLastHeartbeat > this.SESSION_TIMEOUT;
  }

  /**
   * Clean up expired session
   */
  cleanupIfExpired(): void {
    if (this.isSessionExpired()) {
      this.currentSession = null;
    }
  }
}
