// Shared CSS every widget in the library builds on, so the five widget
// types (table, chart, form, kpi-card, report) read as one system
// instead of five independently-styled ones. The actual values come
// from the host via useHostStyles (see useWidgetData.ts) - the literal
// fallbacks after each var's comma are only what renders before that
// resolves, or in a host that never sets them.
export const BASE_STYLES = `
  html, body { margin: 0; background: transparent; color-scheme: light dark; font-family: system-ui, sans-serif; }
  #root { padding: 10px; font-size: 13px; color: var(--color-text-primary, #0f1111); }
  .state { padding: 12px; color: var(--color-text-secondary, #5a6270); font-size: 13px; }
`;

// Call once per widget entry file, after its own widget-specific CSS,
// so BASE_STYLES's rules come first and the widget's own rules can
// still override them (plain CSS source-order cascade, nothing fancier
// needed for a handful of small stylesheets).
export function injectStyle(widgetStyles: string): void {
  const styleTag = document.createElement("style");
  styleTag.textContent = BASE_STYLES + widgetStyles;
  document.head.appendChild(styleTag);
}
