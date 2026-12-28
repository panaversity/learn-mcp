import { writeFileSync } from "node:fs";
const cases = [
 ["sales-over-time", "How much revenue did we make by month?", "Show monthly sales trends", "get_dashboard_kpis", ["kpi-card","sales-chart"]],
 ["recent-orders", "List our newest orders", "What orders came in recently?", "list_orders", ["orders-table"]],
 ["top-products", "Rank products by sales", "Which items sold best?", "answer_business_question", ["sales-report","sales-chart"]],
 ["best-customers", "Which customers spend the most?", "Rank customers by revenue", "answer_business_question", ["sales-report","sales-chart"]],
 ["category-performance", "Compare revenue by category", "Show category sales results", "answer_business_question", ["sales-report"]],
 ["city-performance", "Which cities generate the most sales?", "Compare revenue across cities", "answer_business_question", ["sales-report"]],
 ["order-value", "What is our average order value?", "Calculate mean sales per order", "answer_business_question", ["sales-report"]],
 ["repeat-customers", "Find customers who bought more than once", "Show repeat buyers", "answer_business_question", ["sales-report"]],
 ["create-order", "Create an order for customer C104", "I need to place a new customer order", "create_order", ["order-form"]],
 ["sales-review", "Prepare a monthly sales review", "Review this month's sales and recent orders", "get_dashboard_kpis", ["kpi-card","sales-chart","orders-table","sales-report"]],
];
const prompts = cases.flatMap(([id, first, second, expected_tool, expected_widgets]) => [first, second].map((prompt, i) => ({ id:`${id}-${i+1}`, prompt, expected_tool, expected_widgets })));
writeFileSync(new URL("./dashboard-intents.json", import.meta.url), JSON.stringify({description:"Routing targets for a later manual Claude and ChatGPT pass. These are expected outputs, not measured client results.",prompts}, null, 2)+"\n");
