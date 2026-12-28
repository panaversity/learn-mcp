export interface HostContextApp {
  getHostContext(): { theme?: string } | undefined;
  addEventListener(type: "hostcontextchanged", listener: () => void): void;
  removeEventListener(type: "hostcontextchanged", listener: () => void): void;
}

export interface ThemeRoot { dataset: { theme?: string } }

export function applyHostTheme(app: HostContextApp, root: ThemeRoot): () => void {
  const apply = () => {
    const theme = app.getHostContext()?.theme;
    root.dataset.theme = theme === "dark" ? "dark" : "light";
  };
  app.addEventListener("hostcontextchanged", apply);
  apply();
  return () => app.removeEventListener("hostcontextchanged", apply);
}
