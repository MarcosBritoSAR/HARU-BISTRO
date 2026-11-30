// Sobe API (com reload automático) e frontend (Vite) juntos: npm run dev
import { spawn } from 'node:child_process'

const isWin = process.platform === 'win32'
const procs = [
  spawn(process.execPath, ['--watch-path=server', '--watch-path=shared', 'server/index.ts'], { stdio: 'inherit' }),
  spawn(isWin ? 'npx.cmd' : 'npx', ['vite'], { stdio: 'inherit', shell: isWin }),
]

const stop = () => {
  for (const p of procs) p.kill()
  process.exit()
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
for (const p of procs) p.on('exit', (code) => code && code !== 0 && console.error(`[dev] processo saiu com código ${code}`))
