import { describe, expect, it, vi } from "vitest";
import { applyHostTheme, type HostContextApp } from "../widgets/theme.js";
import { esc } from "../widgets/safe-html.js";

describe("portable MCP Apps widget helpers", () => {
  it("follows the host theme initially and when it changes", () => {
    let theme: string | undefined = "dark";
    let onChange: (() => void) | undefined;
    const app: HostContextApp = {
      getHostContext: () => ({ theme }),
      addEventListener: (_type, listener) => { onChange = listener; },
      removeEventListener: (_type, listener) => { if (onChange === listener) onChange = undefined; },
    };
    const root: { dataset: { theme?: string } } = { dataset: {} };

    const cleanup = applyHostTheme(app, root);
    expect(root.dataset.theme).toBe("dark");

    theme = "light";
    onChange?.();
    expect(root.dataset.theme).toBe("light");

    cleanup();
    expect(onChange).toBeUndefined();
  });

  it("defaults unknown host themes to light", () => {
    const app: HostContextApp = {
      getHostContext: () => undefined,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    const root: { dataset: { theme?: string } } = { dataset: {} };

    applyHostTheme(app, root);
    expect(root.dataset.theme).toBe("light");
  });

  it("escapes untrusted text before inserting it into widget markup", () => {
    expect(esc(`<img src=x onerror='alert(1)'>&"`))
      .toBe("&lt;img src=x onerror=&#39;alert(1)&#39;&gt;&amp;&quot;");
  });
});

describe("toolResultData (MCP Apps toolresult extraction)", () => {
  it("prefers structuredContent over a plain-text summary in content[0]", () => {
    const params = {
      content: [{ type: "text", text: "20 order(s); more available (use next_cursor)." }],
      structuredContent: { orders: [{ order_id: "ord_1" }], next_cursor: null },
    };
    expect(toolResultData(params)).toEqual({ orders: [{ order_id: "ord_1" }], next_cursor: null });
  });

  it("falls back to JSON in content[0].text when structuredContent is absent", () => {
    expect(toolResultData({ content: [{ type: "text", text: '{"groups":[]}' }] })).toEqual({ groups: [] });
  });

  it("returns {} for a non-JSON text summary or empty result", () => {
    expect(toolResultData({ content: [{ type: "text", text: "Summary by month: 0 group(s)." }] })).toEqual({});
    expect(toolResultData({})).toEqual({});
    expect(toolResultData(null)).toEqual({});
  });
});


import { toolResultData } from "../widgets/tool-result.js";

describe("toolResultData (MCP Apps toolresult extraction)", () => {
  it("prefers structuredContent over a plain-text summary in content[0]", () => {
    const params = {
      content: [{ type: "text", text: "20 order(s); more available (use next_cursor)." }],
      structuredContent: { orders: [{ order_id: "ord_1" }], next_cursor: null },
    };
    expect(toolResultData(params)).toEqual({ orders: [{ order_id: "ord_1" }], next_cursor: null });
  });

  it("falls back to JSON in content[0].text when structuredContent is absent", () => {
    expect(toolResultData({ content: [{ type: "text", text: '{"groups":[]}' }] })).toEqual({ groups: [] });
  });

  it("returns {} for a non-JSON text summary or empty result", () => {
    expect(toolResultData({ content: [{ type: "text", text: "Summary by month: 0 group(s)." }] })).toEqual({});
    expect(toolResultData({})).toEqual({});
    expect(toolResultData(null)).toEqual({});
  });
});
