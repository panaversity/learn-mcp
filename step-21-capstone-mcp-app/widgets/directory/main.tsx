import { useState } from "react";
import { createRoot } from "react-dom/client";
import { useWidgetApp } from "../shared/app";
import { Fallback, Notice, WidgetFrame } from "../shared/components";
import { readStructured, textOf } from "../shared/read";
import "../shared/styles.css";

type DirectoryView = { name: string; summary: string; capabilities: string[]; widgets: Array<{ name: string; uri: string }>; reviewPack: string[] };
function readDirectory(raw: Record<string, unknown>): DirectoryView | null {
  if (typeof raw.name !== "string" || typeof raw.summary !== "string" || !Array.isArray(raw.capabilities) || !Array.isArray(raw.widgets) || !Array.isArray(raw.reviewPack)) return null;
  return { name: raw.name, summary: raw.summary, capabilities: raw.capabilities.filter((v): v is string => typeof v === "string"), reviewPack: raw.reviewPack.filter((v): v is string => typeof v === "string"), widgets: raw.widgets.filter((v): v is { name: string; uri: string } => Boolean(v && typeof v.name === "string" && typeof v.uri === "string")) };
}
function DirectoryCard() {
  const [view, setView] = useState<DirectoryView | null>(null);
  const [fallback, setFallback] = useState<string | null>(null);
  const { isConnected, error } = useWidgetApp((result) => {
    const next = readStructured(result, readDirectory);
    setView(next); setFallback(next ? null : textOf(result) ?? "No directory data available.");
  });
  if (error) return <Notice tone="error">Could not connect: {error.message}</Notice>;
  if (!isConnected) return <Notice>Connecting to the host...</Notice>;
  if (fallback) return <Fallback text={fallback} />;
  if (!view) return <Notice>Waiting for directory details...</Notice>;
  return <WidgetFrame title={view.name} subtitle="Directory submission pack" label="Directory listing">
    <p>{view.summary}</p>
    <h2>Capabilities</h2><ul>{view.capabilities.map((item) => <li key={item}>{item}</li>)}</ul>
    <h2>Available screens</h2><ul>{view.widgets.map((item) => <li key={item.uri}>{item.name} <code>{item.uri}</code></li>)}</ul>
    <h2>Review materials</h2><ul>{view.reviewPack.map((item) => <li key={item}>{item}</li>)}</ul>
  </WidgetFrame>;
}
const root = document.getElementById("root");
if (!root) throw new Error("Widget root element is missing.");
createRoot(root).render(<DirectoryCard />);
