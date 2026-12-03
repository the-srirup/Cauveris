"use client";

import { useRef } from "react";

interface ResizeHandleProps {
  /** Which side of a pane the handle sits on. */
  side: "left" | "right";
  /** Current pane width in px. */
  currentWidth: number;
  /** Callback invoked during pointer drag with the proposed width. */
  onResize: (nextWidth: number) => void;
  /** Callback invoked on double-click to reset to canonical width. */
  onReset: () => void;
  /** Accessible label for the splitter. */
  ariaLabel: string;
}

/**
 * Tactile 4px-hit-target / 1px hairline vertical splitter for desktop panes.
 *
 * Uses pointer capture for smooth, jitter-free drag resizing and dispatches
 * `resize` + `cauveris:layout-resize` on release so WebGL/chart viewports
 * re-measure cleanly.
 */
export function ResizeHandle({
  side,
  currentWidth,
  onResize,
  onReset,
  ariaLabel,
}: ResizeHandleProps) {
  const draggingRef = useRef(false);
  const startXRef = useRef(0);
  const startWidthRef = useRef(currentWidth);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    draggingRef.current = true;
    startXRef.current = e.clientX;
    startWidthRef.current = currentWidth;

    const onMove = (ev: PointerEvent) => {
      if (!draggingRef.current) return;
      const delta = ev.clientX - startXRef.current;
      // Right-edge handle grows rightward (+delta); left-edge handle grows leftward (-delta)
      const nextWidth = side === "right" ? startWidthRef.current + delta : startWidthRef.current - delta;
      onResize(nextWidth);
    };

    const onUp = () => {
      draggingRef.current = false;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event("resize"));
        window.dispatchEvent(new CustomEvent("cauveris:layout-resize"));
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={ariaLabel}
      title="Drag to resize pane (Double-click to reset)"
      onPointerDown={handlePointerDown}
      onDoubleClick={onReset}
      className={`hidden lg:block absolute top-0 bottom-0 w-1.5 cursor-col-resize z-[21] select-none touch-none group ${
        side === "right" ? "-right-[3px]" : "-left-[3px]"
      }`}
    >
      <div className="mx-auto h-full w-px bg-transparent group-hover:bg-[var(--color-accent-fg)] group-active:bg-[var(--color-accent-fg)] transition-colors" />
    </div>
  );
}

export default ResizeHandle;
