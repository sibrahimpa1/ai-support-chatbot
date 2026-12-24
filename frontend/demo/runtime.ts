/** Takes the place of src/runtime.ts in the static demo: the server runs in the page. */
import { HashRouter } from "react-router-dom";
import type { Demo } from "../src/runtime";

export const Router = HashRouter;

const server = () => import("./server/browser");

export async function send(path: string, init: RequestInit): Promise<Response> {
  const token = new Headers(init.headers).get("X-Conversation-Token");
  const { status, body } = await (await server()).answer(init.method ?? "GET", path, init.body ? JSON.parse(String(init.body)) : undefined, token);
  return Response.json(body, { status });
}

export const demo: Demo | null = {
  startOver: () => server().then(async ({ forget }) => {
    await forget();
    location.hash = "#/dashboard/overview";
    location.reload();
  }),
};
