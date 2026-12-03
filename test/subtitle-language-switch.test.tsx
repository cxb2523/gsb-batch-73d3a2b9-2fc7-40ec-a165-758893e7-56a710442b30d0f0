import React from 'react';
import ReactDOM from 'react-dom';
import { act } from 'react-dom/test-utils';
import Subtitle from '../src/components/Subtitle/Subtitle';
import { SubtitleSettingsContext } from '../src/contexts/SubtitleSettingsContext';
import { VideoContext } from '../src/contexts/VideoContext';
import { VideoInteractingContext } from '../src/contexts/VideoInteractingContext';
import { VideoStateContext } from '../src/contexts/VideoStateContext';
import { Subtitle as SubtitleType } from '../src/types';

const VTT = (text: string) =>
  `WEBVTT\n\n00:00:01.000 --> 00:00:05.000\n${text}\n`;

const subtitles: SubtitleType[] = [
  { file: 'http://localhost/en.vtt', lang: 'en', language: 'English' },
  { file: 'http://localhost/fr.vtt', lang: 'fr', language: 'French' },
];

interface Deferred {
  resolve: (value: string) => void;
  reject: (error: Error) => void;
}

/**
 * Controls every `fetch()` call so tests can decide when each subtitle request
 * resolves, and in which order.
 */
const setupFetch = () => {
  const pending: Record<string, Deferred> = {};
  const requested: string[] = [];

  (global as any).fetch = jest.fn((url: string) => {
    requested.push(url);

    return new Promise((resolve, reject) => {
      pending[url] = {
        resolve: (text: string) =>
          act(() => {
            resolve({ text: () => Promise.resolve(text) } as any);
          }),
        reject: (error: Error) => reject(error),
      };
    });
  });

  return {
    pending,
    requested,
    resolve: (url: string, text: string) => pending[url].resolve(text),
  };
};

interface Harness {
  switchLanguage: (lang: string) => void;
  text: () => string;
  unmount: () => void;
}

const renderSubtitle = (initialLang: string): Harness => {
  const container = document.createElement('div');
  document.body.appendChild(container);

  const videoEl = document.createElement('video');
  let videoTime = 2;
  Object.defineProperty(videoEl, 'currentTime', {
    configurable: true,
    get: () => videoTime,
  });

  let videoState: any = {
    subtitles,
    qualities: [],
    audios: [],
    currentQuality: null,
    currentSubtitle: initialLang,
    currentAudio: null,
    isSubtitleDisabled: false,
  };

  const listeners = new Set<() => void>();
  const notify = () => act(() => listeners.forEach((listener) => listener()));

  const App = () => {
    const [, forceUpdate] = React.useReducer((n: number) => n + 1, 0);

    React.useEffect(() => {
      listeners.add(forceUpdate);

      return () => {
        listeners.delete(forceUpdate);
      };
    }, []);

    return React.createElement(
      VideoContext.Provider,
      { value: { videoEl, videoState: {} as any, setVideoState: () => {} } },
      React.createElement(
        VideoInteractingContext.Provider,
        { value: {} as any },
        React.createElement(
          SubtitleSettingsContext.Provider,
          { value: { state: {} as any, setState: () => {} } },
          React.createElement(
            VideoStateContext.Provider,
            { value: { state: videoState, setState: () => {} } },
            React.createElement(Subtitle)
          )
        )
      )
    );
  };

  act(() => {
    ReactDOM.render(React.createElement(App), container);
  });

  return {
    switchLanguage: (lang: string) => {
      videoState = { ...videoState, currentSubtitle: lang };
      notify();
    },
    text: () => container.querySelector('p')?.textContent || '',
    unmount: () => {
      act(() => {
        ReactDOM.unmountComponentAtNode(container);
      });
      container.remove();
    },
  };
};

describe('Subtitle language switching', () => {
  it('renders the subtitle text for the current time', async () => {
    const fetchMock = setupFetch();
    const harness = renderSubtitle('en');

    try {
      await act(async () => {
        fetchMock.resolve('http://localhost/en.vtt', VTT('Hello'));
      });

      expect(harness.text()).toBe('Hello');
    } finally {
      harness.unmount();
    }
  });

  it('clears the previous language text immediately when switching', async () => {
    const fetchMock = setupFetch();
    const harness = renderSubtitle('en');

    try {
      await act(async () => {
        fetchMock.resolve('http://localhost/en.vtt', VTT('Hello'));
      });
      expect(harness.text()).toBe('Hello');

      harness.switchLanguage('fr');

      expect(harness.text()).toBe('');
    } finally {
      harness.unmount();
    }
  });

  it('discards a slow English response after switching to French', async () => {
    const fetchMock = setupFetch();
    const harness = renderSubtitle('en');

    try {
      // English request is in flight, then the user switches to French.
      harness.switchLanguage('fr');

      // French response arrives first.
      await act(async () => {
        fetchMock.resolve('http://localhost/fr.vtt', VTT('Bonjour'));
      });
      expect(harness.text()).toBe('Bonjour');

      // The old English response arrives late and must be ignored.
      await act(async () => {
        fetchMock.resolve('http://localhost/en.vtt', VTT('Hello'));
      });
      expect(harness.text()).toBe('Bonjour');
    } finally {
      harness.unmount();
    }
  });

  it('ignores out-of-order responses for several rapid switches', async () => {
    const fetchMock = setupFetch();
    const harness = renderSubtitle('en');

    try {
      harness.switchLanguage('fr');
      harness.switchLanguage('en');

      // The first English request (from the initial mount) resolves last.
      await act(async () => {
        fetchMock.resolve('http://localhost/fr.vtt', VTT('Bonjour'));
      });
      await act(async () => {
        fetchMock.resolve('http://localhost/en.vtt', VTT('Hello'));
      });

      // The latest language is English; the late French text must not win.
      expect(harness.text()).toBe('Hello');
    } finally {
      harness.unmount();
    }
  });

  it('does not crash when a request fails', async () => {
    const fetchMock = setupFetch();
    const harness = renderSubtitle('en');

    try {
      harness.switchLanguage('fr');

      await act(async () => {
        fetchMock.pending['http://localhost/fr.vtt'].reject(
          new Error('network error')
        );
      });

      expect(harness.text()).toBe('');
      expect(harness.text()).not.toContain('Hello');
    } finally {
      harness.unmount();
    }
  });
});
