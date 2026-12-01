/**
 * Copyright (c) 2026 ✧✼ Y U M E ✼✧ (yume-real)
 * Released under the MIT License - see LICENSE.
 *
 * Discord Rich Presence for OpenCode.
 *
 * Talks directly to Discord's local IPC socket, so it needs no dependencies
 * and no bot token - only the desktop Discord client running.
 *
 * The plugin is loaded once per location, so the Discord connection is shared
 * between all instances and only one socket is ever opened.
 *
 * Everything below can be tuned from opencode.jsonc:
 *
 * "plugins": [{
 *   "package": "./plugins/discord-presence",
 *   "options": {
 *     "details": "OpenCode · {project}",
 *     "busy": "Writing code…",
 *     "idle": "Browsing the code",
 *     "retry": "Waiting for a response…",
 *     "asking": "Waiting for approval…",
 *     "showProject": true,
 *     "idleAfter": 60000,
 *     "clearAfter": 1800000,
 *     "showElapsed": true,
 *     "buttons": [{ "label": "OpenCode", "url": "https://opencode.ai" }],
 *     "clientId": "1466770544748662819",
 *     "debug": false,
 *     "enabled": true
 *   }
 * }]
 */
import { Plugin } from "@opencode/plugin"
import net from "node:net"
import path from "node:path"
import { randomUUID } from "node:crypto"
import { appendFile } from "node:fs/promises"

const RECONNECT_MS = 15_000
const MIN_PUSH_INTERVAL_MS = 4_000

const CONNECT_TIMEOUT_MS = 5_000
const HANDSHAKE_TIMEOUT_MS = 8_000
const ASKING_TIMEOUT_MS = 10 * 60_000

const DEBUG_LOG = path.join(process.env.TEMP ?? process.cwd(), "opencode", "discord-presence.log")

let debugEnabled = process.env.OPENCODE_DISCORD_DEBUG === "1"

function log(message: string): void {
  if (!debugEnabled) return
  void appendFile(DEBUG_LOG, `${new Date().toISOString()} ${message}\n`).catch(() => {})
}

type Button = { label: string; url: string }

type Options = {
  enabled: boolean
  clientId: string
  details: string
  busy: string
  idle: string
  retry: string
  asking: string
  showProject: boolean
  idleAfter: number
  clearAfter: number
  showElapsed: boolean
  buttons: Button[]
  debug: boolean
}

function readOptions(raw: Readonly<Record<string, unknown>>): Options {
  const str = (value: unknown, fallback: string, max: number): string =>
    typeof value === "string" && value.trim() ? value.slice(0, max) : fallback

  const num = (value: unknown, fallback: number, min: number): number =>
    typeof value === "number" && Number.isFinite(value) && value >= min ? value : fallback

  const buttons = Array.isArray(raw.buttons)
    ? raw.buttons
        .filter((button): button is Button => {
          if (!button || typeof button !== "object") return false
          const { label, url } = button as Partial<Button>
          return typeof label === "string" && label.length > 0 && typeof url === "string" && /^https?:\/\//.test(url)
        })
        .slice(0, 2)
    : []

  return {
    enabled: raw.enabled !== false,
    clientId: process.env.OPENCODE_DISCORD_CLIENT_ID ?? str(raw.clientId, "1466770544748662819", 32),
    details: str(raw.details, "OpenCode · {project}", 128),
    busy: str(raw.busy, "Writing code…", 128),
    idle: str(raw.idle, "Browsing the code", 128),
    retry: str(raw.retry, "Waiting for a response…", 128),
    asking: str(raw.asking, "Waiting for approval…", 128),
    showProject: raw.showProject !== false,
    idleAfter: num(raw.idleAfter, 60_000, 5_000),
    clearAfter: num(raw.clearAfter, 30 * 60_000, 0),
    showElapsed: raw.showElapsed !== false,
    buttons: buttons.length > 0 ? buttons : [{ label: "OpenCode", url: "https://opencode.ai" }],
    debug: raw.debug === true,
  }
}

