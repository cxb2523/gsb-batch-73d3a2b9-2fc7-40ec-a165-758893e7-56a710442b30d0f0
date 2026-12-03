import { useState, useEffect, useRef, useCallback } from 'react';
import VideoUpload from './VideoUpload';
import VideoConfigure, { TrimMethod } from './VideoConfigure';
import VideoTrimmer from './VideoTrimmer';
import TextEditor, { TextStyle } from './TextEditor';
import VideoPreview from './VideoPreview';
import StudioBottomNavigation from './StudioBottomNavigation';
import { VideoData } from '../App';
import { useSettings, QualityPreference, SizePreference, FormatPreference } from '../contexts/SettingsContext';
import SEO from './SEO';
import JSONLD from './JSONLD';
import { Settings, ChevronDown, ChevronUp, Film } from 'lucide-react';
import { getVideo } from '../utils/videoStorage';
import {
  consumeQueuedStudioImport,
  STUDIO_IMPORT_EVENT,
  StudioImportRequest,
} from '../utils/videoImport';

type StepType = 'upload' | 'trim' | 'text' | 'preview';
type UploadPhase = 'select' | 'configure';

const detectFormat = (file: File): FormatPreference => {
  const extension = file.name.split('.').pop()?.toLowerCase() || '';
  if (extension === 'webm') return 'webm';
  if (extension === 'mov' || extension === 'qt') return 'mov';
  return 'mp4';
};

const detectResolution = (width: number, height: number): SizePreference => {
  const maxDimension = Math.max(width, height);
  if (maxDimension >= 2160) return '4k';
  if (maxDimension >= 1080) return '1080p';
  if (maxDimension >= 720) return '720p';
  return '480p';
};

const estimateQuality = (fileSize: number, width: number, height: number): QualityPreference => {
  const pixels = width * height;
  const bitsPerPixel = (fileSize * 8) / pixels;

  if (bitsPerPixel > 0.5) return 'ultra';
  if (bitsPerPixel > 0.3) return 'high';
  if (bitsPerPixel > 0.15) return 'medium';
  return 'low';
};

