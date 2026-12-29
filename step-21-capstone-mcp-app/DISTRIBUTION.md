# Stockroom Inventory directory submission pack

## Listing copy

**Name** Stockroom Inventory

**Short description** Inventory and purchasing tools for small distributors and retailers.

**Description** Signed-in staff can inspect stock, review suppliers and prepare purchase orders. Managers can review approvals, run valuation reports and monitor company activity. The app offers intent-selected inventory, purchase-order, report and plan views through MCP Apps, with text responses when a view is unavailable.

**Connection** Streamable HTTP at `/mcp`, with OAuth sign-in. Replace the base URL with the deployed production origin before submission.

| Public page | URL to provide |
| --- | --- |
| MCP endpoint | `https://<production-origin>/mcp` |
| Privacy information | `https://<production-origin>/privacy` |
| Terms | `https://<production-origin>/terms` |

The app exposes `get_directory_listing` for the current endpoint and widget list. The privacy and terms pages contain draft service information. The operator must finalize contact details, retention practices and commercial terms before public submission.

## Screenshots and demo

Capture screenshots from a demo company without personal data.

1. Ask for the inventory overview and capture the dashboard.
2. Open a sample purchase order and capture its card.
3. Start a valuation report and capture its status view.

Use the three-minute script in [NOTES.md](NOTES.md). Include the recording, screenshot captions, the supported client list and the actual text fallback behavior in the submission.

## Reviewer materials

- Provide a working demo company with staff and manager accounts through the directory's designated review process.
- Include setup instructions, sample prompts, expected results and observed client evaluation results from `NOTES.md`.
- Attach application test results and identify any unverified client features.
- Confirm the public pages and support contact are complete and reachable. Review the target directory's current submission requirements before submitting.

The pack is prepared for review. No directory submission or approval has been recorded.
