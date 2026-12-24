/** Where requests go and how pages are addressed. The static demo swaps this file for demo/runtime.ts. */
import { BrowserRouter } from "react-router-dom";

export interface Demo {
  /** Puts the sample data back. */
  startOver: () => void;
}

export const Router = BrowserRouter;
export const send = (path: string, init: RequestInit): Promise<Response> => fetch(path, init);
export const demo: Demo | null = null;
