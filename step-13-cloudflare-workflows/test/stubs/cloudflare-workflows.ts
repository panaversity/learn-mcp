// Node-only stub for the Workers runtime module `cloudflare:workflows`.
// Only the error class used at module load by the Workflow file needs to exist in Node tests.
export class NonRetryableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NonRetryableError";
  }
}
