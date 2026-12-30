import { useRenderer } from "@opentui/solid";
import type { ScrollBoxRenderable } from "@opentui/core";
import { createSignal, onCleanup } from "solid-js";

// Observe the actual native viewport, including wheel, drag, keyboard,
// programmatic restoration and scrollbar-induced changes in usable space.
export function observeViewport() {
  const renderer = useRenderer();
  const [position, set] = createSignal({ x: 0, y: 0, width: 80, height: 12 });
  let detach = () => {};
  onCleanup(() => detach());
  const attach = (box: ScrollBoxRenderable) => {
    detach();
    let live = true;
    const read = () => {
      if (!live || box.isDestroyed) return;
      const { width, height } = box.viewport;
      if (!width || !height) return;
      const x = box.scrollLeft,
        y = box.scrollTop;
      set((p) =>
        x === p.x && y === p.y && width === p.width && height === p.height
          ? p
          : { x, y, width, height },
      );
    };
    // Yoga layout changes (including sidebar/inspector toggles) are not
    // explicit resize() calls in 0.5.x. Read once after layout, not mid-tree.
    renderer.on("frame", read);
    box.verticalScrollBar.on("change", read);
    box.horizontalScrollBar.on("change", read);
    detach = () => {
      live = false;
      renderer.off("frame", read);
      box.verticalScrollBar.off("change", read);
      box.horizontalScrollBar.off("change", read);
    };
    queueMicrotask(read);
  };
  return { position, attach };
}

// One extra slot on each side, including partial edge items.
export function visibleIndices(
  length: number,
  top: number,
  height: number,
  step = 1,
) {
  const start = Math.max(0, Math.floor(top / step) - 1);
  const end = Math.min(length, Math.ceil((top + height) / step) + 1);
  return Array.from({ length: Math.max(0, end - start) }, (_, i) => start + i);
}

export function reveal(
  offset: number,
  size: number,
  start: number,
  end: number,
) {
  if (start < offset || end - start > size) return start;
  return Math.max(offset, end - size);
}
