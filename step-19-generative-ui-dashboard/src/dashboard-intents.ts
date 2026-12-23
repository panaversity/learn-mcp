export const DASHBOARD_INTENTS = [
 { id:"sales-over-time", example:"Show monthly revenue this year", tool:"get_dashboard_kpis", supportingTools:["get_sales_summary"], widgets:["kpi-card","sales-chart"], skill:"monthly-sales-review" },
 { id:"recent-orders", example:"Show me the latest orders", tool:"list_orders", widgets:["orders-table"], skill:"monthly-sales-review" },
 { id:"top-products", example:"Which products earned the most last quarter?", tool:"answer_business_question", supportingTools:["get_sales_summary"], widgets:["sales-report","sales-chart"], skill:"monthly-sales-review" },
 { id:"best-customers", example:"Who are our best customers?", tool:"answer_business_question", supportingTools:["get_sales_summary"], widgets:["sales-report","sales-chart"], skill:"monthly-sales-review" },
 { id:"category-performance", example:"Compare revenue by category", tool:"answer_business_question", widgets:["sales-report"], skill:"monthly-sales-review" },
 { id:"city-performance", example:"Which cities generate the most sales?", tool:"answer_business_question", widgets:["sales-report"], skill:"monthly-sales-review" },
 { id:"order-value", example:"What is our average order value?", tool:"answer_business_question", widgets:["sales-report"], skill:"monthly-sales-review" },
 { id:"repeat-customers", example:"Find customers who ordered more than once", tool:"answer_business_question", widgets:["sales-report"], skill:"monthly-sales-review" },
 { id:"create-order", example:"Create an order for customer C104", tool:"create_order", widgets:["order-form"], skill:"monthly-sales-review" },
 { id:"sales-review", example:"Prepare a monthly sales review with recommendations", tool:"get_dashboard_kpis", supportingTools:["get_sales_summary","list_orders","answer_business_question"], widgets:["kpi-card","sales-chart","orders-table","sales-report"], skill:"monthly-sales-review" },
] as const;
