import policies from "../policies/demo-policies.json";

/**
 * Step 08: the sample policies, and the two tiers that give them different
 * numbers.
 *
 * Each company keeps its own documents, so the same question gets a different
 * rule in two companies. The sample set shows that with the one number a client
 * cares about most: the discount limit. A shared-tier company may give up to
 * 10% on a first order; an enterprise-tier company allows 5%. Both are stored in
 * their own rows under their own company, so neither can read the other.
 */

export type PolicyDocument = {
  document_id: string;
  title: string;
  content: string;
};

export type PolicyTier = "standard" | "enterprise";

export const POLICY_TIERS = ["standard", "enterprise"] as const;

export const POLICY_LIMITS: Record<PolicyTier, string> = {
  standard: "10%",
  enterprise: "5%",
};

type PolicyFile = {
  documents: { document_id: string; title: string; content: string }[];
  product_descriptions: { name: string; description: string }[];
};

const file = policies as PolicyFile;

/** The documents for one tier, with its own discount limit filled in. */
export function policyDocuments(tier: PolicyTier): PolicyDocument[] {
  return file.documents.map((document) => ({
    document_id: document.document_id,
    title: document.title,
    content: document.content.replaceAll("{{discount_limit}}", POLICY_LIMITS[tier]),
  }));
}

/** Product descriptions, so a catalogue can be searched by meaning too. */
export function productDescriptions(): { name: string; description: string }[] {
  return file.product_descriptions;
}

/** What a product is embedded as: its name, then what it is for. */
export function productEmbeddingText(name: string, description: string): string {
  return `${name}: ${description}`;
}
