import { createRequestHandler, RouterContextProvider } from "react-router";
import { api } from "../server/api";

const requestHandler = createRequestHandler(
  () => import("virtual:react-router/server-build"),
  import.meta.env.MODE
);

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path.startsWith("/api/")) {
      return api.fetch(request, env, ctx as never);
    }

    const context = new RouterContextProvider();
    (context as any).cloudflare = { env, ctx };
    try {
      const response = await requestHandler(request, context);
      if (!response.ok && response.status >= 500) {
        console.error("SSR FAILED:", response.status, request.url);
        const body = await response.clone().text();
        console.error("SSR BODY:", body.substring(0, 1000));
      }
      return response;
    } catch (error) {
      const err = error as { message?: string; stack?: string };
      console.error("WORKER ERROR:", err?.message || String(error), err?.stack);
      throw error;
    }
  },
};
