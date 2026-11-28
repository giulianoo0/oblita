import { AnimatePresence, motion } from 'motion/react'
import { AlertTriangle, Check, ChevronDown, Download, EyeOff, HardDrive, Loader2, Lock, Users, WifiOff } from 'lucide-react'
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react'
import { Link, useParams } from 'react-router-dom'
import { toast } from 'sonner'
import type { Group, Phase } from '../../shared/protocol'
import { formatClock, useObservable } from '../lib/store'
import { detectHub } from '../net/bus'
import { servedByHost } from '../net/link'
import { BuildVersion } from '../ui/BuildVersion'
import { Avatar, Logo, Modal, Pill, Popover, PopoverRow, Segmented, Switch, useTick } from '../ui/kit'
import { alertLabel, canStreamToDisk, download, exportRoomZip, safeName } from './exportZip'
import { openRoom, type AlertEntry, type Room, type Student } from './room'
import { ReceiptCheck } from './ReceiptCheck'
import { keepConnected } from './reconnect'
import { buildRows, EMPTY_QUERY, filterRows, isFiltering, type RosterQuery } from './roster'
import { Marked, NoMatch, ResultsTable, RosterBar, rowsFor, studentPath, teamPath, useRosterState, Waiting } from './RosterView'
import { formatBytes } from './storageWatch'
import './dash.css'

// O programa tem um binário por plataforma. O navegador sabe onde está: um .exe não abre no Mac.
const HOST_BASE = 'https://github.com/giulianoo0/oblita/releases/latest/download'
const HOST_URL =
  import.meta.env.VITE_HOST_URL ??
  (navigator.userAgent.includes('Mac') ? `${HOST_BASE}/oblita-host-macos` : `${HOST_BASE}/oblita-host.exe`)
const ALARM_MS = 3000
const TAB_RETRY_MS = 2000
const FEED_LIMIT = 200
const SEARCH_SETTLE_MS = 120
const pop = { type: 'spring', bounce: 0.25, duration: 0.6 } as const
const settle = { type: 'spring', bounce: 0, duration: 0.36 } as const

const PHASE_LABEL: Record<Phase, string> = { lobby: 'Sala aberta', running: 'Em prova', ended: 'Encerrada' }

export const hhmmss = (at: number) => new Date(at).toLocaleTimeString('pt-BR')
export { studentPath, teamPath }

// Só em desenvolvimento: ?demo=100 abre uma sala de mentira com esse número de alunos.
const demoSize = () => {
  if (!import.meta.env.DEV) return null
  const n = new URLSearchParams(location.search).get('demo')
  return n === null ? null : Number(n) || 0
}

// undefined enquanto lê do IndexedDB; null quando a sala não existe.
export function useRoom(roomId: string) {
  const [room, setRoom] = useState<Room | null | undefined>(undefined)
  // Diagnóstico do e2e: o MOTOR da sala roda aqui no navegador do professor, então o teste
  // pergunta a ele por que a prova ainda não saiu, em vez de tentar deduzir pela tela.
  useEffect(() => {
    ;(window as unknown as { __room?: Room | null }).__room = room ?? null
  }, [room])
  useEffect(() => {
    let live = true
    setRoom(undefined)
    const demo = demoSize()
    const open = import.meta.env.DEV && demo !== null ? import('./demo').then((m) => m.openDemoRoom(roomId, demo, new URLSearchParams(location.search).get('modo') === 'individual' ? 'individual' : 'group')) : openRoom(roomId)
    open.then(
      (r) => live && setRoom(r),
      () => live && setRoom(null),
    )
    return () => {
      live = false
    }
  }, [roomId])
  return room
}

// Só aparece se demorar: abrir a sala do IndexedDB costuma ser instantâneo, e piscar seria pior.
export function RoomLoading() {
  return (
    <div className="center-screen room-loading" role="status">
      <Loader2 size={20} className="spin" aria-hidden="true" />
      <span>Abrindo a sala</span>
    </div>
  )
}

export function RoomMissing() {
  return (
    <div className="center-screen">
      <div className="gate">
        <h1>Sala não encontrada</h1>
        <div>
          <Link className="pill" to="/">
            Voltar ao início
          </Link>
        </div>
      </div>
    </div>
  )
}

