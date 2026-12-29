export interface QueueNames {
  imports: string;
  importsDlq: string;
  events: string;
  eventsDlq: string;
}

export function queueNames(suffix = ""): QueueNames {
  const base = `learn-mcp-step-21${suffix}`;
  return {
    imports: `${base}-inventory-imports`,
    importsDlq: `${base}-inventory-imports-dlq`,
    events: `${base}-events`,
    eventsDlq: `${base}-events-dlq`,
  };
}
