import { parse } from '@plussub/srt-vtt-parser';
import React, { useEffect, useMemo, useState } from 'react';
import { buildAbsoluteURL } from 'url-toolkit';
import { useSubtitleSettings } from '../../contexts/SubtitleSettingsContext';
import { useVideo } from '../../contexts/VideoContext';
import { useInteract } from '../../contexts/VideoInteractingContext';
import { useVideoState } from '../../contexts/VideoStateContext';
import useTextScaling from '../../hooks/useTextScaling';
import { classNames, isValidUrl } from '../../utils';
import { isDesktop } from '../../utils/device';
import styles from './Subtitle.module.css';

const textStyles = {
  none: '',
  outline: `black 0px 0px 3px, black 0px 0px 3px, black 0px 0px 3px, black 0px 0px 3px, black 0px 0px 3px`,
};

const BASE_FONT_SIZE = 16;
const LINE_HEIHT_RATIO = 1.333;
const PADDING_X_RATIO = 0.5;
const PADDING_Y_RATIO = 0.25;

const M3U8_SUBTITLE_REGEX = /.*\.(vtt|srt)/g;

const requestSubtitle = async (url: string): Promise<string | null> => {
  if (url.includes('vtt') || url.includes('srt')) {
    const response = await fetch(url);
    const text = await response.text();

    return text;
  }

  if (url.includes('m3u8')) {
    const response = await fetch(url);
    const text = await response.text();

    const matches = text.match(M3U8_SUBTITLE_REGEX);

    if (!matches?.length) return null;

    if (!matches[0]) return null;

    const nextUrl = isValidUrl(matches[0])
      ? matches[0]
      : buildAbsoluteURL(url, matches[0]);

    return requestSubtitle(nextUrl);
  }

  return null;
};

const Subtitle = () => {
  const { state } = useVideoState();
  const { state: subtitleSettings } = useSubtitleSettings();
  const { moderateScale } = useTextScaling();
  const { videoEl } = useVideo();
  const { isInteracting } = useInteract();
  // Both states are tagged with the language they belong to. Rendering only
  // uses them when the tags match the currently selected language, so the
  // previous language's text can never leak into the new one, not even for a
  // single frame before the effect that clears it runs.
  const [loadedSubtitle, setLoadedSubtitle] = useState<{
    lang: string | null;
    text: string;
  }>({ lang: null, text: '' });
  const [currentText, setCurrentText] = useState<{
    lang: string | null;
    text: string;
  }>({ lang: null, text: '' });
  const [isLoading, setIsLoading] = useState(false);
  // Identifies the subtitle request that owns the loaded text. Each language
  // change gets a new id; an older response is discarded.
  const requestIdRef = React.useRef(0);

  const currentLang = state.currentSubtitle ?? null;

  const subtitle = useMemo(
    () => state.subtitles?.find((sub) => sub.lang === state.currentSubtitle),
    [state.subtitles, state.currentSubtitle]
  );

  useEffect(() => {
    // Clear the previous language right away; the tagged checks above already
    // stop it from rendering, this just releases the memory.
    setCurrentText({ lang: null, text: '' });
    setLoadedSubtitle({ lang: null, text: '' });

    if (!subtitle?.file) {
      setIsLoading(false);

      return;
    }

    const requestId = ++requestIdRef.current;
    const requestLang = subtitle.lang;
    let cancelled = false;

    const getSubtitle = async () => {
      setIsLoading(true);

      let text: string | null = null;

      try {
        text = await requestSubtitle(subtitle.file);
      } catch (_error) {
        text = null;
      }

      // The user switched to another language (or the component unmounted)
      // while this request was in flight: drop the stale response instead of
      // overwriting the current language.
      if (cancelled || requestId !== requestIdRef.current) return;

      setIsLoading(false);

      if (!text) return;

      setLoadedSubtitle({ lang: requestLang, text });
    };

    getSubtitle();

    return () => {
      cancelled = true;
    };
  }, [subtitle]);

  const activeSubtitleText =
    loadedSubtitle.lang === currentLang ? loadedSubtitle.text : '';

  useEffect(() => {
    if (!activeSubtitleText) {
      setCurrentText({ lang: currentLang, text: '' });

      return;
    }

    if (!videoEl) return;

    const { entries = [] } = parse(activeSubtitleText);

    const handleSubtitle = () => {
      const currentTime = videoEl.currentTime * 1000;
      const currentEntry = entries.find(
        (entry) => entry.from <= currentTime && entry.to >= currentTime
      );

      setCurrentText({ lang: currentLang, text: currentEntry?.text || '' });
    };

    // Show the text for the current position right away instead of waiting
    // for the next `timeupdate`.
    handleSubtitle();

    videoEl.addEventListener('timeupdate', handleSubtitle);

    return () => {
      videoEl.removeEventListener('timeupdate', handleSubtitle);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSubtitleText, videoEl, currentLang]);

  const visibleText = currentText.lang === currentLang ? currentText.text : '';

  const fontSize = useMemo(() => {
    return moderateScale(subtitleSettings.fontSize * BASE_FONT_SIZE);
  }, [moderateScale, subtitleSettings.fontSize]);

  const padding = useMemo(() => {
    return {
      horizontal: fontSize * PADDING_X_RATIO,
      vertical: fontSize * PADDING_Y_RATIO,
    };
  }, [fontSize]);

  const lineHeight = useMemo(() => {
    return fontSize * LINE_HEIHT_RATIO;
  }, [fontSize]);

  if (isLoading || !subtitle?.file || !visibleText || state.isSubtitleDisabled)
    return null;

  return (
    <div
      className={classNames(
        styles.container,
        isInteracting && isDesktop && styles.interacting
      )}
    >
      <p
        className={classNames(styles.text)}
        style={{
          paddingLeft: padding.horizontal + 'px',
          paddingRight: padding.horizontal + 'px',
          paddingTop: padding.vertical + 'px',
          paddingBottom: padding.vertical + 'px',
          fontSize: fontSize + 'px',
          lineHeight: lineHeight + 'px',
          backgroundColor: `rgba(0, 0, 0, ${subtitleSettings.backgroundOpacity})`,
          color: `rgba(255, 255, 255, ${subtitleSettings.fontOpacity})`,
          textShadow: textStyles[subtitleSettings.textStyle],
        }}
        dangerouslySetInnerHTML={{
          __html: visibleText,
        }}
      ></p>
    </div>
  );
};

export default Subtitle;
