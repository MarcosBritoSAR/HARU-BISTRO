import { EventEmitter } from 'node:events'

// Barramento em memória para atualização em tempo real do painel (SSE).
// Não é fonte de verdade: o painel sempre recarrega do banco ao receber um aviso.
export type LiveEvent = { type: string; storeId: number; orderId?: string; status?: string; publicNumber?: string }

const emitter = new EventEmitter()
emitter.setMaxListeners(200)

export const bus = {
  publish(event: LiveEvent) {
    emitter.emit('event', event)
  },
  subscribe(listener: (event: LiveEvent) => void) {
    emitter.on('event', listener)
    return () => emitter.off('event', listener)
  },
}
