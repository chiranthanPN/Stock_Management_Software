# StockPilot on Android

Use Node.js 22.12+ or 24. From the frontend directory, run `npm ci` and
`npm run build`. Serve the contents of `dist/` at the root of an HTTPS site.

## API connection

By default, the browser calls `/api/v1` on the frontend host. Vite proxies
these requests to port 4000 in development. For production, configure a reverse
proxy for `/api` before any SPA fallback, or set the API origin in
`frontend/.env.local` before building.

```dotenv
VITE_API_URL=https://api.example.com
```

Use the API origin without `/api/v1`. For a separate origin, allow the
frontend origin in backend CORS. Never put credentials in a Vite variable.
Keep the system private until the API enforces authentication and permissions.
The role selector only changes the interface.

## Test on a phone

1. For a local layout check, connect both devices to a trusted private network.
   Run the backend on the PC and run `npm run dev -- --host <PC-LAN-IP>`.
   With the default API path, open `http://<PC-LAN-IP>:5173` on the phone.
   A phone's localhost points to the phone itself.
2. For installation, open the HTTPS production build in Android Chrome and
   choose Add to Home screen or Install app. The HTTP LAN preview is only for layout testing.
3. Check the workspace menu, role changes, inventory sorting, and movement dialog.
   After the first online visit, try airplane mode and reopen the app.
   The shell can load offline. Inventory and transactions require a live API.
   Reconnect and tap Retry Connection.
4. After a new release, close all StockPilot tabs and app windows and reopen
   to activate a waiting service worker without interrupting an open form.
