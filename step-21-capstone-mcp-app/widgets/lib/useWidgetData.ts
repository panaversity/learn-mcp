import { useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import type { App } from "@modelcontextprotocol/ext-apps/react";
import { useState } from "react";

// The connect -> wait-for-tool-result -> render sequence every widget
// in this library follows. Pulled out because all three original
// widgets (orders-table, sales-chart, order-form) wrote this same
// useApp + ontoolresult + useHostStyles boilerplate by hand.
export type WidgetStatus = "connecting" | "error" | "waiting" | "ready";

export interface WidgetDataState<T> {
  status: WidgetStatus;
  error: Error | null;
  data: T | null;
  app: App | null;
}

// appName should match the widget's own component name (e.g. "Table",
// "SalesChart") - it only identifies this app instance to the host,
// it isn't shown to the end user.
export function useWidgetData<T>(appName: string): WidgetDataState<T> {
  const [data, setData] = useState<T | null>(null);

  const { app, isConnected, error } = useApp({
    appInfo: { name: appName, version: "1.0.0" },
    capabilities: {},
    onAppCreated: (app) => {
      // structuredContent is the tool's own typed result object - read
      // that directly rather than re-parsing the human-readable text
      // content, which is a summary string, not JSON.
      app.ontoolresult = ({ structuredContent }) => {
        if (structuredContent) setData(structuredContent as T);
      };
    },
  });

  useHostStyles(app, app?.getHostContext());

  let status: WidgetStatus;
  if (error) status = "error";
  else if (!isConnected) status = "connecting";
  else if (!data) status = "waiting";
  else status = "ready";

  return { status, error, data, app };
}
