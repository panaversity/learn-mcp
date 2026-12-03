// A plain TS string, not a .md file read at build time - this project
// runs in Cloudflare Workers, with no filesystem to read a .md from at
// request time, so the skill's content is just a module-level
// constant, the same way widget HTML is generated into a string
// rather than read from disk.
export const MONTHLY_SALES_REVIEW_SKILL_MD = `---
name: monthly-sales-review
description: Prepare a monthly sales review for the signed-in company - pull the right numbers with get_sales_summary and list_orders, show them with the right widget, and write a short narrative summary with concrete recommendations grounded in the real figures.
---

# Monthly sales review

Use this for a full review, where the user wants the trend and the
story behind it. For a single "how are we doing" glance with no detail
wanted, call \`get_dashboard_overview\` directly instead (it renders a
KPI card, not a chart) - this skill is for when more than a glance is
asked for.

## Steps

1. Call \`get_sales_summary\` with \`groupBy: "month"\` first. This both
   answers the trend question and renders as a chart, so the user sees
   the shape of the data immediately.
2. If the user asked about a specific month, or the chart shows a month
   worth explaining, call \`list_orders\` with that month's \`fromDate\`/
   \`toDate\` to see the actual orders behind the number (it renders as
   a table) - don't guess at what drove a spike or a dip.
3. If the user wants product- or customer-level detail, call
   \`get_sales_summary\` again with \`groupBy: "product"\` or
   \`"customer"\`, or \`answer_business_question\` for one of its named
   questions (averages, largest order, revenue by city or category).
4. Write a short narrative summary after the widget, not instead of it:
   - Name the actual trend (up, down, flat, or volatile) using the real
     numbers you just pulled - never a plausible-sounding guess.
   - Call out the highest and lowest months by name.
   - Give one or two concrete, specific recommendations grounded in
     what the data actually shows (e.g. "May and June both relied on a
     single large order - worth checking whether that's repeatable"),
     not generic sales advice that would apply to any company.
5. If this company has its own playbook (see the company-playbook
   skill, when it's listed), check whether any sign-off step there
   applies before suggesting an action - a company's own process takes
   priority over a generic recommendation.

## What not to do

- Don't fabricate a trend, a number, or a cause you haven't actually
  queried for - every claim in the summary must trace back to a real
  tool call in this same conversation.
- Don't skip the widget and just describe the numbers in text - the
  whole point of this skill is pairing the chart with the narrative,
  not replacing one with the other.
`;
