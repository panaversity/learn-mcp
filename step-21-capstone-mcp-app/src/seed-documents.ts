export type SeedDocument = {
  orgId: string;
  supplierId: string;
  documentId: string;
  documentTitle: string;
  passageKind: "contract_terms" | "return_policy" | "supplier_catalog";
  text: string;
};

export type SeedPassage = {
  orgId: string;
  supplierId: string;
  passageId: string;
  passageKind: SeedDocument["passageKind"];
  documentId: string;
  documentTitle: string;
  lineStart: number;
  lineEnd: number;
  content: string;
};

export const SEED_DOCUMENTS: SeedDocument[] = [
  {
    orgId: "stockroom-demo-a",
    supplierId: "sup-a1",
    documentId: "doc-acme-supply-contract",
    documentTitle: "Acme Parts Supply Agreement",
    passageKind: "contract_terms",
    text: [
      "Acme payment terms Net 30 days from invoice date.",
      "Acme delivery lead time 5 business days after purchase order.",
      "Acme minimum order quantity 10 units per purchase order.",
      "Acme quoted prices valid 30 calendar days."
    ].join("\n")
  },
  {
    orgId: "stockroom-demo-a",
    supplierId: "sup-a1",
    documentId: "doc-acme-return-policy",
    documentTitle: "Acme Parts Damaged Goods & Returns Policy",
    passageKind: "return_policy",
    text: [
      "Damaged goods with Acme Parts reported within 7 days.",
      "Acme defective goods replaced free of charge after inspection.",
      "Acme non damaged returns accepted within 30 days with approval.",
      "Acme restocking fee 15 percent applies to non damaged returns."
    ].join("\n")
  },
  {
    orgId: "stockroom-demo-a",
    supplierId: "sup-a1",
    documentId: "doc-acme-catalog",
    documentTitle: "Acme Parts Component Catalog",
    passageKind: "supplier_catalog",
    text: [
      "Acme USB-C Cable 1m SKU A-USB-C-1M price 3.50 USD.",
      "Acme 65W USB-C Charger SKU A-ADAPT-65W price 18.00 USD.",
      "Acme genuine cables and chargers for warehouse shelves."
    ].join("\n")
  },
  {
    orgId: "stockroom-demo-b",
    supplierId: "sup-b1",
    documentId: "doc-north-supply-contract",
    documentTitle: "North Supply Agreement",
    passageKind: "contract_terms",
    text: [
      "North payment terms Net 14 days from invoice.",
      "North shipping lead time 3 business days after order confirmation.",
      "North freight charges prepaid for orders over 200 USD.",
      "North rush orders require written confirmation before dispatch."
    ].join("\n")
  },
  {
    orgId: "stockroom-demo-b",
    supplierId: "sup-b1",
    documentId: "doc-north-return-policy",
    documentTitle: "North Supply Returns Policy",
    passageKind: "return_policy",
    text: [
      "North return items within 30 days to North Supply.",
      "North original packaging and unused condition required for returns.",
      "North credit within 14 days after warehouse receipt.",
      "North non damaged returns may carry handling fee."
    ].join("\n")
  },
  {
    orgId: "stockroom-demo-b",
    supplierId: "sup-b1",
    documentId: "doc-north-catalog",
    documentTitle: "North Supply Warehouse Catalog",
    passageKind: "supplier_catalog",
    text: [
      "North Work Gloves Medium SKU B-GLOVE-M price 4.25 USD.",
      "North Packing Tape Clear SKU B-TAPE-CLR price 1.10 USD.",
      "North warehouse supplies for packing and shipping."
    ].join("\n")
  },
  {
    orgId: "3IBezWWEa5BPrD9kTQDePajPTH2Ixbkp",
    supplierId: "sup-mb1",
    documentId: "doc-mb-supply-contract",
    documentTitle: "Acme Parts Supply Agreement",
    passageKind: "contract_terms",
    text: [
      "Acme payment terms Net 30 days from invoice date.",
      "Acme delivery lead time 5 business days after purchase order.",
      "Acme minimum order quantity 10 units per purchase order.",
      "Acme quoted prices valid 30 calendar days."
    ].join("\n")
  },
  {
    orgId: "3IBezWWEa5BPrD9kTQDePajPTH2Ixbkp",
    supplierId: "sup-mb1",
    documentId: "doc-mb-return-policy",
    documentTitle: "Acme Parts Damaged Goods & Returns Policy",
    passageKind: "return_policy",
    text: [
      "Damaged goods with Acme Parts reported within 7 days.",
      "Acme defective goods replaced free of charge after inspection.",
      "Acme non damaged returns accepted within 30 days with approval.",
      "Acme restocking fee 15 percent applies to non damaged returns."
    ].join("\n")
  },
  {
    orgId: "3IBezWWEa5BPrD9kTQDePajPTH2Ixbkp",
    supplierId: "sup-mb1",
    documentId: "doc-mb-catalog",
    documentTitle: "Acme Parts Component Catalog",
    passageKind: "supplier_catalog",
    text: [
      "Acme USB-C Cable 1m SKU MB-USB-C-1M price 3.50 USD.",
      "Acme 65W USB-C Charger SKU MB-ADAPT-65W price 18.00 USD.",
      "Acme USB-C Braided Cable 2m SKU MB-USB-C-2M price 5.20 USD.",
      "Acme USB-C to USB-A Adapter SKU MB-ADAPT-USB-A price 2.80 USD.",
      "Acme genuine cables and chargers for warehouse shelves."
    ].join("\n")
  },
  {
    orgId: "3IBezWWEa5BPrD9kTQDePajPTH2Ixbkp",
    supplierId: "sup-mb2",
    documentId: "doc-mb-brightvolt-contract",
    documentTitle: "BrightVolt Electronics Supply Agreement",
    passageKind: "contract_terms",
    text: [
      "BrightVolt payment terms Net 14 days from invoice date.",
      "BrightVolt delivery lead time 4 business days after purchase order.",
      "BrightVolt free freight on orders above 500 USD.",
      "BrightVolt prices valid for 45 calendar days from quote date."
    ].join("\n")
  },
  {
    orgId: "3IBezWWEa5BPrD9kTQDePajPTH2Ixbkp",
    supplierId: "sup-mb2",
    documentId: "doc-mb-brightvolt-return",
    documentTitle: "BrightVolt Electronics Warranty & Returns Policy",
    passageKind: "return_policy",
    text: [
      "BrightVolt dead on arrival units reported within 10 days.",
      "BrightVolt returns accepted within 30 days in sealed retail box.",
      "BrightVolt restocking fee 10 percent on opened non-defective items.",
      "BrightVolt replacement ships within 5 business days of RMA approval."
    ].join("\n")
  },
  {
    orgId: "3IBezWWEa5BPrD9kTQDePajPTH2Ixbkp",
    supplierId: "sup-mb3",
    documentId: "doc-mb-brightvolt-catalog",
    documentTitle: "BrightVolt Electronics Catalog",
    passageKind: "supplier_catalog",
    text: [
      "BrightVolt 100W GaN Charger SKU MB-GAN-100W price 32.00 USD.",
      "BrightVolt 20W Mini Charger SKU MB-CHR-20W price 7.50 USD.",
      "BrightVolt HDMI 2.1 Cable 2m SKU MB-HDMI-2M price 6.40 USD.",
      "BrightVolt Wireless Mouse SKU MB-MOUSE-W price 11.25 USD."
    ].join("\n")
  },
  {
    orgId: "3IBezWWEa5BPrD9kTQDePajPTH2Ixbkp",
    supplierId: "sup-mb3",
    documentId: "doc-mb-packright-contract",
    documentTitle: "PackRight Logistics Supply Agreement",
    passageKind: "contract_terms",
    text: [
      "PackRight payment terms Net 45 days from invoice date.",
      "PackRight delivery lead time 7 business days after order confirmation.",
      "PackRight minimum order quantity 25 rolls or cartons per SKU.",
      "PackRight pallet discount 5 percent on orders of 10 cartons or more."
    ].join("\n")
  },
  {
    orgId: "3IBezWWEa5BPrD9kTQDePajPTH2Ixbkp",
    supplierId: "sup-mb3",
    documentId: "doc-mb-packright-return",
    documentTitle: "PackRight Packaging Returns Policy",
    passageKind: "return_policy",
    text: [
      "PackRight unopened cartons returnable within 45 days.",
      "PackRight damaged cartons photographed and claimed within 5 days.",
      "PackRight custom printed tape non-returnable once production starts.",
      "PackRight credit notes issued within 10 business days."
    ].join("\n")
  },
  {
    orgId: "3IBezWWEa5BPrD9kTQDePajPTH2Ixbkp",
    supplierId: "sup-mb3",
    documentId: "doc-mb-packright-catalog",
    documentTitle: "PackRight Packaging Catalog",
    passageKind: "supplier_catalog",
    text: [
      "PackRight Clear Packing Tape SKU MB-TAPE-CLR price 1.15 USD.",
      "PackRight Kraft Shipping Boxes Medium SKU MB-BOX-M price 0.85 USD.",
      "PackRight Bubble Wrap Roll 50m SKU MB-BUBBLE-50M price 14.00 USD.",
      "PackRight Thermal Shipping Labels 4x6 SKU MB-LBL-4X6 price 9.60 USD."
    ].join("\n")
  },
  {
    orgId: "3IBezWWEa5BPrD9kTQDePajPTH2Ixbkp",
    supplierId: "sup-mb4",
    documentId: "doc-mb-safewear-contract",
    documentTitle: "SafeWear Industrial Supply Agreement",
    passageKind: "contract_terms",
    text: [
      "SafeWear payment terms Net 30 days from invoice date.",
      "SafeWear delivery lead time 10 business days after purchase order.",
      "SafeWear minimum order value 250 USD per purchase order.",
      "SafeWear safety certified stock reserved for confirmed orders."
    ].join("\n")
  },
  {
    orgId: "3IBezWWEa5BPrD9kTQDePajPTH2Ixbkp",
    supplierId: "sup-mb4",
    documentId: "doc-mb-safewear-return",
    documentTitle: "SafeWear Industrial Safety & Returns Policy",
    passageKind: "return_policy",
    text: [
      "SafeWear PPE returns accepted within 21 days unused with tags attached.",
      "SafeWear defective safety helmets replaced free within 12 months.",
      "SafeWear restocking fee 12 percent applies to sized clothing returns.",
      "SafeWear inspection certificate provided on request with delivery."
    ].join("\n")
  },
  {
    orgId: "3IBezWWEa5BPrD9kTQDePajPTH2Ixbkp",
    supplierId: "sup-mb4",
    documentId: "doc-mb-safewear-catalog",
    documentTitle: "SafeWear Industrial Catalog",
    passageKind: "supplier_catalog",
    text: [
      "SafeWear Nitrile Gloves Box 100 SKU MB-NITRILE-100 price 8.40 USD.",
      "SafeWear Cut Resistant Gloves Medium SKU MB-GLOVE-CUT-M price 4.80 USD.",
      "SafeWear Safety Helmet White SKU MB-HELMET-WHT price 16.50 USD.",
      "SafeWear Anti-Fog Safety Glasses SKU MB-GLASS-AF price 3.90 USD."
    ].join("\n")
  }
];

export function buildSeedPassages(documents: SeedDocument[] = SEED_DOCUMENTS): SeedPassage[] {
  const passages: SeedPassage[] = [];
  for (const document of documents) {
    const lines = document.text.split(/\r?\n/);
    lines.forEach((rawLine, index) => {
      const content = rawLine.trim();
      if (!content) return;
      const lineNumber = index + 1;
      passages.push({
        orgId: document.orgId,
        supplierId: document.supplierId,
        passageId: `${document.documentId}-L${lineNumber}`,
        passageKind: document.passageKind,
        documentId: document.documentId,
        documentTitle: document.documentTitle,
        lineStart: lineNumber,
        lineEnd: lineNumber,
        content
      });
    });
  }
  return passages;
}
