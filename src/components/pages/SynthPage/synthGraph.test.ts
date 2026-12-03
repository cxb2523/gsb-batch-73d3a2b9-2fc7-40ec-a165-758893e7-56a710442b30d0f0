import {describe, expect, it, vi} from 'vitest';
import type WebAudioRenderer from '@elemaudio/web-renderer';
import {
  defaultSynthParams,
  renderSynthGraph,
  type SynthParams,
} from './synthGraph';

const graphMocks = vi.hoisted(() => {
  const constCalls: Array<{key?: string; value: number}> = [];
  const renderCalls: unknown[][] = [];

  const elMock = {
    const: vi.fn((props: {key?: string; value: number}) => {
      constCalls.push(props);
      return {kind: 'const' as const, ...props};
    }),
    adsr: vi.fn((...args: unknown[]) => ({kind: 'adsr' as const, args})),
    cycle: vi.fn((rate: unknown) => ({kind: 'cycle' as const, rate})),
    mul: vi.fn((a: unknown, b: unknown) => ({kind: 'mul' as const, a, b})),
    meter: vi.fn((props: {name: string}, node: unknown) => ({
      kind: 'meter' as const,
      props,
      node,
    })),
  };

  const coreMock = {
    render: vi.fn((...args: unknown[]) => {
      renderCalls.push(args);
    }),
  };

  return {constCalls, renderCalls, elMock, coreMock};
});

vi.mock('@elemaudio/core', () => ({
  el: graphMocks.elMock,
}));

describe('renderSynthGraph', () => {
  it('builds every const from one paired snapshot and renders two meters', () => {
    const params: SynthParams = {
      ...defaultSynthParams,
      gate: 1,
      freq: 880,
      attack: 0.01,
      decay: 0.2,
      sustain: 0.5,
      release: 0.9,
    };

    renderSynthGraph(
      graphMocks.coreMock as unknown as WebAudioRenderer,
      params,
    );

    // Exactly the six tracked constants, each carrying the snapshot value.
    expect(graphMocks.constCalls).toHaveLength(6);
    expect(graphMocks.constCalls).toContainEqual({key: 'gate', value: 1});
    expect(graphMocks.constCalls).toContainEqual({key: 'freq', value: 880});
    expect(graphMocks.constCalls).toContainEqual({key: 'attack', value: 0.01});
    expect(graphMocks.constCalls).toContainEqual({key: 'decay', value: 0.2});
    expect(graphMocks.constCalls).toContainEqual({key: 'sustain', value: 0.5});
    expect(graphMocks.constCalls).toContainEqual({key: 'release', value: 0.9});

    // The renderer receives the left/right meter graph roots.
    expect(graphMocks.coreMock.render).toHaveBeenCalledTimes(1);
    expect(graphMocks.renderCalls[0]).toHaveLength(2);

    const meterCalls = graphMocks.elMock.meter.mock.calls;
    expect(meterCalls).toHaveLength(2);
    expect(meterCalls[0]?.[0]).toEqual({name: 'meter:left'});
    expect(meterCalls[1]?.[0]).toEqual({name: 'meter:right'});

    // Wiring: adsr(consts...) -> envelope; cycle(freqConst) -> sine;
    // mul(envelope, sine) -> both meters.
    const adsrCall = graphMocks.elMock.adsr.mock.calls[0];
    expect(adsrCall).toHaveLength(5);
    expect(adsrCall?.[4]).toMatchObject({kind: 'const', key: 'gate', value: 1});

    const cycleCall = graphMocks.elMock.cycle.mock.calls[0];
    expect(cycleCall?.[0]).toMatchObject({
      kind: 'const',
      key: 'freq',
      value: 880,
    });

    const mulCall = graphMocks.elMock.mul.mock.calls[0];
    expect(mulCall?.[0]).toEqual(graphMocks.elMock.adsr.mock.results[0]?.value);
    expect(mulCall?.[1]).toEqual(
      graphMocks.elMock.cycle.mock.results[0]?.value,
    );

    for (const meterCall of meterCalls) {
      expect(meterCall[1]).toEqual(
        graphMocks.elMock.mul.mock.results[0]?.value,
      );
    }
  });

  it('uses the latest snapshot values on a subsequent render', () => {
    graphMocks.constCalls.length = 0;
    graphMocks.elMock.const.mockClear();
    graphMocks.coreMock.render.mockClear();

    renderSynthGraph(graphMocks.coreMock as unknown as WebAudioRenderer, {
      ...defaultSynthParams,
      gate: 0,
      freq: 440,
    });
    renderSynthGraph(graphMocks.coreMock as unknown as WebAudioRenderer, {
      ...defaultSynthParams,
      gate: 1,
      freq: 261.63,
    });

    // The second render's gate and freq consts are the paired new values.
    const secondRenderConsts = graphMocks.constCalls.slice(6);
    expect(secondRenderConsts).toContainEqual({key: 'gate', value: 1});
    expect(secondRenderConsts).toContainEqual({key: 'freq', value: 261.63});
    expect(graphMocks.coreMock.render).toHaveBeenCalledTimes(2);
  });
});
