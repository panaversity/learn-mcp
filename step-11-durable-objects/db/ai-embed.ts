// Embeds text with the same model the deployed Worker uses
// (@cf/baai/bge-m3), but from a plain Node script - there's no AI
// binding outside a Worker, so this calls Workers AI's REST API
// directly instead (the documented way to run a model from outside
// Cloudflare's runtime). The question and every passage it's compared
// against must come from this exact call, never a different model or
// a hand-rolled vector, or cosine distance between them means nothing.
export const EMBEDDING_DIMENSIONS = 1024;

export async function embedWithWorkersAi(
  accountId: string,
  apiToken: string,
  text: string,
): Promise<number[]> {
  const response = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/@cf/baai/bge-m3`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ text: [text] }),
    },
  );
  const body = (await response.json()) as {
    success: boolean;
    errors?: Array<{ message: string }>;
    result?: { data: number[][] };
  };
  if (!body.success || !body.result) {
    throw new Error(`Workers AI embedding request failed: ${JSON.stringify(body.errors)}`);
  }
  const vector = body.result.data[0];
  if (!vector || vector.length !== EMBEDDING_DIMENSIONS) {
    throw new Error(`bge-m3 returned a ${vector?.length ?? 0}-dimension vector, expected ${EMBEDDING_DIMENSIONS}.`);
  }
  return vector;
}