type Activity = {
  details?: string
  state?: string
  timestamps?: { start?: number }
  buttons?: { label: string; url: string }[]
}

function frame(op: number, body: unknown): Buffer {
  const payload = Buffer.from(JSON.stringify(body), "utf8")
  const header = Buffer.alloc(8)
  header.writeInt32LE(op, 0)
  header.writeInt32LE(payload.length, 4)
  return Buffer.concat([header, payload])
}

class DiscordRPC {
  private socket: net.Socket | undefined
  private buffer = Buffer.alloc(0)
  private ready = false
  private connecting: Promise<boolean> | undefined
  private retry: ReturnType<typeof setTimeout> | undefined
  private closed = false
  private announced = false
  private last: Activity | null | undefined

  constructor(private readonly clientID: string) {}

  async setActivity(activity: Activity | null): Promise<boolean> {
    this.last = activity
    if (!(await this.ensure())) return false
    return this.flush()
  }

  async clear(): Promise<void> {
    await this.setActivity(null)
  }

  destroy(): void {
    this.closed = true
    if (this.retry) clearTimeout(this.retry)
    this.retry = undefined
    this.drop()
  }

  private flush(): boolean {
    const socket = this.socket
    if (!socket || !this.ready || this.last === undefined) return false
    const activity = this.last
    try {
      socket.write(
        frame(1, {
          cmd: "SET_ACTIVITY",
          args: { pid: process.pid, activity },
          nonce: randomUUID(),
        }),
      )
      return true
    } catch {
      this.drop()
      return false
    }
  }

  private drop(): void {
    this.ready = false
    this.buffer = Buffer.alloc(0)
    if (!this.socket) return
    this.socket.removeAllListeners()
    this.socket.destroy()
    this.socket = undefined
  }

  private scheduleRetry(): void {
    if (this.closed || this.retry) return
    this.retry = setTimeout(() => {
      this.retry = undefined
      void this.ensure()
    }, RECONNECT_MS)
    this.retry.unref?.()
  }

  private async ensure(): Promise<boolean> {
    if (this.closed) return false
    if (this.ready) return true
    if (this.connecting) return this.connecting

    this.connecting = this.connect().finally(() => {
      this.connecting = undefined
    })
    const ready = await this.connecting
    if (!ready) this.scheduleRetry()
    return ready
  }

  private async connect(): Promise<boolean> {
    for (let index = 0; index < 10; index++) {
      if (this.closed) return false
      if (await this.attempt(index)) return true
    }
    log("no Discord IPC pipe answered")
    return false
  }

  private attempt(index: number): Promise<boolean> {
    return new Promise((resolve) => {
      let settled = false
      const socket = net.connect({ path: `\\\\.\\pipe\\discord-ipc-${index}` })

      const fail = (reason?: string) => {
        if (settled) return
        if (reason && !reason.includes("ENOENT")) log(`ipc-${index}: ${reason}`)
        settled = true
        clearTimeout(timer)
        socket.removeAllListeners()
        socket.destroy()
        resolve(false)
      }

      const timer = setTimeout(() => fail("connect timeout"), CONNECT_TIMEOUT_MS)

      socket.once("error", (error: Error) => fail(error.message))
      socket.once("connect", () => {
        this.socket = socket
        this.buffer = Buffer.alloc(0)
        this.ready = false

        socket.on("data", (chunk) => this.receive(chunk))
        socket.on("error", (error: Error) => {
          log(`socket error: ${error.message}`)
          this.ready = false
          this.drop()
          this.scheduleRetry()
        })
        socket.on("close", () => {
          log("socket closed")
          this.ready = false
          this.socket = undefined
          this.buffer = Buffer.alloc(0)
          this.scheduleRetry()
        })

        socket.write(frame(0, { v: 1, client_id: this.clientID }))

        const started = Date.now()
        const wait = setInterval(() => {
          if (settled) {
            clearInterval(wait)
            return
          }
          if (this.ready) {
            settled = true
            clearInterval(wait)
            clearTimeout(timer)
            if (!this.announced) {
              this.announced = true
              log(`connected to Discord via ipc-${index}`)
            }
            resolve(true)
            return
          }
          if (Date.now() - started > HANDSHAKE_TIMEOUT_MS) {
            clearInterval(wait)
            fail("handshake timeout")
          }
        }, 50)
        wait.unref?.()
      })
    })
  }