export default function Studio() {
  const { settings, updateSettings } = useSettings();
  const [currentStep, setCurrentStep] = useState<StepType>('upload');
  const [uploadPhase, setUploadPhase] = useState<UploadPhase>('select');
  const [showSettings, setShowSettings] = useState(false);
  const [isVideoLoading, setIsVideoLoading] = useState(false);
  const [configureError, setConfigureError] = useState<string | null>(null);
  const [pendingFileName, setPendingFileName] = useState('');
  const [trimMethod, setTrimMethod] = useState<TrimMethod>('manual');
  const videoUrlRef = useRef<string>('');
  // Monotonic token: a metadata load from an older request must never overwrite
  // a newer import (covers rapid back-to-back video switches).
  const loadSeqRef = useRef(0);
  // Trim range carried in by the import request, kept separate from measured
  // metadata so loadedmetadata cannot reset the user's chosen in/out points.
  const carriedTrimRef = useRef<{ startTime: number; endTime: number } | null>(null);

  const [videoData, setVideoData] = useState<VideoData>({
    url: '',
    duration: 0,
    startTime: 0,
    endTime: 0,
  });
  const [text, setText] = useState('');
  const [textStyle, setTextStyle] = useState<TextStyle>('neon');
  const [includeText, setIncludeText] = useState(true);

  const getDefaultEndTime = useCallback(
    (duration: number) => {
      if (settings.duration === 'long') {
        return Math.min(30, duration);
      }
      return Math.min(6, duration);
    },
    [settings.duration]
  );

  /** Revoke the URL Studio currently owns, if any. */
  const releaseVideoUrl = useCallback(() => {
    if (videoUrlRef.current) {
      URL.revokeObjectURL(videoUrlRef.current);
      videoUrlRef.current = '';
    }
  }, []);

  /**
   * Resolve the trim range to seed the editor with. A carried selection (chosen
   * before import) is kept whenever it is valid for the measured duration;
   * otherwise the shared default range is used. This is the only place metadata
   * loading can set in/out points, so it never clobbers a user selection.
   */
  const resolveTrimRange = useCallback(
    (duration: number, carried: { startTime: number; endTime: number } | null) => {
      if (
        carried &&
        Number.isFinite(carried.startTime) &&
        Number.isFinite(carried.endTime) &&
        carried.startTime >= 0 &&
        carried.endTime > carried.startTime &&
        carried.endTime <= duration + 0.05
      ) {
        return { startTime: carried.startTime, endTime: carried.endTime };
      }
      return { startTime: 0, endTime: getDefaultEndTime(duration) };
    },
    [getDefaultEndTime]
  );

  const loadVideoMetadata = useCallback(
    (file: File | undefined, url: string, seq: number) => {
      const video = document.createElement('video');
      video.preload = 'metadata';

      const detach = () => {
        video.onloadedmetadata = null;
        video.onerror = null;
        video.removeAttribute('src');
        video.load();
      };

      const fail = (message: string) => {
        if (seq !== loadSeqRef.current) return;
        window.clearTimeout(timeout);
        detach();
        // This token is spent: the outer import catch (if any) becomes a no-op.
        loadSeqRef.current += 1;
        carriedTrimRef.current = null;
        setConfigureError(message);
        setIsVideoLoading(false);
        releaseVideoUrl();
      };

      // Backstop for sources that never fire either metadata or error, so the
      // configure screen can never get stuck on its loading spinner.
      const timeout = window.setTimeout(() => {
        fail('The video is taking too long to load. Please try another one.');
      }, 15000);

      video.onloadedmetadata = () => {
        if (seq !== loadSeqRef.current) return; // superseded by a newer import
        window.clearTimeout(timeout);

        if (!Number.isFinite(video.duration) || video.duration <= 0) {
          fail('Video reports no usable duration. Please try another file.');
          return;
        }
        if (video.duration < 3) {
          fail('Video must be at least 3 seconds long.');
          return;
        }

        const width = video.videoWidth;
        const height = video.videoHeight;

        if (file) {
          updateSettings({
            format: detectFormat(file),
            size: detectResolution(width, height),
            quality: estimateQuality(file.size, width, height),
          });
        } else {
          let detectedFormat: FormatPreference = 'mp4';
          try {
            const pathname = new URL(url).pathname.toLowerCase();
            if (pathname.includes('.webm')) detectedFormat = 'webm';
            else if (pathname.includes('.mov')) detectedFormat = 'mov';
          } catch {
            // keep default
          }

          const detectedResolution = detectResolution(width, height);
          let detectedQuality: QualityPreference = 'high';
          if (detectedResolution === '4k') detectedQuality = 'ultra';
          else if (detectedResolution === '1080p') detectedQuality = 'high';
          else if (detectedResolution === '720p') detectedQuality = 'medium';
          else detectedQuality = 'low';

          updateSettings({
            format: detectedFormat,
            size: detectedResolution,
            quality: detectedQuality,
          });
        }

        const range = resolveTrimRange(video.duration, carriedTrimRef.current);
        setVideoData({ file, url, duration: video.duration, ...range });
        setIsVideoLoading(false);
        setConfigureError(null);
        detach();
      };

      video.onerror = () => {
        fail('Failed to load video. Please ensure the file is not corrupted and try again.');
      };

      video.src = url;
    },
    [releaseVideoUrl, resolveTrimRange, updateSettings]
  );

  /**
   * Enter the configure step for an object URL Studio owns. The previous URL is
   * released first, a fresh sequence token guards against stale metadata, and
   * the carried trim range survives metadata loading.
   */
  const beginConfigure = useCallback(
    (
      file: File | undefined,
      url: string,
      fileName: string,
      carriedTrim: { startTime: number; endTime: number } | null,
      knownDuration = 0,
    ) => {
      releaseVideoUrl();

      const seq = ++loadSeqRef.current;
      videoUrlRef.current = url;
      carriedTrimRef.current = carriedTrim;
      setPendingFileName(fileName);
      setConfigureError(null);
      setIsVideoLoading(true);
      setUploadPhase('configure');
      setCurrentStep('upload');
      // Seed immediately with the handoff values so the UI never shows a
      // zero-duration/zero-range gap while metadata loads.
      if (carriedTrim) {
        setVideoData({
          file,
          url,
          duration: knownDuration > 0 ? knownDuration : carriedTrim.endTime,
          startTime: carriedTrim.startTime,
          endTime: carriedTrim.endTime,
        });
      }

      loadVideoMetadata(file, url, seq);
    },
    [loadVideoMetadata, releaseVideoUrl]
  );

  /**
   * Single import entry used by every caller (player "import to Studio",
   * library deep links, queued handoff). Studio always loads the Blob itself
   * from IndexedDB and creates its OWN object URL — no live blob: URL is ever
   * shared across screens, so each screen only ever revokes URLs it created.
   */
  const handleImportRequest = useCallback(
    async (request: StudioImportRequest) => {
      const seq = ++loadSeqRef.current;
      carriedTrimRef.current = {
        startTime: request.startTime,
        endTime: request.endTime,
      };
      setPendingFileName(request.name);
      setConfigureError(null);
      setIsVideoLoading(true);
      setUploadPhase('configure');
      setCurrentStep('upload');

      try {
        if (!request.videoId) {
          throw new Error('unsupported-source');
        }
        const stored = await getVideo(request.videoId);
        if (seq !== loadSeqRef.current) return; // a newer import superseded this one
        if (!stored) {
          throw new Error('not-found');
        }

        // Studio-owned URL, created from the library Blob.
        const url = URL.createObjectURL(stored.blob);
        if (seq !== loadSeqRef.current) {
          URL.revokeObjectURL(url);
          return;
        }
        // beginConfigure increments the token again; pass the carried range
        // explicitly so ownership/state changes stay in one place.
        beginConfigure(
          undefined,
          url,
          request.name,
          carriedTrimRef.current,
          request.duration,
        );
      } catch (err) {
        if (seq !== loadSeqRef.current) return;
        console.error('Failed to import video into Studio:', err);
        releaseVideoUrl();
        setIsVideoLoading(false);
        setUploadPhase('configure');
        setConfigureError(
          err instanceof Error && err.message === 'not-found'
            ? 'This video is no longer available in your library.'
            : 'This video could not be loaded. It may be corrupted or use an unsupported codec.',
        );
      }
    },
    [beginConfigure, releaseVideoUrl]
  );

  // Pick up a queued handoff (navigation / full reload) and listen for imports
  // dispatched while Studio is already mounted (same-document navigation).
  useEffect(() => {
    const queued = consumeQueuedStudioImport();
    if (queued) {
      void handleImportRequest(queued);
    }

    const onEvent = (event: Event) => {
      const request = (event as CustomEvent<StudioImportRequest>).detail;
      if (request) void handleImportRequest(request);
    };
    window.addEventListener(STUDIO_IMPORT_EVENT, onEvent);
    return () => window.removeEventListener(STUDIO_IMPORT_EVENT, onEvent);
  }, [handleImportRequest]);

  // Release Studio's URL when leaving the screen.
  useEffect(() => {
    return () => {
      if (videoUrlRef.current) {
        URL.revokeObjectURL(videoUrlRef.current);
        videoUrlRef.current = '';
      }
    };
  }, []);

  const handleVideoSelect = (file: File) => {
    const url = URL.createObjectURL(file);
    beginConfigure(file, url, file.name, null);
  };

  const handleConfigureContinue = () => {
    if (isVideoLoading || configureError || !videoData.url) return;
    setUploadPhase('select');
    setCurrentStep('trim');
  };

  const handleConfigureCancel = () => {
    // Invalidate any in-flight metadata load before releasing the URL so a
    // late loadedmetadata event cannot repopulate state for a cancelled video.
    loadSeqRef.current += 1;
    carriedTrimRef.current = null;
    releaseVideoUrl();
    setVideoData({ url: '', duration: 0, startTime: 0, endTime: 0 });
    setUploadPhase('select');
    setIsVideoLoading(false);
    setConfigureError(null);
    setPendingFileName('');
  };

  const handleTrimComplete = (startTime: number, endTime: number) => {
    setVideoData((prev: VideoData) => ({ ...prev, startTime, endTime }));
    if (includeText) {
      setCurrentStep('text');
    } else {
      setText('');
      setCurrentStep('preview');
    }
  };

  const handleTextComplete = (finalText: string, style: TextStyle) => {
    setText(finalText);
    setTextStyle(style);
    setCurrentStep('preview');
  };

  const handleReset = () => {
    loadSeqRef.current += 1;
    carriedTrimRef.current = null;
    releaseVideoUrl();
    setCurrentStep('upload');
    setUploadPhase('select');
    setVideoData({ url: '', duration: 0, startTime: 0, endTime: 0 });
    setText('');
    setTextStyle('neon');
    setIncludeText(true);
    setTrimMethod('manual');
    setIsVideoLoading(false);
    setConfigureError(null);
    setPendingFileName('');
  };

  const handleStepBack = () => {
    if (currentStep === 'preview') {
      if (includeText) {
        setCurrentStep('text');
      } else {
        setCurrentStep('trim');
      }
    } else if (currentStep === 'text') {
      setCurrentStep('trim');
    } else if (currentStep === 'trim') {
      setUploadPhase('configure');
      setCurrentStep('upload');
    } else if (currentStep === 'upload' && uploadPhase === 'configure') {
      handleConfigureCancel();
    }
  };

  const handleStepForward = () => {
    if (currentStep === 'upload' && uploadPhase === 'configure' && !isVideoLoading && videoData.url) {
      handleConfigureContinue();
    } else if (currentStep === 'trim' && videoData.url && videoData.startTime !== videoData.endTime) {
      if (includeText) {
        setCurrentStep('text');
      } else {
        setText('');
        setCurrentStep('preview');
      }
    } else if (currentStep === 'text' && text) {
      setCurrentStep('preview');
    }
  };

  const canGoBack =
    currentStep !== 'upload' || uploadPhase === 'configure';
  const canGoForward = Boolean(
    (currentStep === 'upload' && uploadPhase === 'configure' && !isVideoLoading && videoData.url && !configureError) ||
    (currentStep === 'trim' && videoData.url && videoData.startTime !== videoData.endTime) ||
    (currentStep === 'text' && (text || !includeText))
  );

  const showQuickSettings = currentStep !== 'upload';

  return (
    <>
      <SEO
        title="Video Studio - Create & Edit Viral Clips | CamCut"
        description="Create stunning video clips with custom text overlays. Upload your own video, trim, add text styles, and export in seconds."
        keywords="video studio, video editor, video trimmer, text overlay, video creation, clip editor, camcut studio"
        url="https://camcut.fun/studio"
      />
      <JSONLD
        type="WebApplication"
        data={{
          name: 'CamCut Video Studio',
          applicationCategory: 'MultimediaApplication',
          featureList: [
            'Video upload',
            'Precise video trimming',
            'Text overlay with 6+ styles',
            'Real-time preview',
            'Instant export',
          ],
        }}
      />
      <div className="relative flex flex-col h-full bg-secondary/40 overflow-hidden">
        {showQuickSettings && (
          <div className="border-b border-theme bg-primary/50">
            <button
              onClick={() => setShowSettings(!showSettings)}
              className="w-full px-4 sm:px-6 lg:px-8 py-3 flex items-center justify-between max-w-4xl mx-auto hover:bg-secondary/30 transition-colors"
            >
              <div className="flex items-center gap-2">
                <Settings className="w-4 h-4 text-[var(--accent-main)]" />
                <span className="text-sm font-semibold text-primary">Quick Settings</span>
              </div>
              {showSettings ? (
                <ChevronUp className="w-4 h-4 text-secondary" />
              ) : (
                <ChevronDown className="w-4 h-4 text-secondary" />
              )}
            </button>

            {showSettings && (
              <div className="px-4 sm:px-6 lg:px-8 py-4 border-t border-theme bg-primary">
                <div className="max-w-4xl mx-auto space-y-4">
                  <div>
                    <div className="flex items-center gap-2 mb-3">
                      <Film className="w-4 h-4 text-[var(--accent-main)]" />
                      <h3 className="text-sm font-semibold text-primary">Duration Preference</h3>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <button
                        type="button"
                        onClick={() => updateSettings({ duration: 'short' })}
                        className={`text-left p-3 rounded-xl border-2 transition-all ${
                          settings.duration === 'short'
                            ? 'border-[var(--accent-main)] bg-accent-50/50 dark:bg-accent-950/20 shadow-theme-sm'
                            : 'border-theme bg-secondary hover:border-[var(--accent-main)]/50'
                        }`}
                      >
                        <span className="text-xs font-semibold text-primary">Short Form</span>
                        <p className="text-xs text-secondary">3–6 seconds</p>
                      </button>
                      <button
                        type="button"
                        onClick={() => updateSettings({ duration: 'long' })}
                        className={`text-left p-3 rounded-xl border-2 transition-all ${
                          settings.duration === 'long'
                            ? 'border-[var(--accent-main)] bg-accent-50/50 dark:bg-accent-950/20 shadow-theme-sm'
                            : 'border-theme bg-secondary hover:border-[var(--accent-main)]/50'
                        }`}
                      >
                        <span className="text-xs font-semibold text-primary">Long Form</span>
                        <p className="text-xs text-secondary">30+ seconds</p>
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        <div className="flex-1 overflow-y-auto">
          <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-4 sm:py-6">
            <div className="animate-fade-in">
              {currentStep === 'upload' && uploadPhase === 'select' && (
                <section className="rounded-2xl border border-theme bg-primary p-6 sm:p-8 shadow-theme-md">
                  <div className="mb-6">
                    <span className="text-xs font-semibold text-[var(--accent-main)] uppercase tracking-wider">Step 1 of 4</span>
                    <h2 className="text-xl font-bold text-primary font-outfit mt-1">Upload your video</h2>
                    <p className="text-secondary text-sm mt-1">Select a video, then choose trim method and settings while it loads.</p>
                  </div>
                  <VideoUpload onVideoSelect={handleVideoSelect} />
                </section>
              )}

              {currentStep === 'upload' && uploadPhase === 'configure' && (
                <section className="rounded-2xl border border-theme bg-primary p-6 sm:p-8 shadow-theme-md">
                  <div className="mb-6">
                    <span className="text-xs font-semibold text-[var(--accent-main)] uppercase tracking-wider">Step 1 of 4</span>
                    <h2 className="text-xl font-bold text-primary font-outfit mt-1">Configure your clip</h2>
                    <p className="text-secondary text-sm mt-1">
                      Choose trim method and output settings while your video loads.
                    </p>
                  </div>
                  <VideoConfigure
                    fileName={pendingFileName}
                    isLoading={isVideoLoading}
                    error={configureError}
                    trimMethod={trimMethod}
                    includeText={includeText}
                    onTrimMethodChange={setTrimMethod}
                    onIncludeTextChange={setIncludeText}
                    onContinue={handleConfigureContinue}
                  />
                  {!isVideoLoading && configureError && (
                    <button
                      type="button"
                      onClick={handleConfigureCancel}
                      className="mt-4 w-full px-4 py-2 text-sm text-secondary hover:text-primary border border-theme rounded-lg transition-colors"
                    >
                      Choose a different video
                    </button>
                  )}
                </section>
              )}

              {currentStep === 'trim' && (
                <section className="rounded-2xl border border-theme bg-primary p-6 sm:p-8 shadow-theme-md">
                  <div className="mb-6">
                    <span className="text-xs font-semibold text-[var(--accent-main)] uppercase tracking-wider">Step 2 of 4</span>
                    <h2 className="text-xl font-bold text-primary font-outfit mt-1">Trim your clip</h2>
                    <p className="text-secondary text-sm mt-1">
                      {trimMethod === 'quick'
                        ? 'Quick clip applied — fine-tune the selection if needed.'
                        : settings.duration === 'short'
                          ? 'Choose 3–6 seconds for the best viral clip length.'
                          : 'Choose your preferred length for long-form content (30+ seconds recommended).'}
                    </p>
                  </div>
                  <VideoTrimmer
                    videoData={videoData}
                    trimMethod={trimMethod}
                    onTrimComplete={handleTrimComplete}
                    onBack={() => {
                      setUploadPhase('configure');
                      setCurrentStep('upload');
                    }}
                  />
                </section>
              )}

              {currentStep === 'text' && includeText && (
                <section className="rounded-2xl border border-theme bg-primary p-6 sm:p-8 shadow-theme-md">
                  <div className="mb-6">
                    <span className="text-xs font-semibold text-[var(--accent-main)] uppercase tracking-wider">Step 3 of 4</span>
                    <h2 className="text-xl font-bold text-primary font-outfit mt-1">Add text overlay</h2>
                    <p className="text-secondary text-sm mt-1">Type your caption and pick a style. You can preview in the next step.</p>
                  </div>
                  <TextEditor
                    onTextComplete={handleTextComplete}
                    onBack={() => setCurrentStep('trim')}
                  />
                </section>
              )}

              {currentStep === 'preview' && (
                <section className="space-y-6">
                  <div className="rounded-2xl border border-theme bg-primary p-6 sm:p-8 shadow-theme-md">
                    <div className="mb-6">
                      <span className="text-xs font-semibold text-[var(--accent-main)] uppercase tracking-wider">Step 4 of 4</span>
                      <h2 className="text-xl font-bold text-primary font-outfit mt-1">Preview & export</h2>
                      <p className="text-secondary text-sm mt-1">Review your clip, then download or share.</p>
                    </div>
                    <VideoPreview
                      videoData={videoData}
                      text={text}
                      textStyle={textStyle}
                      onBack={() => setCurrentStep('text')}
                      onEdit={() => setCurrentStep('text')}
                      includeText={includeText}
                    />
                  </div>
                </section>
              )}
            </div>
          </div>
        </div>

        <StudioBottomNavigation
          currentStep={currentStep}
          uploadPhase={uploadPhase}
          videoData={videoData}
          text={text}
          onStepBack={handleStepBack}
          onStepForward={handleStepForward}
          onReset={handleReset}
          canGoBack={canGoBack}
          canGoForward={canGoForward}
        />
      </div>
    </>
  );
}
