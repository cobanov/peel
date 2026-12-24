import { Crop, Hand, MousePointer2, PaintBucket, Spline, VectorSquare, ZoomIn, type IconNode } from "lucide";

export type Tool = "select" | "cut" | "corners" | "bend" | "paint" | "hand" | "zoom";

export interface ToolInfo {
  id: Tool;
  label: string;
  key: string;
  icon: IconNode;
  hint: string;
}

export const TOOLS: ToolInfo[] = [
  { id: "select", label: "Select", key: "V", icon: MousePointer2, hint: "Click a cut to select it. Drag it to move, Ctrl or Cmd to scale." },
  { id: "cut", label: "Cut", key: "M", icon: Crop, hint: "Drag over a surface, then pull the corners onto it." },
  { id: "corners", label: "Cut by corners", key: "C", icon: VectorSquare, hint: "Click the four corners of a surface." },
  { id: "bend", label: "Bend edges", key: "B", icon: Spline, hint: "Drag an edge of the selected cut to bend it. Click a point to remove it." },
  { id: "paint", label: "Paint model", key: "G", icon: PaintBucket, hint: "Click a surface of the model to cover it with the selected texture." },
  { id: "hand", label: "Pan", key: "H", icon: Hand, hint: "Drag to move around. Holding Space does the same from any tool." },
  { id: "zoom", label: "Zoom", key: "Z", icon: ZoomIn, hint: "Click to zoom in, Alt+click to zoom out, or drag sideways." },
];

class Tools {
  current: Tool = "cut";
  private listeners = new Set<() => void>();

  get info(): ToolInfo {
    return TOOLS.find((t) => t.id === this.current) as ToolInfo;
  }

  on(fn: () => void): void {
    this.listeners.add(fn);
  }

  set(tool: Tool): void {
    this.current = tool;
    for (const fn of this.listeners) fn();
  }
}

export const tools = new Tools();
