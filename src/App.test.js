import React from 'react';
import ReactDOM from 'react-dom';
import { act } from 'react-dom/test-utils';
import App from './App';
import AudioAnalyser from './AudioAnalyser';
import AudioVisualiser from './AudioVisualiser';

// ---------------------------------------------------------------------------
// Test doubles: controllable promises and mock media streams, no real mic.
// ---------------------------------------------------------------------------

function createMockStream() {
  const tracks = [{ stop: jest.fn() }, { stop: jest.fn() }];
  return {
    tracks,
    getTracks: jest.fn(() => tracks)
  };
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const mockAudioContexts = [];

class MockAudioContext {
  constructor() {
    this.close = jest.fn();
    this.sources = [];
    mockAudioContexts.push(this);
  }

  createAnalyser() {
    return {
      frequencyBinCount: 1024,
      connect: jest.fn(),
      disconnect: jest.fn(),
      getByteTimeDomainData: jest.fn()
    };
  }

  createMediaStreamSource(stream) {
    const source = { stream, connect: jest.fn(), disconnect: jest.fn() };
    this.sources.push(source);
    return source;
  }
}

let mock2dContext;
let container;

beforeEach(() => {
  mockAudioContexts.length = 0;
  window.AudioContext = MockAudioContext;
  // Never invoke the callback: keeps the analyser's rAF loop inert.
  window.requestAnimationFrame = jest.fn(() => 1);
  window.cancelAnimationFrame = jest.fn();
  Object.defineProperty(window.navigator, 'mediaDevices', {
    value: { getUserMedia: jest.fn() },
    configurable: true,
    writable: true
  });
  mock2dContext = {
    clearRect: jest.fn(),
    beginPath: jest.fn(),
    moveTo: jest.fn(),
    lineTo: jest.fn(),
    stroke: jest.fn()
  };
  HTMLCanvasElement.prototype.getContext = jest.fn(() => mock2dContext);
  container = document.createElement('div');
  document.body.appendChild(container);
});

afterEach(() => {
  ReactDOM.unmountComponentAtNode(container);
  document.body.removeChild(container);
  container = null;
});

function render(ui) {
  act(() => {
    ReactDOM.render(ui, container);
  });
}

function clickButton() {
  const button = container.querySelector('button');
  act(() => {
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  return container.querySelector('button');
}

async function flushPromises() {
  await act(async () => {
    await Promise.resolve();
  });
}

// ---------------------------------------------------------------------------
// App (capture layer)
// ---------------------------------------------------------------------------

it('renders without crashing', () => {
  render(<App />);
});

it('only calls getUserMedia once when the button is clicked repeatedly during a pending request', async () => {
  const deferred = createDeferred();
  navigator.mediaDevices.getUserMedia.mockReturnValue(deferred.promise);
  render(<App />);

  const button = clickButton();
  expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledTimes(1);
  expect(button.disabled).toBe(true);
  expect(button.textContent).toBe('Requesting microphone...');

  // Further clicks while the request is in flight must not re-request.
  clickButton();
  clickButton();
  expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledTimes(1);

  await act(async () => {
    deferred.resolve(createMockStream());
    await deferred.promise;
  });
});

it('stops the tracks and writes no state when the request resolves after unmount', async () => {
  const deferred = createDeferred();
  navigator.mediaDevices.getUserMedia.mockReturnValue(deferred.promise);
  render(<App />);
  clickButton();
  expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledTimes(1);

  // Unmount before the getUserMedia promise settles.
  act(() => {
    ReactDOM.unmountComponentAtNode(container);
  });

  const stream = createMockStream();
  await act(async () => {
    deferred.resolve(stream);
    await deferred.promise;
  });

  stream.tracks.forEach(track => {
    expect(track.stop).toHaveBeenCalledTimes(1);
  });
  // The analyser (and its AudioContext) must never have been created.
  expect(mockAudioContexts.length).toBe(0);
});

it('closes the AudioContext and restores the initial button label after stopping', async () => {
  const stream = createMockStream();
  navigator.mediaDevices.getUserMedia.mockResolvedValue(stream);
  render(<App />);

  clickButton(); // start
  await flushPromises();
  expect(container.querySelector('button').textContent).toBe('Stop microphone');
  expect(mockAudioContexts.length).toBe(1);

  clickButton(); // stop
  stream.tracks.forEach(track => {
    expect(track.stop).toHaveBeenCalledTimes(1);
  });
  expect(mockAudioContexts[0].close).toHaveBeenCalledTimes(1);
  const button = container.querySelector('button');
  expect(button.textContent).toBe('Get microphone input');
  expect(button.disabled).toBe(false);
});

// ---------------------------------------------------------------------------
// AudioAnalyser (analysis layer)
// ---------------------------------------------------------------------------

it('closes its AudioContext when unmounted', () => {
  render(<AudioAnalyser audio={createMockStream()} />);
  expect(mockAudioContexts.length).toBe(1);
  act(() => {
    ReactDOM.unmountComponentAtNode(container);
  });
  expect(mockAudioContexts[0].close).toHaveBeenCalledTimes(1);
});

it('rebuilds the source and disconnects the old one when the stream prop changes', () => {
  const streamA = createMockStream();
  const streamB = createMockStream();
  render(<AudioAnalyser audio={streamA} />);
  const context = mockAudioContexts[0];
  expect(context.sources.length).toBe(1);
  expect(context.sources[0].stream).toBe(streamA);

  act(() => {
    ReactDOM.render(<AudioAnalyser audio={streamB} />, container);
  });

  expect(context.sources.length).toBe(2);
  expect(context.sources[0].disconnect).toHaveBeenCalledTimes(1);
  expect(context.sources[1].stream).toBe(streamB);
  expect(context.sources[1].connect).toHaveBeenCalledTimes(1);
});

// ---------------------------------------------------------------------------
// AudioVisualiser (drawing layer)
// ---------------------------------------------------------------------------

it('skips drawing safely when audio data is empty', () => {
  expect(() => {
    render(<AudioVisualiser audioData={new Uint8Array(0)} />);
  }).not.toThrow();
  expect(mock2dContext.stroke).not.toHaveBeenCalled();
});

it('draws immediately on mount when data is present', () => {
  render(<AudioVisualiser audioData={new Uint8Array([0, 128, 255])} />);
  expect(mock2dContext.beginPath).toHaveBeenCalled();
  expect(mock2dContext.stroke).toHaveBeenCalled();
});
