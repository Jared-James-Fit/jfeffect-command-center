import { afterEach, describe, expect, it, vi } from "vitest";

// Exercise the drawer's existing viewport hook without a DOM dependency.
const state = vi.hoisted(() => ({ box: null as unknown, clean: undefined as (() => void) | undefined }));
vi.mock("react", () => ({
  useState: () => [null, (box: unknown) => { state.box = box; }],
  useEffect: (effect: () => (() => void) | undefined) => { state.clean = effect(); },
}));
import { useVisualViewportBox } from "@/hooks/use-touch-viewport";

function screenBox() {
  const viewport = Object.assign(new EventTarget(), { height: 852, offsetTop: 0 });
  const win = Object.assign(new EventTarget(), {
    innerWidth: 393, innerHeight: 852, visualViewport: viewport,
    setTimeout, clearTimeout,
  });
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));
  vi.stubGlobal("screen", { width: 393, height: 852, orientation: new EventTarget() });
  useVisualViewportBox(true);
  const move = (height: number, top: number) => {
    viewport.height = height;
    viewport.offsetTop = top;
    viewport.dispatchEvent(new Event("resize"));
    viewport.dispatchEvent(new Event("scroll"));
  };
  return { win, move };
}

afterEach(() => {
  state.clean?.();
  state.clean = undefined;
  vi.unstubAllGlobals();
});

describe("mobile page search's visible screen", () => {
  it("follows a keyboard resize and a nonzero iPhone pan, then restores the full screen", () => {
    const { move } = screenBox();
    expect(state.box).toEqual({ top: 0, height: 852, keyboard: false });
    move(480, 36);
    expect(state.box).toEqual({ top: 36, height: 480, keyboard: true });
    move(852, 0);
    expect(state.box).toEqual({ top: 0, height: 852, keyboard: false });
  });

  it("uses a fresh landscape baseline and follows the keyboard there too", () => {
    const { win, move } = screenBox();
    move(480, 36);
    win.innerWidth = 852;
    win.innerHeight = 393;
    move(393, 0);
    win.dispatchEvent(new Event("resize"));
    expect(state.box).toEqual({ top: 0, height: 393, keyboard: false });
    move(220, 18);
    expect(state.box).toEqual({ top: 18, height: 220, keyboard: true });
  });

  it("drops a closed drawer's position and ignores further viewport changes", () => {
    const { move } = screenBox();
    move(480, 36);
    state.clean?.();
    state.clean = undefined;
    move(300, 90);
    expect(state.box).toBeNull();
    useVisualViewportBox(true);
    expect(state.box).toEqual({ top: 90, height: 300, keyboard: true });
  });
});