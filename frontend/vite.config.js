import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
    plugins: [
        react(),
        VitePWA({
            injectRegister: 'script',
            manifest: {
                name: 'StockPilot Inventory',
                short_name: 'StockPilot',
                start_url: '/',
                display: 'standalone',
                theme_color: '#0f5bd6',
                background_color: '#f4f6f9',
                icons: [192, 512].map(size => ({
                    src: '/stockpilot-' + size + '.png',
                    sizes: size + 'x' + size,
                    type: 'image/png',
                    purpose: 'any maskable',
                })),
            },
            workbox: {
                navigateFallbackDenylist: [/^\/(api|health)(\/|$)/],
            },
        }),
    ],
    server: {
        port: 5173,
        proxy: {
            '/api': {
                target: 'http://localhost:4000',
                changeOrigin: true,
            },
            '/health': {
                target: 'http://localhost:4000',
                changeOrigin: true,
            },
        },
    },
});
