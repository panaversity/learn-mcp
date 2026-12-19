import { useRef } from "react";
import { useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import type { CallToolResult } from "@modelcontextprotocol/server";

export const APP_INFO = { name: "Stockroom widget", version: "0.1.0" };

// Wraps the standard useApp hook: keeps the latest tool-result handler in a ref,
// because useApp only reads its options on mount, and applies the host's styles.
export function useWidgetApp(onToolResult: (result: CallToolResult) => void) {
  const handler = useRef(onToolResult);
  handler.current = onToolResult;

  const state = useApp({
    appInfo: APP_INFO,
    capabilities: {},
    autoResize: true,
    onAppCreated: (app) => {
      app.ontoolresult = (result) => handler.current(result);
    }
  });

  useHostStyles(state.app, state.app?.getHostContext());
  return state;
}
