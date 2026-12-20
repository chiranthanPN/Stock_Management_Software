# StockPilot developer guide

Start with the [setup guide](../README.md) to run the full stack. The
[workflow reference](WORKFLOW_AND_DOCUMENTATION.md) covers inventory rules,
the database and forecasting. For installation on a phone, follow the
[Android guide](../frontend/MOBILE.md).

## What runs today

StockPilot is a React web app with a production PWA build. The same pages
serve desktop and mobile browsers. The service worker caches the application
files. Reading live stock and submitting changes still require the API.
There is no native Android package, camera scanner, push service or queue
for offline transactions in this branch.

The role menu controls the interface. Every role currently loads the same
workspace data. The API uses unrestricted `cors()`, and the role and operator
name are editable in the browser. Keep deployments private until the backend
authenticates users and enforces permissions and data scope on each route.

## Find the right file

All frontend paths below start at [frontend/src](../frontend/src).

| Change | Start here | What belongs there |
| --- | --- | --- |
| Role, default page, label or badge | [workspaces.js](../frontend/src/workspace/workspaces.js) | The first tab is the landing page. IDs can be shared across roles. |
| Header, sidebar or mobile menu | [WorkspaceShell.jsx](../frontend/src/workspace/WorkspaceShell.jsx) | Menu focus, Escape handling, role selection, theme and health display |
| Page selection or actions across pages | [App.jsx](../frontend/src/App.jsx) | Page props, mutation notices and transfer prefill |
| Shared API results | [loadWorkspace.js](../frontend/src/workspace/loadWorkspace.js) | Named parallel requests, response mapping and initial data shape |
| Refresh or forecast timing | [useWorkspaceData.js](../frontend/src/workspace/useWorkspaceData.js) | Latest request tracking, loading and error state |
| Endpoint or API address | [client.js](../frontend/src/api/client.js) | HTTP calls, error parsing and the API prefix |
| Responsive tables | [SortableTable.jsx](../frontend/src/components/SortableTable.jsx) and [global.css](../frontend/src/styles/global.css) | Shared sorting, labels, card layout and touch targets |
| Install and caching behavior | [vite.config.js](../frontend/vite.config.js) | Manifest, icons, service worker and development proxy |

## Follow one inventory change

1. The operator opens Inventory and records a movement. [InventoryPage](../frontend/src/pages/InventoryPage.jsx) collects the fields and calls `api.recordMovement`.
2. The client sends the request to `/api/v1/inventory/movements`. Follow the
   [route](../backend/src/routes/api.js) into the [inventory service](../backend/src/services/inventoryService.js) for stock rules.
3. After success, the page calls `onMutated`. The app shows a notice and refreshes
   the workspace. If that refresh fails, retry the read. Check the ledger before
   resubmitting a movement, since the write may already have succeeded.
4. A refresh replaces the shared snapshot after required requests succeed.
   A failed health check displays Offline. A failed dead-stock request falls
   back to an empty analysis, so an empty result alone cannot confirm zero risk.
5. Switching the forecast horizon requests only forecasts. If an earlier refresh
   finishes later, its inventory can still update while the newer forecast stays visible.

## Extend the app

### Add a page

1. Create a JavaScript component in `pages/` and give it a stable tab ID.
   Add the ID, label and Lucide icon to the applicable roles in `workspaces.js`.
2. Import the page in `App.jsx` and render it for that ID. Pass only the data
   and callbacks it needs. Keep form fields and temporary filters inside the page.
3. Use `SortableTable` for tabular records. Supply a stable row key, caption,
   and a label and renderer per column. Add `sortValue` for sortable columns.
   Numeric fields need `type: 'number'` to sort by value.
4. Test entry through each intended role. Close the mobile menu with Escape
   and by selecting a page. Check labels and actions in narrow panels too.
   Cards depend on the table container width, even on a desktop.

### Add an API read

Define the call in `api/client.js`. Use the existing base URL so a phone can
reach the same service as a desktop. For a shared result, add an initial value
to `emptyWorkspace` and a named request to `loadWorkspace`. Map the response
next to the call. Update the fixture in `App.test.jsx` and check the failure path.

For an occasional lookup such as a barcode search, request the record on
demand from the relevant page. Adding it to the shared loader would make
every startup and refresh pay for it. Keep input validation and stock changes
in the backend. After a confirmed write, use the existing mutation callback.

## Suggested milestones

| Milestone | Implementation boundary | Ready when |
| --- | --- | --- |
| Android web pilot | Serve the production build over HTTPS in a controlled test environment. | A physical phone installs, relaunches, displays an offline warning and recovers after reconnecting. |
| Hosted backend | Add server identity and role checks, scope the queries, restrict origins and deploy API, PostgreSQL and ML services on a private service network. | Tests cover unauthorized requests and access across suppliers or warehouses. The UI requests only permitted data. |
| Native Android | Point Capacitor at `frontend/dist`. Separate browser service worker registration from the native build. | The same inventory workflow passes in Chrome and an Android build against a test API. |
| Barcode and QR lookup | Feed camera results and manual SKU input into a shared lookup function. | Permission denial, unknown codes and duplicates are handled. Scanning alone never changes stock. |
| Stock alerts | Inspect the [outbox worker](../backend/src/events/outbox.js) and [alert service](../backend/src/services/alertService.js). Add opt-in subscriptions and deduplicate deliveries. | Retries avoid duplicate messages, revoked devices stop receiving them and opening an alert rechecks access. |

## Before merging

Use Node.js 22.12+ or 24. Run these commands from the repository root.

```sh
cd frontend
npm ci
npm test
npm run build
npm run preview
```

The preview serves the production files. Use a reachable test API for live
checks. `VITE_API_URL` is read at build time. See the Android guide for the
origin format and HTTPS setup.

- [ ] Run the app test and request-order tests. Check for errors in the production build.
- [ ] At 320, 390, 768 and 1280 pixels, visit each role and check for horizontal page overflow.
- [ ] Sort inventory in both directions, open a movement dialog and cancel.
- [ ] Switch forecast windows quickly and confirm the latest selection wins.
- [ ] On a test phone, verify installation, offline startup, retry and update after reopening.
- [ ] For backend or ML changes, run `python run.py --test` from the repo root with a test environment.