  private receive(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk])
    while (this.buffer.length >= 8) {
      const op = this.buffer.readInt32LE(0)
      const length = this.buffer.readInt32LE(4)
      if (this.buffer.length < 8 + length) return
      const payload = this.buffer.subarray(8, 8 + length)
      this.buffer = this.buffer.subarray(8 + length)

      if (op === 3) {
        try {
          this.socket?.write(frame(4, JSON.parse(payload.toString("utf8"))))
        } catch {
          // ignore broken ping
        }
        continue
      }
      if (op !== 1) continue

      const text = payload.toString("utf8")
      try {
        const message = JSON.parse(text) as { evt?: string; cmd?: string; data?: unknown }
        if (message.evt === "READY" || message.cmd === "DISPATCH") {
          this.ready = true
          this.flush()
        }
      } catch {
        // ignore malformed frames
      }
    }
  }
}

type SharedState = {
  rpc?: DiscordRPC
  clientId?: string
  users: number
  ownerDirectory: string
  ownerActivity: number
}

// The plugin runs once per location, but Discord shows one presence. The
// connection and the "who is on screen" bookkeeping are shared through
// globalThis so every copy of this module in the process uses one socket.
const SHARED_KEY = Symbol.for("opencode.discord-presence")
const globalState = globalThis as unknown as Record<symbol, SharedState | undefined>
const state = (globalState[SHARED_KEY] ??= { users: 0, ownerDirectory: "", ownerActivity: 0 })

function acquire(clientId: string): DiscordRPC {
  if (state.rpc && state.clientId !== clientId) {
    state.rpc.destroy()
    state.rpc = undefined
  }
  if (!state.rpc) {
    state.rpc = new DiscordRPC(clientId)
    state.clientId = clientId
  }
  state.users += 1
  return state.rpc
}

function release(): void {
  state.users -= 1
  if (state.users > 0) return
  state.rpc?.destroy()
  state.rpc = undefined
  state.clientId = undefined
}

function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value
}

