// Utilitários de data/hora no fuso da loja (relatórios e horário de funcionamento).

export const nowIso = () => new Date().toISOString()

export function addMinutes(date: Date, minutes: number) {
  return new Date(date.getTime() + minutes * 60_000)
}

export type LocalParts = { date: string; time: string; weekday: number; hour: number; minutes: number }

/** Retorna data (YYYY-MM-DD), hora (HH:MM) e dia da semana no fuso informado. */
export function localParts(date: Date, timeZone: string): LocalParts {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
    hourCycle: 'h23',
  }).formatToParts(date)
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
  const weekdayMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }
  const hour = Number(get('hour'))
  const minutes = Number(get('minute'))
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    time: `${String(hour).padStart(2, '0')}:${get('minute')}`,
    weekday: weekdayMap[get('weekday')] ?? 0,
    hour,
    minutes: hour * 60 + minutes,
  }
}

export function timeToMinutes(value: string) {
  const [h, m] = value.split(':').map(Number)
  return h * 60 + (m || 0)
}

/** Diferença (ms) entre o horário local da zona e UTC para uma data. */
function zoneOffsetMs(date: Date, timeZone: string) {
  const p = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date)
  const get = (type: string) => Number(p.find((x) => x.type === type)?.value)
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'))
  return asUtc - date.getTime()
}

/** Converte data local (YYYY-MM-DD) + hora (HH:MM) do fuso para Date UTC. */
export function zonedToUtc(localDate: string, time: string, timeZone: string) {
  const [y, mo, d] = localDate.split('-').map(Number)
  const [h, mi] = time.split(':').map(Number)
  const guess = new Date(Date.UTC(y, mo - 1, d, h, mi))
  const offset = zoneOffsetMs(guess, timeZone)
  return new Date(guess.getTime() - offset)
}

export function addDaysToLocalDate(localDate: string, days: number) {
  const [y, m, d] = localDate.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d + days))
  return dt.toISOString().slice(0, 10)
}

/** Intervalo UTC [início, fim) para datas locais inclusivas. */
export function localRangeToUtc(from: string, to: string, timeZone: string) {
  return {
    start: zonedToUtc(from, '00:00', timeZone).toISOString(),
    end: zonedToUtc(addDaysToLocalDate(to, 1), '00:00', timeZone).toISOString(),
  }
}
