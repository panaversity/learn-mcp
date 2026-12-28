import { useEffect, useState } from "react";
import { useApp, useHostStyles, type App } from "@modelcontextprotocol/ext-apps/react";

/**
 * The one hook every Stockroom widget starts with. It connects to the host
 * through the standard MCP Apps bridge (no Claude-only or ChatGPT-only API),
 * applies the host's theme, colours and fonts, and hands the widget the
 * tool's structured result as soon as the host sends it.
 *
 * T is the tool's outputSchema type: the widget reads structuredContent,
 * the same data the model sees, so widget and text answer never disagree.
 */
export interface StockroomApp<T> {
  app: App | null;
  /** The tool's structuredContent, or null until the host sends the result. */
  data: T | null;
  /** The arguments the model called the tool with (for follow-up calls such as the next page). */
  input: Record<string, unknown> | null;
  /** A recoverable error to show: the tool failed, or the bridge didn't connect. */
  error: string | null;
}

export function useStockroomApp<T>(name: string): StockroomApp<T> {
  const [data, setData] = useState<T | null>(null);
  const [input, setInput] = useState<Record<string, unknown> | null>(null);
  const [toolError, setToolError] = useState<string | null>(null);

  const { app, error } = useApp({
    appInfo: { name, version: "0.9.0" },
    capabilities: {},
    // Handlers must be set before the app connects, or the first result is missed.
    onAppCreated: (created) => {
      created.ontoolinput = (params) => setInput(params.arguments ?? {});
      created.ontoolresult = (result) => {
        if (result.isError) {
          setToolError(firstText(result.content) ?? "The tool returned an error.");
          return;
        }
        setToolError(null);
        setData((result.structuredContent ?? null) as T | null);
      };
    },
  });

  // Host CSS variables (colours, fonts, radius) and light or dark theme.
  useHostStyles(app, app?.getHostContext());

  // Follow the host's theme for anything our own CSS decides.
  useEffect(() => {
    if (!app) return;
    const apply = () => {
      const theme = app.getHostContext()?.theme ?? "light";
      document.documentElement.dataset.theme = theme;
      document.documentElement.style.colorScheme = theme;
    };
    apply();
    const previous = app.onhostcontextchanged;
    app.onhostcontextchanged = (params) => {
      previous?.(params);
      apply();
    };
  }, [app]);

  return { app, data, input, error: toolError ?? (error ? error.message : null) };
}

/** The first text block of a tool result, used for error messages. */
export function firstText(content: unknown): string | null {
  if (!Array.isArray(content)) return null;
  for (const block of content) {
    if (block && typeof block === "object" && (block as { type?: unknown }).type === "text") {
      const text = (block as { text?: unknown }).text;
      if (typeof text === "string") return text;
    }
  }
  return null;
}
