/**
 * Shared plumbing for every widget.
 *
 * A widget is a plain web page inside a sandboxed iframe. It cannot call the
 * server directly, so it talks to the host (Claude, ChatGPT) over postMessage
 * using the standard `App` class from `@modelcontextprotocol/ext-apps`. This file
 * wraps that class in one React hook so each widget only deals with its data.
 *
 * Nothing here is client-specific: the same code runs in Claude and in ChatGPT.
 */
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { useApp } from "@modelcontextprotocol/ext-apps/react";

/** The data half of a tool result. The host also sends the text content. */
export type WidgetPayload = Record<string, unknown>;

/**
 * A development-only preview hook.
 *
 * In Claude or ChatGPT a widget is handed its data by the host. To look at a
 * screen on its own (and to check a layout change without a chat), the build can
 * inject `window.__STOCKROOM_PREVIEW__`; when it is present, the widget draws
 * that payload instead of waiting. It is undefined in a real host, so the
 * deployed page never uses it.
 */
declare global {
  interface Window {
    __STOCKROOM_PREVIEW__?: WidgetPayload;
  }
}

const previewPayload = (): WidgetPayload | null =>
  typeof window === "undefined" ? null : (window.__STOCKROOM_PREVIEW__ ?? null);

/**
 * Read the structured content of a tool result.
 *
 * Tools return `structuredContent` for the widget and short markdown for the
 * model. The markdown fallback keeps a widget useful if a host forwards only
 * text, and returns null when there is nothing to draw.
 */
export function readPayload(result: unknown): WidgetPayload | null {
  const structured = (result as { structuredContent?: unknown } | null)?.structuredContent;
  if (structured && typeof structured === "object") return structured as WidgetPayload;

  const content = (result as { content?: { type: string; text?: string }[] } | null)?.content;
  const text = content?.find((block) => block.type === "text")?.text;
  if (!text) return null;

  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === "object") return parsed as WidgetPayload;
  } catch {
    // The tool's text is a markdown table for the model, not JSON. Nothing to draw.
  }
  return null;
}

export type WidgetState = {
  /** The connection to the host. Use it to call tools back or send a message. */
  app: ReturnType<typeof useApp>["app"];
  isConnected: boolean;
  error: Error | null;
  payload: WidgetPayload | null;
};

// ---------------------------------------------------------------------------
// Theme
//
// A widget follows the host's theme by default, and a person can override it
// with the toggle in the header. The choice is kept in memory only: the iframe
// is sandboxed without same-origin access, so `localStorage` throws there, and a
// theme that needs storage would break the page.
// ---------------------------------------------------------------------------

export type Theme = "light" | "dark";

/** Set once the person presses the toggle; from then on the host is ignored. */
let chosenTheme: Theme | null = null;
let currentTheme: Theme = "light";
const themeListeners = new Set<(theme: Theme) => void>();

function paintTheme(theme: Theme) {
  currentTheme = theme;
  document.documentElement.dataset.theme = theme;
  for (const listener of themeListeners) listener(theme);
}

/** The host's theme, unless the person has already chosen one. No host context
 * (a preview, or a host that never sends one) means the light theme. */
export function applyHostTheme(theme: string | undefined): void {
  if (chosenTheme) return;
  paintTheme(theme === "dark" ? "dark" : "light");
}

export function useTheme(): { theme: Theme; toggle: () => void } {
  const [theme, setTheme] = useState<Theme>(currentTheme);

  useEffect(() => {
    themeListeners.add(setTheme);
    return () => {
      themeListeners.delete(setTheme);
    };
  }, []);

  const toggle = () => {
    chosenTheme = currentTheme === "dark" ? "light" : "dark";
    paintTheme(chosenTheme);
  };

  return { theme, toggle };
}

/**
 * Connect to the host and keep the latest tool result.
 *
 * `useApp` creates the `App` instance, performs the `ui/initialize` handshake and
 * reconnects when the host moves the widget (for example into fullscreen). The
 * handlers are registered before the handshake finishes, so the first result is
 * never missed.
 */
export function useWidget(name: string): WidgetState {
  const preview = previewPayload();
  const [payload, setPayload] = useState<WidgetPayload | null>(preview);

  const { app, isConnected, error } = useApp({
    appInfo: { name, version: "1.0.0" },
    capabilities: {},
    onAppCreated: (created) => {
      // The host sends the tool's result here, once per call.
      created.ontoolresult = (result) => setPayload(readPayload(result));
      created.onhostcontextchanged = (context) => applyHostTheme(context.theme);
    },
  });

  // The first host context arrives with the handshake, before any tool result.
  useEffect(() => {
    applyHostTheme(app?.getHostContext()?.theme);
  }, [app]);

  // A preview has no host to connect to, so it counts as connected and the
  // host handshake's failure is not a reason to hide the sample data.
  return { app, isConnected: isConnected || preview !== null, error: preview ? null : error, payload };
}

/** Money as the sales data stores it: a number with two decimals, in dollars. */
export function money(value: unknown): string {
  const number = Number(value);
  if (!Number.isFinite(number)) return "—";
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(number);
}

/** A whole number with thousands separators. */
export function count(value: unknown): string {
  const number = Number(value);
  if (!Number.isFinite(number)) return "—";
  return new Intl.NumberFormat("en-US").format(number);
}

/** The company name is in every tool result, so every screen can say whose data it is. */
export function companyOf(payload: WidgetPayload | null): string {
  const company = payload?.company;
  return typeof company === "string" ? company : "";
}

/**
 * A shape of the page that is about to arrive.
 *
 * A skeleton beats the words "Connecting…" because the layout does not jump
 * when the data lands: the eye already knows where the numbers will be. It is a
 * few CSS bars, so it costs nothing and needs no library.
 */
function Skeleton() {
  return (
    <div className="skeleton" aria-hidden="true">
      <div className="skeleton-kpis">
        <span />
        <span />
        <span />
      </div>
      <div className="skeleton-rows">
        <span />
        <span />
        <span />
        <span />
      </div>
    </div>
  );
}

/** The states every widget shares: connecting, failed, waiting, empty. */
export function WidgetStatus({
  state,
  children,
}: {
  state: WidgetState;
  children?: ReactNode;
}) {
  if (state.error) {
    return (
      <p className="note error">
        This screen could not reach the chat: {state.error.message}
      </p>
    );
  }
  if (!state.isConnected || !state.payload) return <Skeleton />;
  return <>{children}</>;
}
