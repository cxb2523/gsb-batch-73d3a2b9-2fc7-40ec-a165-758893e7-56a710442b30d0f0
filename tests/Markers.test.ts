import { describe, expect, it, vi } from "vitest";
import { CanvasApi } from "../src/CanvasApi";
import { Markers } from "../src/components/Markers";
import { MarkerDeselectionMode } from "../src/enums";
import { defaultViewConfig } from "../src/constants/options";
import {
  MarkerViewOptions,
  TimelineEvent,
  TimelineMarker,
  TimelineSection,
  ViewConfigurationDefault,
} from "../src/types";

type TestApi = CanvasApi<TimelineEvent, TimelineMarker, TimelineSection>;
type TestMarkers = Markers<TimelineEvent, TimelineMarker, TimelineSection>;

const WIDTH = 200;
const HEIGHT = 100;

type MarkersTestContext = {
  component: TestMarkers;
  emit: ReturnType<typeof vi.fn>;
  setRange: ReturnType<typeof vi.fn>;
  getInterval: () => { start: number; end: number };
  click: (x: number, y?: number) => void;
  move: (x: number, y?: number) => void;
  positionOf: (time: number) => number;
  hoveredMarker: () => number | undefined;
};

const createMarkers = (
  initialInterval: { start: number; end: number },
  markersConfiguration: MarkerViewOptions = {},
  settings: { markerDeselectionMode?: MarkerDeselectionMode } = {},
): MarkersTestContext => {
  const canvas = document.createElement("canvas");
  let interval = { ...initialInterval };
  const emit = vi.fn();

  const ctx = {
    canvas: { width: WIDTH, height: HEIGHT },
    font: "",
    globalAlpha: 1,
    strokeStyle: "",
    fillStyle: "",
    lineWidth: 1,
    measureText: () => ({
      width: 0,
      actualBoundingBoxAscent: 0,
      actualBoundingBoxDescent: 0,
    }),
    setTransform: () => {},
    save: () => {},
    restore: () => {},
    beginPath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    stroke: () => {},
    clearRect: () => {},
    fillRect: () => {},
    fillText: () => {},
  };

  const viewConfiguration = {
    ...defaultViewConfig,
    markers: { ...defaultViewConfig.markers, ...markersConfiguration },
  } as ViewConfigurationDefault;

  const timeToPosition = (time: number) =>
    ((time - interval.start) / (interval.end - interval.start)) * WIDTH;
  const positionToTime = (position: number) =>
    interval.start + (position / WIDTH) * (interval.end - interval.start);

  let component: TestMarkers = undefined as unknown as TestMarkers;

  const rerender = vi.fn(() => {
    component.rebuildIndex();
    component.render();
  });
  const setRange = vi.fn((start: number, end: number) => {
    interval = { start, end };
    rerender();
  });

  const api = {
    canvas,
    ctx,
    width: WIDTH,
    height: HEIGHT,
    pixelRatio: 1,
    rerender,
    getInterval: () => interval,
    setRange,
    getViewConfiguration: () => viewConfiguration,
    getTimelineSettings: () => settings,
    emit,
    resolveFont: (font: string) => font,
    resolveColor: (color: string) => color,
    useStaticTransform: () => {},
    timeToPosition,
    positionToTime,
    widthToTime: (px: number) => positionToTime(px) - interval.start,
  } as unknown as TestApi;

  component = new Markers(api);

  const dispatchPointer = (
    type: "mouseup" | "mousemove",
    x: number,
    y: number,
  ) => {
    const event = new MouseEvent(type, { clientX: x, clientY: y });
    Object.defineProperties(event, {
      offsetX: { value: x },
      offsetY: { value: y },
    });
    canvas.dispatchEvent(event);
  };

  return {
    component,
    emit,
    setRange,
    getInterval: () => interval,
    click: (x, y = HEIGHT / 2) => dispatchPointer("mouseup", x, y),
    move: (x, y = HEIGHT / 2) => dispatchPointer("mousemove", x, y),
    positionOf: (time) => timeToPosition(time),
    hoveredMarker: () =>
      (component as unknown as { hoveredMarker?: number }).hoveredMarker,
  };
};

