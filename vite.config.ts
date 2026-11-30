import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// Em desenvolvimento, o Vite serve o frontend e encaminha a API para o servidor Node (porta 3333).
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/v1': { target: 'http://localhost:3333', changeOrigin: false },
      '/uploads': { target: 'http://localhost:3333' },
      '/media': { target: 'http://localhost:3333' },
    },
  },
})