export const DiscordPresence = Plugin.define({
  id: "discord-presence",
  setup(ctx) {
    const options = readOptions(ctx.options)
    if (!options.enabled) return
    if (options.debug) debugEnabled = true

    const base = path.basename(ctx.location.directory)
    const project = base && base !== "." && base !== "\\" && base !== "/" ? base : "OpenCode"
    const rendered = options.details
      .replaceAll("{project}", options.showProject ? project : "")
      .replace(/\s*[·|\-–—]\s*$/u, "")
      .trim()
    const details = truncate(rendered || "OpenCode", 128)
    log(
      `loaded ${project}: details="${details}" busy="${options.busy}" idleAfter=${options.idleAfter} clearAfter=${options.clearAfter} elapsed=${options.showElapsed} buttons=${options.buttons.length}`,
    )

    let sessionID: string | undefined
    let startedAt: number | undefined
    let status: "busy" | "idle" | "retry" | "asking" = "idle"
    let lastEvent = Date.now()
    let idleTimer: ReturnType<typeof setTimeout> | undefined
    let statusTimer: ReturnType<typeof setTimeout> | undefined
    let pushTimer: ReturnType<typeof setTimeout> | undefined
    let lastPushAt = 0

    const rpc = acquire(options.clientId)

    const push = () => {
      if (pushTimer) {
        clearTimeout(pushTimer)
        pushTimer = undefined
      }
      if (state.ownerActivity > lastEvent) return
      state.ownerDirectory = ctx.location.directory
      state.ownerActivity = lastEvent
      lastPushAt = Date.now()
      void rpc.setActivity({
        details,
        state:
          status === "busy"
            ? options.busy
            : status === "retry"
              ? options.retry
              : status === "asking"
                ? options.asking
                : options.idle,
        timestamps: options.showElapsed && startedAt ? { start: startedAt } : undefined,
        buttons: options.buttons.length > 0 ? options.buttons : undefined,
      })
    }

    // Discord allows only a handful of presence updates per 20 seconds, and the
    // event stream is chatty, so pushes are throttled.
    const schedulePush = () => {
      if (pushTimer) return
      const wait = Math.max(0, MIN_PUSH_INTERVAL_MS - (Date.now() - lastPushAt))
      pushTimer = setTimeout(push, wait)
      pushTimer.unref?.()
    }

    const touch = () => {
      lastEvent = Date.now()
      if (idleTimer) clearTimeout(idleTimer)
      idleTimer = undefined
      if (options.clearAfter <= 0) return
      idleTimer = setTimeout(() => {
        if (Date.now() - lastEvent < options.clearAfter) return
        if (state.ownerDirectory === ctx.location.directory) void rpc.clear()
      }, options.clearAfter)
      idleTimer.unref?.()
    }

    const setStatus = (next: "busy" | "idle" | "retry" | "asking") => {
      if (status === next) return
      status = next
      log(`status ${next} - ${project}`)
      schedulePush()
    }

    // Any session activity (step, tool call, streamed token) means work is
    // happening; the status falls back to idle when the stream goes quiet.
    const markBusy = () => {
      touch()
      if (statusTimer) clearTimeout(statusTimer)
      statusTimer = setTimeout(() => setStatus("idle"), options.idleAfter)
      statusTimer.unref?.()
      setStatus("busy")
    }

    touch()
    push()

    const controller = new AbortController()
    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({ signal: controller.signal })) {
          const data = event.data as { sessionID?: string; status?: { type?: string } } | undefined
          const location = (event as { location?: { directory?: string } }).location

          if (location?.directory && location.directory !== ctx.location.directory) continue

          if (event.type === "permission.asked") {
            touch()
            if (statusTimer) clearTimeout(statusTimer)
            statusTimer = setTimeout(() => setStatus("idle"), ASKING_TIMEOUT_MS)
            statusTimer.unref?.()
            setStatus("asking")
            continue
          }

          if (event.type === "permission.replied") {
            markBusy()
            continue
          }

          if (!event.type.startsWith("session.")) continue

          if (event.type === "session.created" || event.type === "session.updated") {
            if (data?.sessionID) sessionID = data.sessionID
            startedAt ??= Date.now()
            touch()
            schedulePush()
            continue
          }

          if (event.type === "session.status") {
            if (data?.sessionID && sessionID && data.sessionID !== sessionID) continue
            const type = data?.status?.type
            touch()
            if (type === "retry") setStatus("retry")
            else if (type === "busy") markBusy()
            else setStatus("idle")
            continue
          }

          if (event.type === "session.idle") {
            touch()
            setStatus("idle")
            continue
          }

          // Step, tool, reasoning and text events: the assistant is working.
          markBusy()
        }
      } catch (error) {
        if (!controller.signal.aborted) log(`event stream ended: ${error}`)
      }
    })()

    return () => {
      controller.abort()
      if (idleTimer) clearTimeout(idleTimer)
      if (statusTimer) clearTimeout(statusTimer)
      if (pushTimer) clearTimeout(pushTimer)
      if (state.ownerDirectory === ctx.location.directory) {
        state.ownerDirectory = ""
        state.ownerActivity = 0
        void rpc.clear()
      }
      release()
    }
  },
})

export default DiscordPresence