const marker = (time: number, extra: Partial<TimelineMarker> = {}) => ({
  time,
  color: "#000",
  activeColor: "#f00",
  hoverColor: "#0f0",
  ...extra,
});

const groupFixture = () => [marker(0), marker(15), marker(30), marker(45)];

describe("Markers grouping and hit testing", () => {
  it("renders close markers as one group and only indexes that group", () => {
    const context = createMarkers({ start: 0, end: 1000 });
    context.component.setMarkers(groupFixture());

    const group = context.component.getMarkersAtPoint(
      context.positionOf(23),
      HEIGHT / 2,
    );

    expect(group).toHaveLength(1);
    expect(group[0]).toMatchObject({ time: 23, group: true, label: "4" });

    // Collapsed originals must no longer be hit-testable: a hit resolved to a
    // marker that is not drawn is exactly the reported inconsistency.
    expect(
      context.component.getMarkersAtPoint(context.positionOf(30), HEIGHT / 2),
    ).toEqual([group[0]]);
  });

  it("hit-tests group markers by their collapsed average time", () => {
    const context = createMarkers({ start: 0, end: 1000 });
    context.component.setMarkers(groupFixture());

    // The hit position is the average time, which is not any original time.
    expect(
      context.component.getMarkersAtPoint(context.positionOf(23), HEIGHT / 2),
    ).toHaveLength(1);

    // Nothing is rendered far away from the group average.
    expect(
      context.component.getMarkersAtPoint(context.positionOf(150), HEIGHT / 2),
    ).toEqual([]);
  });

  it("keeps original markers hit-testable when collapsing is disabled", () => {
    const context = createMarkers(
      { start: 0, end: 1000 },
      { collapseEnabled: false },
    );
    context.component.setMarkers([marker(0), marker(15)]);

    const hits = context.component.getMarkersAt(
      new DOMRect(0, 0, WIDTH, HEIGHT),
    );
    expect(hits.map(({ time }) => time).sort((a, b) => a - b)).toEqual([0, 15]);
    expect(hits.some(({ group }) => group)).toBe(false);
  });
});

describe("Markers group interaction", () => {
  it("selects and zooms when a group marker is clicked", () => {
    const context = createMarkers({ start: 0, end: 1000 });
    context.component.setMarkers(groupFixture());

    context.click(context.positionOf(23));

    expect(context.setRange).toHaveBeenCalledOnce();
    expect(context.emit).toHaveBeenCalledWith(
      "on-group-marker-click",
      expect.objectContaining({
        groupMarker: expect.objectContaining({ time: 23, group: true }),
        originalMarkers: expect.arrayContaining([
          expect.objectContaining({ time: 0 }),
          expect.objectContaining({ time: 15 }),
          expect.objectContaining({ time: 30 }),
          expect.objectContaining({ time: 45 }),
        ]),
      }),
    );
  });

  it("migrates selection from a dissolved group to its original markers", () => {
    const context = createMarkers({ start: 0, end: 1000 });
    context.component.setMarkers(groupFixture());

    context.click(context.positionOf(23));

    // After the zoom the originals are rendered individually, so the vanished
    // group time must not remain selected; the originals are selected instead.
    expect(context.component.isSelectedMarker(23)).toBe(false);
    for (const time of [0, 15, 30, 45]) {
      expect(context.component.isSelectedMarker(time)).toBe(true);
    }

    // The selection-change event describes the markers rendered after the
    // zoom, not the group that no longer exists.
    const selectCalls = context.emit.mock.calls.filter(
      ([name]) => name === "on-marker-select-change",
    );
    const lastMarkers = selectCalls.at(-1)?.[1].markers as TimelineMarker[];
    expect(lastMarkers.map(({ time }) => time).sort((a, b) => a - b)).toEqual([
      0, 15, 30, 45,
    ]);
  });

  it("clears the migrated selection when clicking empty space", () => {
    const context = createMarkers({ start: 0, end: 1000 });
    context.component.setMarkers(groupFixture());

    context.click(context.positionOf(23));
    context.click(WIDTH - 5);

    for (const time of [0, 15, 30, 45, 23]) {
      expect(context.component.isSelectedMarker(time)).toBe(false);
    }
  });

  it("keeps highlight and event consistent when re-clicking after a group dissolves", () => {
    const context = createMarkers({ start: 0, end: 1000 });
    context.component.setMarkers(groupFixture());

    context.click(context.positionOf(23));

    // The group is gone; the position that used to hold the group now holds an
    // original marker. Clicking it must keep a visible marker selected and the
    // event must report that same rendered marker.
    context.click(context.positionOf(23));

    const hit = context.component.getMarkersAtPoint(
      context.positionOf(23),
      HEIGHT / 2,
    );
    expect(hit.some(({ group }) => group)).toBe(false);
    expect(context.component.isSelectedMarker(hit[0].time)).toBe(true);

    const selectCalls = context.emit.mock.calls.filter(
      ([name]) => name === "on-marker-select-change",
    );
    const lastMarkers = selectCalls.at(-1)?.[1].markers as TimelineMarker[];
    expect(
      lastMarkers.every(({ time }) => context.component.isSelectedMarker(time)),
    ).toBe(true);
  });

  it("does not zoom but still selects a group when group zoom is disabled", () => {
    const context = createMarkers(
      { start: 0, end: 1000 },
      { groupZoomEnabled: false },
    );
    context.component.setMarkers([marker(0), marker(15)]);

    context.click(context.positionOf(8));

    expect(context.setRange).not.toHaveBeenCalled();
    expect(context.component.isSelectedMarker(8)).toBe(true);
  });
});

