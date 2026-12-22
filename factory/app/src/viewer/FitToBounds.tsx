import { useEffect } from "react";
import { useReactFlow, useStore } from "@xyflow/react";
import type { FlowEdge, FlowNode } from "../layout.ts";
import type { Bounds } from "../types.ts";

/** Margin around the fitted bounds, as a share of the viewport. */
const FIT_PADDING = 0.1;

export interface FitToBoundsProps {
  bounds: Bounds | null;
}

export const FitToBounds = ({ bounds }: FitToBoundsProps) => {
  const { fitBounds } = useReactFlow<FlowNode, FlowEdge>();
  const width = useStore((state) => state.width);
  const height = useStore((state) => state.height);
  const zoomReady = useStore((state) => Boolean(state.panZoom));
  const boundsKey = bounds ? `${bounds.x},${bounds.y},${bounds.width},${bounds.height}` : "";
  useEffect(() => {
    if (!bounds || !width || !height || !zoomReady) {
      return undefined;
    }
    const timer = setTimeout(() => fitBounds(bounds, { padding: FIT_PADDING }), 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boundsKey, width, height, zoomReady, fitBounds]);
  return null;
};
