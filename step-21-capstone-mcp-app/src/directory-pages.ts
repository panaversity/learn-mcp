const pages = {
  privacy: {
    title: "Stockroom Inventory privacy information",
    paragraphs: [
      "Stockroom Inventory connects signed-in staff to their company's inventory and purchasing records through their chosen MCP client.",
      "The service processes account and company identifiers, inventory records, purchase orders and activity records to provide its tools. Your MCP client may also process tool results under its own policies.",
      "For questions about access, retention or deletion, contact your company's Stockroom administrator. The operator must supply its final contact details and retention policy before public release."
    ]
  },
  terms: {
    title: "Stockroom Inventory service information",
    paragraphs: [
      "Stockroom Inventory is intended for authorized company staff to manage inventory and purchasing records.",
      "Review purchase orders and other consequential changes before confirming them. Your company's plan determines its monthly usage allowance.",
      "Commercial terms, support contacts and service commitments must be agreed with the operator before production use."
    ]
  }
} as const;

export function directoryPage(kind: keyof typeof pages): Response {
  const page = pages[kind];
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${page.title}</title></head><body style="font-family:system-ui;max-width:48rem;margin:3rem auto;padding:0 1rem;line-height:1.6"><main><h1>${page.title}</h1>${page.paragraphs.map((paragraph) => `<p>${paragraph}</p>`).join("")}</main></body></html>`;
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
}
