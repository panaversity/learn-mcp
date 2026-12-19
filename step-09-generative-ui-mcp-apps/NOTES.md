https://learn-mcp-step-09.bashartc14.workers.dev/mcp

Reflection:
- What I learned: MCP Apps are ordinary MCP resources - a tool points at a ui:// resource with _meta.ui.resourceUri, and the widget receives the tool result through the host.
- What was hard and how I got past it: keeping every widget self-contained, because a shared Vite chunk cannot be fetched inside the sandboxed iframe; I got past it by building each widget separately and inlining its JS and CSS into one HTML file.
- What I will learn next on my own: how to test the widgets across Claude and ChatGPT, and how to write tool descriptions that make the model choose the right screen.