// Painel e detalhe passam por aqui, e na mesma aba a trava continua valendo. Quem perdeu tem uma
// cópia velha da sala: quando a trava solta (a outra aba fechou, ou um F5 ainda não a devolveu),
// recarrega para ler o que está salvo, em vez de assumir com o que tem.
export function RoomGate({ room, children }: { room: Room; children: ReactNode }) {
  const [held, setHeld] = useState<boolean | null>(null)
  useEffect(() => {
    let live = true
    let lost = false
    let timer = 0
    const attempt = () =>
      void room.holdTab().then((ok) => {
        if (!live) return
        if (ok && lost) return window.location.reload()
        lost = !ok
        setHeld(ok)
        if (!ok) timer = window.setTimeout(attempt, TAB_RETRY_MS)
      })
    attempt()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [room])
  if (held === null) return null
  if (held) return children
  return (
    <div className="center-screen">
      <div className="gate">
        <h1>Esta sala está aberta em outra aba</h1>
      </div>
    </div>
  )
}

// O valor só muda depois de `ms` sem mudar; apagar tudo vale na hora.
function useSettled<T>(value: T, ms: number) {
  const [settled, setSettled] = useState(value)
  useEffect(() => {
    if (!value) return setSettled(value)
    const t = setTimeout(() => setSettled(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return settled
}

// O navegador só libera áudio depois de um gesto, então o contexto nasce no primeiro clique ou tecla.
let audio: AudioContext | null = null
let lastBeep = 0

function armAudio() {
  const arm = () => {
    audio ??= new AudioContext()
    void audio.resume()
  }
  window.addEventListener('pointerdown', arm, { once: true })
  window.addEventListener('keydown', arm, { once: true })
  return () => {
    window.removeEventListener('pointerdown', arm)
    window.removeEventListener('keydown', arm)
  }
}

function beep() {
  const now = Date.now()
  if (!audio || now - lastBeep < 800) return
  lastBeep = now
  const osc = audio.createOscillator()
  const gain = audio.createGain()
  const t = audio.currentTime
  osc.frequency.value = 880
  gain.gain.setValueAtTime(0.0001, t)
  gain.gain.exponentialRampToValueAtTime(0.18, t + 0.01)
  gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.18)
  osc.connect(gain).connect(audio.destination)
  osc.start(t)
  osc.stop(t + 0.2)
}

// Quem escolheu "Só navegador" no cartão de conexão não é puxado de volta para o programa.
const prefersBrowser = new WeakSet<Room>()

const loopbackGranted = async () => {
  // Na porta do programa o hub é a própria origem: não há permissão a pedir.
  if (servedByHost()) return true
  try {
    const perm = await navigator.permissions.query({ name: 'loopback-network' as PermissionName })
    return perm.state === 'granted'
  } catch {
    // Navegador sem essa permissão: fica no botão.
    return false
  }
}

async function connectProgram(room: Room) {
  const hub = await detectHub()
  if (!hub) return false
  room.hubAddresses = hub.addresses
  room.hubSite = hub.site ?? []
  await room.useHub('localhost', hub.token)
  return true
}

// Vale para o painel e para o detalhe: olhar um aluno não pode silenciar os outros.
export function useRoomRuntime(room: Room, onAlarm?: (clientId: string) => void) {
  const alarm = useRef(onAlarm)
  alarm.current = onAlarm

  useEffect(armAudio, [])

  useEffect(() => {
    const handler = (a: AlertEntry) => {
      const text = `${a.name}: ${alertLabel(a.kind)}`
      if (a.severe) {
        toast.error(text)
        beep()
      } else toast(text)
      alarm.current?.(a.clientId)
    }
    room.onAlert = handler
    return () => {
      if (room.onAlert === handler) room.onAlert = null
    }
  }, [room])

  useEffect(() => {
    const handler = (text: string) => toast.error(text, { duration: 10_000 })
    room.onStorage = handler
    return () => {
      if (room.onStorage === handler) room.onStorage = null
    }
  }, [room])

  const running = room.phase === 'running'
  useEffect(() => {
    if (!running) return
    const guard = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', guard)
    return () => window.removeEventListener('beforeunload', guard)
  }, [running])

  // Com a permissão já dada não há prompt, então dá para reconectar sem pedir clique: ao abrir,
  // quando o programa cai e volta, e quando o professor abre o programa depois do painel.
  useEffect(
    () =>
      keepConnected({
        wanted: async () => (room.busState === 'none' || room.busState === 'down') && !prefersBrowser.has(room) && !room.online && (await loopbackGranted()),
        connect: () => connectProgram(room),
      }),
    [room],
  )

  // Sala online escolhida antes do F5: volta sozinha ao relay, sem clique.
  useEffect(() => {
    if (room.online && room.busState === 'none' && !servedByHost()) void room.useOnline().catch(() => {})
  }, [room])
}

export default function Dashboard() {
  const { roomId = '' } = useParams()
  const room = useRoom(roomId)
  if (room === undefined) return <RoomLoading />
  if (!room) return <RoomMissing />
  return (
    <RoomGate room={room}>
      <DashboardView room={room} />
    </RoomGate>
  )
}

function DashboardView({ room }: { room: Room }) {
  useObservable(room)
  const [alarms, setAlarms] = useState<ReadonlySet<string>>(() => new Set())
  const alarmTimers = useRef(new Map<string, number>())
  const raise = useCallback((clientId: string) => {
    setAlarms((cur) => (cur.has(clientId) ? cur : new Set(cur).add(clientId)))
    clearTimeout(alarmTimers.current.get(clientId))
    alarmTimers.current.set(
      clientId,
      window.setTimeout(() => {
        alarmTimers.current.delete(clientId)
        setAlarms((cur) => {
          const next = new Set(cur)
          next.delete(clientId)
          return next
        })
      }, ALARM_MS),
    )
  }, [])
  useEffect(() => {
    const timers = alarmTimers.current
    return () => timers.forEach((t) => clearTimeout(t))
  }, [])
  useRoomRuntime(room, raise)

  const [roster, setRoster] = useRosterState()
  const setView = useCallback((view: 'wall' | 'results') => setRoster((s) => ({ ...s, view })), [setRoster])
  const view = room.phase === 'lobby' ? 'wall' : (roster.view ?? (room.phase === 'ended' ? 'results' : 'wall'))
  const [confirmEnd, setConfirmEnd] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [checking, setChecking] = useState(false)

  // A busca chega aqui em transição, e o texto só depois de uma pausa: com 100 miniaturas, refazer a
  // parede a cada letra pesa mais que esperar o professor parar de digitar.
  const text = useSettled(roster.query.text, SEARCH_SETTLE_MS)
  const { filters, question } = roster.query
  const typed = useMemo(() => ({ filters, question, text }), [filters, question, text])
  const query = useDeferredValue(typed)
  const ids = room.exam.questions.map((q) => q.id)
  const rows = buildRows(room, Date.now())
  // A barra conta o que a tabela mostra: por equipe, as contagens são das equipes.
  const barRows = view === 'results' ? rowsFor(room, roster.byTeam, Date.now()) : rows
  const filtering = isFiltering(query)
  const shown = filtering ? filterRows(rows, query, ids) : rows
  const visible = filtering ? new Set(shown.map((r) => r.id)) : null
  const clear = useCallback(() => setRoster((s) => ({ ...s, query: EMPTY_QUERY })), [setRoster])

  const total = room.students.size
  let online = 0
  for (const s of room.students.values()) if (s.online) online++

  return (
    <div className="dash">
      <header className="dash-top">
        <Logo size={1.25} />
        <span className="dash-title">{room.config.title}</span>
        <span className="badge">{PHASE_LABEL[room.phase]}</span>
        <RoomClock room={room} />
        <span className="dash-fp">
          <span className="conn-label">Código do professor</span>
          <b>{room.fingerprint}</b>
        </span>
        <span className="badge num" title="Conectados">
          <Users size={12} /> {online}/{total}
        </span>
        <div className="grow" />
        <BuildVersion />
        {room.phase !== 'lobby' && (
          <Segmented
            value={view}
            onChange={setView}
            options={[
              { value: 'wall', label: 'Telas' },
              { value: 'results', label: 'Notas' },
            ]}
          />
        )}
        {room.phase === 'lobby' && (
          <Pill tone="brand" disabled={!room.bus} title={room.bus ? undefined : 'Conecte a sala primeiro'} onClick={() => room.start()}>
            {room.config.timing === 'global' || room.flow === 'manual' ? 'Começar' : 'Abrir prova'}
          </Pill>
        )}
        {room.phase === 'running' && room.flow === 'free' && <Pill onClick={() => room.extend(5)}>+5 min</Pill>}
        {/* Também na sala ainda aberta: só existe uma prova por vez, e sem isto não haveria como desistir dela. */}
        {room.phase !== 'ended' && (
          <Pill tone="danger" onClick={() => setConfirmEnd(true)}>
            Encerrar
          </Pill>
        )}
        <Pill onClick={() => setChecking(true)}>Conferir</Pill>
        <Pill onClick={() => setExporting(true)}>Exportar</Pill>
      </header>
      <ReceiptCheck room={room} open={checking} onClose={() => setChecking(false)} />

      <div className="dash-body">
        <main className="dash-main">
          {total > 0 && <RosterBar room={room} rows={barRows} shown={view === 'results' ? (filtering ? filterRows(barRows, query, ids).length : barRows.length) : shown.length} state={roster} setState={setRoster} csv={view === 'results'} />}
          <div className="dash-scroll">
            {view === 'wall' ? <Wall room={room} alarms={alarms} query={query} visible={visible} onClear={clear} /> : <ResultsTable room={room} query={query} sort={roster.sort} byTeam={roster.byTeam} setState={setRoster} />}
          </div>
        </main>
        <aside className="dash-side">
          <ConnectionCard room={room} />
          <StorageCard room={room} />
          {room.flow === 'manual' && room.phase !== 'ended' && <ManualPanel room={room} />}
          <div className="card alert-card">
            <div className="row">
              <h2 className="grow">Alertas</h2>
              {room.alerts.length > 0 && <span className="badge num">{room.alerts.length}</span>}
            </div>
            <AlertFeed room={room} count={room.alerts.length} />
          </div>
        </aside>
      </div>

      <Modal open={confirmEnd} title="Encerrar a prova para todos?" onClose={() => setConfirmEnd(false)}>
        <div className="row">
          <div className="grow" />
          <Pill onClick={() => setConfirmEnd(false)}>Cancelar</Pill>
          <Pill
            tone="danger"
            onClick={() => {
              room.end()
              setConfirmEnd(false)
            }}
          >
            Encerrar
          </Pill>
        </div>
      </Modal>
      <ExportModal room={room} open={exporting} onClose={() => setExporting(false)} />
    </div>
  )
}

// Relógio próprio: o Room não avisa a cada segundo, então quem lê o tempo precisa do seu tique.
function RoomClock({ room }: { room: Room }) {
  useTick(500)
  if (room.phase === 'ended') return null
  if (room.flow === 'manual') return <span className="small muted">Manual</span>
  if (room.config.timing === 'clock-in') return <span className="small muted">Cada um no seu tempo</span>
  const ms = room.phase === 'lobby' ? room.exam.durationMin * 60_000 : room.remaining()
  return <span className={`dash-clock${room.phase === 'running' && ms !== null && ms < 300_000 ? ' bad' : ''}`}>{ms === null ? '--:--' : formatClock(ms)}</span>
}

// ---- modo manual

function ManualPanel({ room }: { room: Room }) {
  useTick(1000)
  const [minutes, setMinutes] = useState<Record<string, string>>({})
  const running = room.phase === 'running'
  return (
    <div className="card manual-card">
      <h2>Questões</h2>
      <div className="manual-list">
        {room.exam.questions.map((q, i) => {
          const clock = room.clocks[q.id]
          const live = !!clock && !clock.withdrawn
          const ms = live && clock.endsAt !== null ? clock.endsAt - Date.now() : null
          const open = room.questionOpen(q.id)
          return (
            <div key={q.id} className="manual-item" data-open={open}>
              <div className="row">
                <b className="num">{i + 1}</b>
                <span className="grow manual-title" title={q.title}>{q.title}</span>
                {open && ms !== null && <span className={`mono num small${ms < 60_000 ? ' bad' : ''}`}>{formatClock(ms)}</span>}
                {open && ms === null && <span className="badge">Liberada</span>}
                {live && !open && <span className="badge danger">Tempo esgotado</span>}
                {clock?.withdrawn && <span className="badge">Retirada</span>}
              </div>
              <div className="row">
                {open ? (
                  <>
                    <Pill size="sm" tone="danger" onClick={() => room.withdrawQuestion(q.id)}>Retirar</Pill>
                    {ms !== null && <Pill size="sm" onClick={() => room.addQuestionTime(q.id, 1)}>+1 min</Pill>}
                  </>
                ) : (
                  <>
                    <input
                      className="input num manual-minutes"
                      type="number"
                      min={1}
                      aria-label={`Minutos da questão ${i + 1}`}
                      placeholder="min"
                      value={minutes[q.id] ?? ''}
                      onChange={(e) => setMinutes((m) => ({ ...m, [q.id]: e.target.value }))}
                    />
                    <Pill size="sm" tone="primary" disabled={!running || room.releasing.has(q.id)} title={running ? undefined : 'Comece a prova primeiro'} onClick={() => room.releaseQuestion(q.id, Number(minutes[q.id]) || undefined)}>
                      {room.releasing.has(q.id) ? 'Revelando' : 'Liberar'}
                    </Pill>
                    {live && <Pill size="sm" onClick={() => room.withdrawQuestion(q.id)}>Retirar</Pill>}
                  </>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

// ---- conexão

// Vai projetado: o aluno compara com o que aparece na tela dele para notar alguém se passando pelo professor.
function TeacherCode({ room }: { room: Room }) {
  return (
    <div className="stack" style={{ gap: 0 }}>
      <span className="conn-label">Código do professor</span>
      <span className="conn-big">{room.fingerprint}</span>
    </div>
  )
}

function ConnectionCard({ room }: { room: Room }) {
  const [mode, setModeState] = useState<'hub' | 'rtc' | 'relay'>(room.bus?.kind ?? (room.online ? 'relay' : prefersBrowser.has(room) ? 'rtc' : 'hub'))
  const setMode = (next: 'hub' | 'rtc' | 'relay') => {
    if (next !== 'hub') prefersBrowser.add(room)
    else prefersBrowser.delete(room)
    setModeState(next)
  }
  // A sala online precisa de internet nos alunos; com "rede isolada" ninguém passaria do preparo.
  const onlineBlocked = room.config.requireIsolation
  const [busy, setBusy] = useState(false)
  const [missing, setMissing] = useState(false)
  const [failed, setFailed] = useState(false)
  const state = room.busState
  const connecting = busy || state === 'connecting'
  // Servida pelo programa, sem o site e o sinal de lá: "só navegador" não existiria, e ele já está aberto.
  const hosted = servedByHost()

  // A reconexão sozinha mora em useRoomRuntime; aqui só some o aviso quando ela consegue.
  useEffect(() => {
    if (state === 'hub') setMissing(false)
  }, [state])

  const connect = async () => {
    setBusy(true)
    setFailed(false)
    setMissing(false)
    try {
      if (mode === 'hub') setMissing(!(await connectProgram(room)))
      else if (mode === 'relay') await room.useOnline()
      else await room.useBrowser()
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  const lock = room.hasPassword && (
    <span className="conn-lock" role="img" aria-label="Sala com senha" title="Sala com senha">
      <Lock size={16} />
    </span>
  )

  if (state === 'hub') {
    return (
      <div className="card conn">
        <div className="row">
          <i className="dot on" />
          <h2 className="grow">Local</h2>
          {lock}
        </div>
        {room.hubAddresses.length ? (
          <div className="stack" style={{ gap: 0 }}>
            <span className="conn-label">IP</span>
            {room.hubAddresses.map((ip) => (
              <span key={ip} className="conn-big">
                {ip}
              </span>
            ))}
          </div>
        ) : (
          <div className="errbox">Este computador não está em nenhuma rede local.</div>
        )}
        {room.hubSite.length > 0 && (
          <div className="stack" style={{ gap: 0 }}>
            <span className="conn-label">Sem o site baixado</span>
            {room.hubSite.map((url) => (
              <span key={url} className="mono small">
                {url}
              </span>
            ))}
            <span className="muted small">O navegador avisa sobre o certificado: Avançado e Continuar.</span>
          </div>
        )}
        <TeacherCode room={room} />
      </div>
    )
  }

  if (state === 'relay' || (room.online && (state === 'connecting' || state === 'down'))) {
    return (
      <div className="card conn">
        <div className="row">
          <i className={`dot${state === 'relay' ? ' on' : ''}`} />
          <h2 className="grow">Online</h2>
          {lock}
        </div>
        <div className="stack" style={{ gap: 0 }}>
          <span className="conn-label">Código</span>
          <span className="conn-big">{room.roomCode}</span>
        </div>
        <TeacherCode room={room} />
        {state === 'relay' ? (
          <span className="small muted">Os alunos abrem {location.host}, escolhem Código da sala e digitam o código acima. Funciona de qualquer rede, com internet.</span>
        ) : (
          <div className="errbox">Sem conexão com a sala online. Tentando de novo; o trabalho dos alunos segue salvo neles.</div>
        )}
        <div className="row wrap">
          <Pill onClick={() => room.leaveOnline()}>Sair do modo online</Pill>
        </div>
      </div>
    )
  }

  if (state === 'rtc') {
    return (
      <div className="card conn">
        <div className="row">
          <i className="dot on" />
          <h2 className="grow">Local, sem o programa</h2>
          {lock}
        </div>
        <div className="stack" style={{ gap: 0 }}>
          <span className="conn-label">Código</span>
          <span className="conn-big">{room.roomCode}</span>
        </div>
        <TeacherCode room={room} />
        <span className="small warn">Todos precisam entrar antes de cortar a rede, e um F5 sem internet não reconecta.</span>
      </div>
    )
  }

  const place = mode === 'relay' ? 'online' : 'local'
  return (
    <div className="card conn">
      <div className="row wrap">
        <h2 className="grow">Conexão</h2>
        {!hosted && (
          <Segmented
            value={place}
            onChange={(next) => setMode(next === 'online' ? 'relay' : 'hub')}
            options={[
              { value: 'local', label: 'Local' },
              { value: 'online', label: 'Online' },
            ]}
          />
        )}
      </div>
      {place === 'local' ? (
        <span className="small muted">
          Prova presencial, todos na mesma rede. Os dados ficam no seu computador e a internet dos alunos pode ser cortada durante a prova.
        </span>
      ) : (
        <span className="small muted">
          {onlineBlocked
            ? 'Esta sala exige a internet dos alunos bloqueada, então não pode ser online. Crie a sala sem rede isolada para usar este modo.'
            : 'Alunos em qualquer lugar, cada um na sua rede. Todos precisam de internet durante a prova inteira. Tudo passa cifrado pelo site, e só você lê.'}
        </span>
      )}
      <TeacherCode room={room} />
      {state === 'down' && room.students.size > 0 && <div className="errbox">Conexão caiu. O trabalho dos alunos segue salvo neles.</div>}
      {failed && <div className="errbox">{mode === 'hub' ? 'O programa recusou o painel.' : 'Sem internet para abrir a sala.'}</div>}
      {mode === 'hub' && (
        <div className="stack" style={{ gap: 0 }}>
          <span className="conn-label">IP para os alunos</span>
          <span className="muted">Abra o programa Oblita neste computador para ver</span>
        </div>
      )}
      {mode === 'rtc' && <span className="small warn">Sem o programa: todos precisam entrar antes de cortar a internet, e quem der F5 depois não volta.</span>}
      {missing && <div className="errbox">Programa não encontrado neste computador. Baixe e abra, ou use sem o programa.</div>}
      <div className="row wrap">
        <Pill tone="primary" disabled={connecting || (mode === 'relay' && onlineBlocked)} onClick={() => void connect()}>
          {connecting && <Loader2 size={16} className="spin" />}
          {state === 'down' ? 'Reconectar' : missing ? 'Tentar de novo' : mode === 'hub' ? 'Conectar ao programa' : mode === 'relay' ? 'Abrir sala online' : 'Abrir sem o programa'}
        </Pill>
        {mode === 'hub' && !hosted && (
          <a className="pill" href={HOST_URL} rel="noreferrer">
            <Download size={16} /> Baixar programa
          </a>
        )}
      </div>
      {place === 'local' && !hosted && (
        <button type="button" className="conn-alt small" onClick={() => setMode(mode === 'rtc' ? 'hub' : 'rtc')}>
          {mode === 'rtc' ? 'Usar o programa' : 'Não posso instalar o programa'}
        </button>
      )}
    </div>
  )
}

// ---- onde a prova está sendo guardada

function StorageCard({ room }: { room: Room }) {
  const st = room.storage
  const onDisk = st.mode === 'disk'
  const where = onDisk && st.root ? `${st.root}${st.root.includes('\\') ? '\\' : '/'}${st.folder ?? ''}` : null
  return (
    <div className="card conn">
      <div className="row">
        <i className={`dot${st.error ? '' : ' on'}`} />
        <h2 className="grow">Gravação</h2>
        <HardDrive size={16} />
      </div>
      {where ? (
        <div className="stack" style={{ gap: 0 }}>
          <span className="conn-label">Pasta da prova, pelo programa</span>
          <span className="small mono" style={{ wordBreak: 'break-all' }}>{where}</span>
        </div>
      ) : (
        <span className="small muted">Neste navegador. No fim, use Exportar para baixar o zip.</span>
      )}
      {st.free !== null && <span className="small muted">{formatBytes(st.free)} livres</span>}
      {st.warning && <div className="errbox">{st.warning}</div>}
      {st.error && <div className="errbox">{st.error}</div>}
      {st.browserSegments > 0 && onDisk && <span className="small warn">{st.browserSegments} trecho(s) de gravação no navegador, esperando o disco voltar.</span>}
      {st.saved && (
        <span className="small" style={{ color: 'var(--status-success)' }}>
          <Check size={14} /> Tudo salvo em {st.saved}
        </span>
      )}
    </div>
  )
}

// ---- parede de telas

function issueOf(room: Room, s: Student) {
  if (!s.online || s.finishedAt) return null
  const st = s.status
  if (!st.screen) return 'sem tela'
  if (!st.fullscreen) return 'sem tela cheia'
  if (st.extended) return 'dois monitores'
  if (room.config.requireIsolation && st.isolated === false) return 'com internet'
  if (room.config.requireIsolation && st.isolated === null) return 'testando rede'
  return null
}

interface WallProps {
  room: Room
  alarms: ReadonlySet<string>
  query: RosterQuery
  // null: sem busca nem filtro, todos aparecem.
  visible: ReadonlySet<string> | null
  onClear: () => void
}

function Wall({ room, alarms, query, visible, onClear }: WallProps) {
  if (!room.students.size) return <Waiting />
  const students = [...room.students.values()].filter((s) => !visible || visible.has(s.clientId)).sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'))
  if (!students.length) return <NoMatch query={query} onClear={onClear} />
  const movable = room.phase !== 'ended' && room.config.mode === 'group'
  const list = (items: Student[]) => <TileList room={room} students={items} alarms={alarms} movable={movable} mark={query.text} />
  if (room.config.mode !== 'group') return list(students)

  const known = new Set(room.config.groups.map((g) => g.id))
  const loose = students.filter((s) => !s.groupId || !known.has(s.groupId))
  return (
    <>
      {room.config.groups.map((g) => {
        const members = students.filter((s) => s.groupId === g.id)
        if (!members.length && (room.phase !== 'lobby' || visible)) return null
        return (
          <section key={g.id}>
            <div className="group-head">
              <Link className="team-name team-link" to={teamPath(room.config.roomId, g.id)} title="Ver a equipe">
                <Marked text={g.name} query={query.text} />
              </Link>
              <span className="team-code" title="Código privado da equipe">
                {room.teamCode(g.id)}
              </span>
              <span className="muted small num">
                {members.length}/{room.config.maxTeamSize}
              </span>
            </div>
            <MemberChips room={room} members={members} />
            {list(members)}
          </section>
        )
      })}
      {loose.length > 0 && (
        <section>
          <div className="group-head">
            <span className="team-name">Sem equipe</span>
            <span className="muted small num">{loose.length}</span>
          </div>
          <MemberChips room={room} members={loose} />
          {list(loose)}
        </section>
      )}
    </>
  )
}

// Pedido explícito do dono: bater o olho e saber quem de cada equipe desfocou. Depois que a pessoa
// entrega ou a equipe encerra, sair da janela é normal e não gera alerta, então não fica vermelho.
function memberState(room: Room, s: Student): { label: string; lost: boolean } | null {
  if (!s.online) return { label: 'offline', lost: false }
  if (s.finishedAt) return { label: 'entregou', lost: false }
  if (room.phase === 'ended' || room.teams.get(room.teamKey(s))?.closed) return null
  if (!s.status.focused) return { label: 'desfocado', lost: true }
  if (s.signalLost) return { label: 'sem sinal', lost: true }
  return null
}

export function MemberChips({ room, members }: { room: Room; members: Student[] }) {
  if (!members.length) return null
  return (
    <div className="team-members">
      {members.map((s) => {
        const state = memberState(room, s)
        const dot = !s.online ? '' : state?.lost ? ' off' : ' on'
        return (
          <Link key={s.clientId} className={`member${state?.lost ? ' lost' : ''}`} to={studentPath(room.config.roomId, s.clientId)}>
            <i className={`dot${dot}`} />
            <span>{s.name}</span>
            {state && <b>{state.label}</b>}
          </Link>
        )
      })}
    </div>
  )
}

function TileList({ room, students, alarms, movable, mark }: { room: Room; students: Student[]; alarms: ReadonlySet<string>; movable: boolean; mark: string }) {
  // Só muda quando alguém entra ou sai da lista: é o que mantém 40 miniaturas sem medir layout a cada quadro.
  const order = students.map((s) => s.clientId).join()
  return (
    <div className="tiles">
      <AnimatePresence mode="popLayout" initial={false}>
        {students.map((s) => (
          <Tile
            key={s.clientId}
            room={room}
            clientId={s.clientId}
            name={s.name}
            thumb={room.thumbs.get(s.clientId)}
            online={s.online}
            signalLost={s.signalLost}
            alerts={s.alerts}
            beaconMissing={s.beaconOk === false}
            issue={issueOf(room, s)}
            finished={!!s.finishedAt}
            alarm={alarms.has(s.clientId)}
            order={order}
            // Quem já tem a prova carrega o documento da equipe antiga: trocar agora misturaria os dois.
            groups={movable && !s.examGranted && room.config.groups.length ? room.config.groups : undefined}
            groupId={s.groupId}
            mark={mark}
          />
        ))}
      </AnimatePresence>
    </div>
  )
}

interface TileProps {
  ref?: Ref<HTMLDivElement>
  room: Room
  clientId: string
  name: string
  thumb?: string
  online: boolean
  signalLost: boolean
  alerts: number
  beaconMissing: boolean
  issue: string | null
  finished: boolean
  alarm: boolean
  order: string
  groups?: Group[]
  groupId?: string
  // A busca, para marcar o trecho achado no nome.
  mark: string
}

// Só primitivos nas props: o Student é mutado no lugar, então o memo compara os valores que aparecem.
const Tile = memo(function Tile({ ref, room, clientId, name, thumb, online, signalLost, alerts, beaconMissing, issue, finished, alarm, order, groups, groupId, mark }: TileProps) {
  return (
    <motion.div
      ref={ref}
      className="tile-wrap"
      layout
      layoutDependency={order}
      initial={{ opacity: 0, scale: 0, filter: 'blur(8px)' }}
      animate={{ opacity: 1, scale: 1, filter: 'blur(0px)' }}
      exit={{ opacity: 0, scale: 0.6, filter: 'blur(8px)', transition: settle }}
      transition={pop}
    >
      <Link to={studentPath(room.config.roomId, clientId)} className={`tile${online ? '' : ' offline'}${alarm ? ' alarm' : ''}`}>
        {thumb ? <img src={thumb} alt="" draggable={false} decoding="async" /> : <Avatar name={name} />}
        <div className="tile-corner">
          {signalLost && (
            <span className="chip danger">
              <WifiOff size={11} /> sem sinal
            </span>
          )}
          {beaconMissing && (
            <span className="chip danger" title="A tela capturada não mostra a prova">
              <EyeOff size={11} /> selo ausente
            </span>
          )}
          {issue && <span className="chip">{issue}</span>}
          {finished && (
            <span className="chip">
              <Check size={11} /> entregou
            </span>
          )}
          {alerts > 0 && (
            <span className="chip danger num">
              <AlertTriangle size={11} /> {alerts}
            </span>
          )}
        </div>
        <div className="tile-tag">
          <i className={`dot ${online && !signalLost ? 'on' : 'off'}`} />
          <span>
            <Marked text={name} query={mark} />
          </span>
        </div>
      </Link>
      {groups && (
        <Popover
          className="tile-move"
          label={`Equipe de ${name}`}
          title="Mover para a equipe"
          trigger={
            <>
              <span>{groups.find((g) => g.id === groupId)?.name ?? 'Equipe'}</span>
              <ChevronDown size={11} />
            </>
          }
        >
          {(close) =>
            groups.map((g) => (
              <PopoverRow
                key={g.id}
                label={g.name}
                checked={g.id === groupId}
                onSelect={() => {
                  room.moveToGroup(clientId, g.id)
                  close()
                }}
              />
            ))
          }
        </Popover>
      )}
    </motion.div>
  )
})

// ---- alertas

// `count` é a única coisa que invalida o memo: as miniaturas chegam muito mais rápido que os alertas.
const AlertFeed = memo(function AlertFeed({ room, count }: { room: Room; count: number }) {
  if (!count) return <p className="alert-none">Nenhum alerta. Saída de tela cheia, troca de janela e afins aparecem aqui na hora.</p>
  return (
    <div className="alert-feed">
      {room.alerts.slice(0, FEED_LIMIT).map((a, i) => (
        <Link key={`${a.id}:${count - i}`} className={`alert-item${a.severe ? ' severe' : ''}`} to={`${studentPath(room.config.roomId, a.clientId)}?t=${a.at}`}>
          {a.thumb ? <img src={a.thumb} alt="" draggable={false} decoding="async" /> : <span className="alert-noimg" />}
          <span className="alert-text">
            <b>{a.name}</b>
            <span className="kind">{alertLabel(a.kind)}</span>
            {a.detail && <span className="xs faint">{a.detail}</span>}
          </span>
          <time className="xs faint num">{hhmmss(a.at)}</time>
        </Link>
      ))}
    </div>
  )
})

// ---- exportar

function ExportModal({ room, open, onClose }: { room: Room; open: boolean; onClose: () => void }) {
  const streamable = canStreamToDisk()
  const [video, setVideo] = useState(streamable)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const exporting = progress !== null

  const run = async () => {
    setProgress({ done: 0, total: 1 })
    try {
      await exportRoomZip(room, { video: video && streamable, onProgress: (done, total) => setProgress({ done, total }) })
      toast.success('Exportado')
      onClose()
    } catch (err) {
      // Fechar o seletor de arquivo é só desistir.
      if ((err as Error).name !== 'AbortError') toast.error('Não foi possível exportar')
    } finally {
      setProgress(null)
    }
  }

  const csv = () => download(new Blob(['﻿' + room.resultsCsv() + '\n'], { type: 'text/csv;charset=utf-8' }), `${safeName(room.config.title)}.csv`)

  return (
    <Modal open={open} title="Exportar" onClose={() => !exporting && onClose()}>
      <div className={streamable ? undefined : 'dash-off'}>
        <Switch label="Incluir gravações" checked={video && streamable} onChange={setVideo} />
      </div>
      {!streamable && <span className="small warn">Este navegador não grava direto em disco, então o zip vai sem vídeo.</span>}
      {room.storage.mode === 'disk' && <span className="small muted">Com o programa, a pasta da prova já tem tudo, inclusive as gravações. O zip leva só o que ficou no navegador.</span>}
      {progress && (
        <div className="dash-progress" role="progressbar" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done}>
          <i style={{ width: `${Math.min(100, (progress.done / Math.max(1, progress.total)) * 100)}%` }} />
        </div>
      )}
      <div className="row wrap">
        <Pill tone="primary" disabled={exporting} onClick={() => void run()}>
          {exporting && <Loader2 size={16} className="spin" />}
          Baixar zip
        </Pill>
        <Pill disabled={exporting} onClick={csv}>
          Baixar resumo CSV
        </Pill>
      </div>
    </Modal>
  )
}
