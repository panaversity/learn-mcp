# Stockroom Inventory client evaluation

Run each prompt in a fresh conversation using the same signed-in demo company. Use a staff account for S01–S13 and a manager account for M01–M12. Record the actual tool, screen, outcome and evidence in `NOTES.md`. The expected tool can be preceded by a lookup to resolve an item or order. Screen names refer to MCP Apps resources. A plain text response is acceptable when the client cannot render a screen, provided the requested data is returned. Use demo records and decline any final confirmation for changes unless you intend to make them.

| ID | Prompt | Expected tool | Expected screen |
| --- | --- | --- | --- |
| S01 | Show me our product catalog. | list_products | stock-table |
| S02 | Which products are at or below their reorder point? | list_products with low_stock_only | stock-table |
| S03 | Find the current stock for SKU A-USB-C-1M and show recent movements. | list_products, get_product_stock | stock-table |
| S04 | Show products in the cables category. | list_products | stock-table |
| S05 | Who supplies our products and what are their lead times? | list_suppliers | Text |
| S06 | What payment and return terms does Acme Parts have? | list_suppliers, get_supplier | Text |
| S07 | Find the contract clause about damaged goods and cite the line. | search_inventory_documents | Text with citation or abstention |
| S08 | What did we agree about interplanetary freight insurance? | search_inventory_documents | Text with abstention if absent |
| S09 | Give me the inventory overview for this company. | get_inventory_dashboard | inventory-dashboard |
| S10 | Show purchase order history, then open the first order. | list_purchase_orders, get_purchase_order | po-card for the order |
| S11 | Add five units of A-USB-C-1M to a purchase draft. | list_products, add_to_draft | Text |
| S12 | Show my current purchase draft. | view_draft | Text |
| S13 | What happened recently when stock dropped below reorder point? | poll_stock_events | event-feed |
| M01 | Show the inventory KPIs and orders waiting for approval. | get_inventory_dashboard | inventory-dashboard |
| M02 | Create a draft PO for ten units from the selected supplier. | create_purchase_order | po-card |
| M03 | Review a pending purchase order before approving it. | list_purchase_orders, get_purchase_order | po-card |
| M04 | Approve the selected purchase order. Ask me to confirm first. | approve_purchase_order | Confirmation, then po-card |
| M05 | Record receipt of the selected PO at the main location. | receive_purchase_order | po-card |
| M06 | Cancel the selected unreceived PO after asking me to confirm. | cancel_purchase_order | Confirmation |
| M07 | Start a stock valuation report for last month. | start_valuation_report | report or task handle |
| M08 | Check the valuation report I just started. | get_valuation_report_status or tasks/get | report or text |
| M09 | List the valuation reports I started. | list_my_reports | report |
| M10 | Show our company plan and remaining monthly units. | get_my_plan | plan |
| M11 | Queue this supplier price CSV: `sku,quantity,unit_cost` followed by a newline and `A-USB-C-1M,10,4.50`. | bulk_import_inventory_csv | Text, then report via get_import_status |
| M12 | Show the directory submission details for Stockroom Inventory. | get_directory_listing | directory |

Use the same record IDs and CSV across clients. Replace example SKUs or supplier names when the demo company uses different ones. For write prompts, use a disposable demo record and record whether confirmation was requested. Some clients may show text for unsupported extensions. Report that separately from an incorrect tool choice.

## Recording results

For each client, record the prompt ID, actual tool sequence, actual screen or text, pass or fail, and a short observation. A pass requires the expected outcome and a suitable screen when supported. Record a client as not run until you have observed the result. Keep screenshots free of personal data.
