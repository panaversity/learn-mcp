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

/**
 * Connect to the host and keep the latest tool result.
 *
 * `useApp` creates the `App` instance, performs the `ui/initialize` handshake and
 * reconnects when the host moves the widget (for example into fullscreen). The
 * handlers are registered before the handshake finishes, so the first result is
 * never missed.
 */
export function useWidget(name: string): WidgetState {
  const [payload, setPayload] = useState<WidgetPayload | null>(null);
  const [theme, setTheme] = useState("light");

  const { app, isConnected, error } = useApp({
    appInfo: { name, version: "1.0.0" },
    capabilities: {},
    onAppCreated: (created) => {
      // The host sends the tool's result here, once per call.
      created.ontoolresult = (result) => setPayload(readPayload(result));
      created.onhostcontextchanged = (context) => {
        if (context.theme) setTheme(context.theme);
      };
    },
  });

  // The first host context arrives with the handshake, before any tool result.
  useEffect(() => {
    const context = app?.getHostContext();
    if (context?.theme) setTheme(context.theme);
  }, [app]);

  // One attribute on <html> is all the CSS needs to follow the host's theme.
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  return { app, isConnected, error, payload };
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
  if (!state.isConnected) return <p className="note">Connecting…</p>;
  if (!state.payload) return <p className="note">Waiting for the result…</p>;
  return <>{children}</>;
}
