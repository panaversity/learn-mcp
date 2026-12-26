/**
 * Queue names for one deployment.
 *
 * Every environment of this Worker gets its own queues, because a queue has
 * exactly one consumer: a shared name would let one environment's consumer
 * take another environment's messages. The suffix is the DEPLOY_ENV text
 * binding ("" for development, "-staging", "-production"), and
 * cloudflare.config.ts uses the same helper, so the deployed queues and the
 * names the code compares can never drift apart.
 */
export function queueNames(deployEnv: string): {
  imports: string;
  importsDlq: string;
  events: string;
  eventsDlq: string;
} {
  const base = `learn-mcp-step-19${deployEnv}`;
  return {
    imports: `${base}-order-imports`,
    importsDlq: `${base}-order-imports-dlq`,
    events: `${base}-events`,
    eventsDlq: `${base}-events-dlq`
  };
}
