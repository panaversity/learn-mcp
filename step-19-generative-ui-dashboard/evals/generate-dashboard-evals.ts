import { DASHBOARD_INTENTS } from "../src/dashboard-intents.js";
const variations = [
 ["How much revenue did we make by month?", "Show monthly sales trends", "Break down revenue across the months", "Plot this year's sales by month", "Give me monthly revenue totals"],
 ["List our newest orders", "What orders came in recently?", "Show the latest customer orders", "Open recent orders", "Give me the newest order list"],
 ["Rank products by sales", "Which items sold best?", "Show our top revenue products", "What products led sales this quarter?", "Compare best-selling products"],
 ["Which customers spend the most?", "Rank customers by revenue", "Show our highest-value buyers", "Who are the best accounts?", "Find top customers by sales"],
];
const intentIds = ["sales-over-time","recent-orders","top-products","best-customers"];
const intents = DASHBOARD_INTENTS;
const prompts = variations.flatMap((group, i) => group.map((prompt, j) => {
 const intent = intents.find((x) => x.id === intentIds[i])!;
 return { id: `${intent.id}-${j+1}`, prompt, expected_tool: intent.tool, expected_widgets: intent.widgets };
}));
// Second pass covers remaining six mappings and provides a second phrase for the first four.
const rest = intents.slice(4);
for (const [i, intent] of rest.entries()) prompts.push({ id: `${intent.id}-1`, prompt: intent.example, expected_tool: intent.tool, expected_widgets: intent.widgets });
for (const [i, intent] of intents.slice(0,4).entries()) prompts.push({ id: `${intent.id}-6`, prompt: `For the review, ${intent.example.toLowerCase()}`, expected_tool: intent.tool, expected_widgets: intent.widgets });
await Bun.write("evals/dashboard-intents.json", JSON.stringify({ description: "20 realistic routing prompts; expected outputs are test targets, not measured client results.", prompts }, null, 2) + "\n");