describe("Markers deselection modes", () => {
  it("clears selection when clicking empty space in ON_CLICK_ANYWHERE mode", () => {
    const context = createMarkers({ start: 0, end: 1000 });
    context.component.setMarkers([marker(100), marker(200)]);

    context.click(context.positionOf(100));
    expect(context.component.isSelectedMarker(100)).toBe(true);

    context.click(context.positionOf(500));
    expect(context.component.isSelectedMarker(100)).toBe(false);
  });

  it("preserves empty-click selection and toggles on marker click in ON_MARKER_CLICK_ONLY mode", () => {
    const context = createMarkers(
      { start: 0, end: 1000 },
      { collapseEnabled: false },
      { markerDeselectionMode: MarkerDeselectionMode.ON_MARKER_CLICK_ONLY },
    );
    context.component.setMarkers([marker(100), marker(200)]);

    context.click(context.positionOf(100));
    expect(context.component.isSelectedMarker(100)).toBe(true);

    context.click(context.positionOf(500));
    expect(context.component.isSelectedMarker(100)).toBe(true);

    context.click(context.positionOf(100));
    expect(context.component.isSelectedMarker(100)).toBe(false);
  });
});

describe("Markers data replacement", () => {
  it("drops selected and hovered times absent from the new data", () => {
    const context = createMarkers(
      { start: 0, end: 1000 },
      { collapseEnabled: false },
    );
    context.component.setMarkers([marker(100), marker(200)]);

    context.click(context.positionOf(100));
    context.move(context.positionOf(200));
    expect(context.component.isSelectedMarker(100)).toBe(true);
    expect(context.hoveredMarker()).toBe(200);

    context.component.setMarkers([marker(300), marker(400)]);

    expect(context.component.isSelectedMarker(100)).toBe(false);
    expect(context.hoveredMarker()).toBeUndefined();
  });

  it("keeps selected and hovered times still present in the new data", () => {
    const context = createMarkers(
      { start: 0, end: 1000 },
      { collapseEnabled: false },
    );
    context.component.setMarkers([marker(100), marker(200)]);

    context.click(context.positionOf(100));
    context.move(context.positionOf(200));

    context.component.setMarkers([marker(100), marker(200), marker(300)]);

    expect(context.component.isSelectedMarker(100)).toBe(true);
    expect(context.hoveredMarker()).toBe(200);
  });
});
