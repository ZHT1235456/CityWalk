import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { prepareRuntime } from './scripts/runtime.mjs'

prepareRuntime()

export default defineConfig({
  plugins: [
    react(),
    {
      name: 'citywalk-python',
      configureServer(server) {
        server.watcher.add('backend')
        server.watcher.on('change', (path) => {
          if (/[/\\]backend[/\\](?:.*\.py|walk_reference\.json)$/.test(path)) {
            prepareRuntime()
            server.ws.send({ type: 'full-reload' })
          }
        })
      },
    },
  ],
  clearScreen: false,
  server: { host: '127.0.0.1', port: 1420, strictPort: true },
  build: {
    target: 'es2022',
    rollupOptions: { output: { manualChunks: { three: ['three'] } } },
  },
})
