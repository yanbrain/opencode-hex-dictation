"use strict"

const { Plugin, Command, Ipc } = require("@opencode/plugin/gui")
const { Schema } = require("effect")
const { readFile } = require("node:fs/promises")
const { execFile } = require("node:child_process")

const STYLE_ID = "hex-dictation-style"

const Dictation = Ipc.define({
  id: "hex-dictation.dictation",
  methods: {
    start: {},
    finish: {},
    cancel: {},
    abort: {},
  },
  events: {
    partial: Schema.String,
    final: Schema.String,
    error: Schema.String,
  },
})

const MIC_ICON =
  '<svg data-slot="icon-svg" width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><use href="#opencode-v2-icon-outline-wave-audio"></use></svg>'

async function apiError(response) {
  let body = ""
  try {
    body = await response.text()
  } catch {}
  let code = `http-${response.status}`
  let message = body
  try {
    const data = JSON.parse(body)
    code = data.code ?? code
    message = data.message ?? data.code ?? body
  } catch {}
  if (code === "dictation-busy") message = "Hex is already dictating. Finish that first."
  const error = new Error(message || `Hex API returned ${response.status}`)
  error.code = code
  return error
}

const plugin = Plugin.define({
  setup(ctx) {
    const dictation = ctx.main(Dictation)
    let active = false
    let lastStable = ""
    let sessionKey = ""
    const cleanups = []

    const buttons = () => document.querySelectorAll("button[data-hex-dictate]")

    const paint = () => {
      for (const el of buttons()) {
        el.setAttribute("data-active", active ? "true" : "false")
        el.setAttribute("aria-pressed", active ? "true" : "false")
        el.setAttribute("aria-label", active ? "Stop dictation" : "Dictate with Hex")
        el.setAttribute("title", active ? "Stop dictation (Hex)" : "Dictate with Hex (Parakeet)")
      }
    }

    const setActive = (next) => {
      active = next
      paint()
    }

    const toast = (error) => {
      try {
        ctx.toast.show({
          variant: "error",
          title: "Hex dictation",
          description: String(error?.message ?? error),
        })
      } catch {}
    }

    const focusEditor = (form) => {
      const editor = (form ?? document).querySelector?.('[data-component="composer-editor"]')
      if (editor && typeof editor.focus === "function") {
        editor.focus()
        return
      }
      try {
        ctx.screen.current()?.composer.focus()
      } catch {}
    }

    const append = (text) => {
      if (!text) return
      const composer = ctx.screen.current()?.composer
      if (!composer) return
      const current = composer.text()
      const separator = current && !/\s$/.test(current) && !/^\s/.test(text) ? " " : ""
      composer.setText(current + separator + text)
    }

    // Append only words that just became stable. Never rewrite text already in
    // the prompt, so edits and deletions stay exactly as the user left them.
    const applyPartial = (stable) => {
      if (!stable) return
      if (ctx.sessions.current()?.key !== sessionKey) return
      if (!lastStable) {
        append(stable)
        lastStable = stable
        return
      }
      if (!stable.startsWith(lastStable)) {
        // Hex says "stable" is never revised, but if it is, adopt the new
        // baseline instead of dropping every later partial.
        lastStable = stable
        return
      }
      const delta = stable.slice(lastStable.length)
      if (delta) append(delta)
      lastStable = stable
    }

    const applyFinal = (final) => {
      if (!final) return
      if (ctx.sessions.current()?.key !== sessionKey) return
      if (!lastStable) {
        append(final)
        lastStable = final
        return
      }
      if (!final.startsWith(lastStable)) {
        lastStable = final
        return
      }
      const delta = final.slice(lastStable.length)
      if (delta) append(delta)
      lastStable = final
    }

    cleanups.push(
      dictation.on("partial", (text) => applyPartial(text)),
      dictation.on("final", (text) => {
        applyFinal(text)
        setActive(false)
      }),
      dictation.on("error", (message) => {
        setActive(false)
        toast(message)
      }),
    )

    const start = (form) => {
      const session = ctx.sessions.current()
      if (!session) return
      lastStable = ""
      sessionKey = session.key
      focusEditor(form)
      setActive(true)
      dictation.start().catch((error) => {
        setActive(false)
        toast(error)
      })
    }

    const stop = () => {
      setActive(false)
      if (ctx.sessions.current()?.key !== sessionKey) {
        dictation.cancel().catch(() => {})
        toast("Dictation cancelled because the session changed.")
        return
      }
      dictation.finish().catch(toast)
    }

    const run = (form) => {
      if (active) stop()
      else start(form)
    }

    const stopForSend = () => {
      setActive(false)
      dictation.cancel().catch((error) => toast(error))
      // Also stops a dictation started with Hex's own shortcut.
      dictation.abort().catch(() => {})
    }

    const composerOf = (target) => {
      if (!(target instanceof Element)) return null
      return target.closest('form[data-component="composer"]')
    }

    const onDocumentKeyDown = (event) => {
      if (event.key !== "Enter" || event.shiftKey || event.isComposing) return
      if (!(event.target instanceof Element)) return
      if (!event.target.closest('[data-component="composer-editor"]')) return
      const menu = document.querySelector('[role="listbox"], [role="menu"]')
      if (menu && menu.getBoundingClientRect().width > 0) return
      stopForSend()
    }

    const onDocumentPointerDown = (event) => {
      if (!(event.target instanceof Element)) return
      const button = event.target.closest("button")
      if (!button || !composerOf(button)) return
      const action = button.getAttribute("data-action") ?? ""
      const label = button.getAttribute("aria-label") ?? ""
      if (action.includes("submit") || action.includes("send") || /send|submit/i.test(label)) {
        stopForSend()
      }
    }

    ctx.add(Command, () => ({
      id: "dictate",
      title: "Dictate with Hex",
      description: "Start or stop local Parakeet dictation",
      keywords: "voice microphone speech parakeet hex dictation",
      section: "prompt",
      bind: "mod+shift+m",
      slash: { name: "dictate" },
      run: () => run(undefined),
    }))

    if (ctx.app.platform !== "desktop" || typeof document === "undefined") return

    // Capture early: some app key handlers stop propagation before the form sees it.
    document.addEventListener("keydown", onDocumentKeyDown, true)
    document.addEventListener("pointerdown", onDocumentPointerDown, true)
    cleanups.push(() => document.removeEventListener("keydown", onDocumentKeyDown, true))
    cleanups.push(() => document.removeEventListener("pointerdown", onDocumentPointerDown, true))

    document.getElementById(STYLE_ID)?.remove()
    const style = document.createElement("style")
    style.id = STYLE_ID
    style.textContent =
      'button[data-hex-dictate][data-active="true"]{outline:1.5px solid #4c8dff !important;outline-offset:1px;color:#4c8dff !important;background:rgba(76,141,255,.14) !important;border-radius:6px}'
    document.head.appendChild(style)
    cleanups.push(() => style.remove())

    // Old builds outlined the whole composer; clear any leftover marker.
    for (const form of document.querySelectorAll('form[data-component="composer"]')) {
      form.removeAttribute("data-hex-active")
    }

    let observer
    let frame
    const boundForms = new WeakSet()
    const boundSends = new WeakSet()

    const bindForm = (form) => {
      if (!form || boundForms.has(form)) return
      boundForms.add(form)
      form.addEventListener("submit", stopForSend, true)
    }

    const bindSend = (send) => {
      if (!send || boundSends.has(send)) return
      boundSends.add(send)
      send.addEventListener("pointerdown", stopForSend, true)
      send.addEventListener("click", stopForSend, true)
    }

    const attach = () => {
      for (const actions of document.querySelectorAll('[data-slot="composer-actions"]')) {
        const form = actions.closest('form[data-component="composer"]')
        bindForm(form)

        const send = actions.querySelector('button[data-action="composer-submit"]')
        bindSend(send)

        if (actions.querySelector("button[data-hex-dictate]")) continue

        const el = document.createElement("button")
        el.type = "button"
        el.setAttribute("data-hex-dictate", "")
        el.setAttribute("data-active", "false")
        el.setAttribute("data-component", "icon-button-v2")
        el.setAttribute("data-size", "normal")
        el.setAttribute("data-variant", "ghost-muted")
        el.className = "size-7 rounded-md p-[6px]"
        el.style.marginInlineEnd = "4px"
        el.innerHTML = MIC_ICON
        el.addEventListener("click", (event) => {
          event.preventDefault()
          event.stopPropagation()
          run(el.closest('form[data-component="composer"]') ?? undefined)
        })

        const sendItem = send ? Array.from(actions.children).find((child) => child.contains(send)) : null
        if (sendItem) actions.insertBefore(el, sendItem)
        else actions.appendChild(el)
      }
      paint()
    }

    const startDom = () => {
      attach()
      if (!document.body) {
        frame = requestAnimationFrame(startDom)
        return
      }
      observer = new MutationObserver(attach)
      observer.observe(document.body, { childList: true, subtree: true })
    }

    startDom()
    cleanups.push(() => {
      if (frame) cancelAnimationFrame(frame)
      observer?.disconnect()
      buttons().forEach((el) => el.remove())
    })

    return () => {
      for (const cleanup of cleanups) cleanup()
    }
  },

  main(ctx) {
    let provider
    let active
    let target

    const message = (error) => String(error?.message ?? error)

    const discover = async () => {
      const os = require("node:os")
      const path = require("node:path")
      const base =
        process.env.HEX_APPLICATION_SUPPORT_DIR ??
        (process.platform === "darwin"
          ? path.join(os.homedir(), "Library", "Application Support", "hex")
          : process.platform === "win32"
            ? path.join(process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming"), "hex")
            : path.join(process.env.XDG_DATA_HOME ?? path.join(os.homedir(), ".local", "share"), "hex"))
      const text = await readFile(path.join(base, "local-api.json"), "utf8")
      const data = JSON.parse(text)
      if (!data?.port || !data?.token) throw new Error("Hex local API is unavailable")
      return data
    }

    const stop = () => {
      const handle = active
      if (!handle) return undefined
      active = undefined
      handle.controller.abort()
      clearInterval(handle.heartbeat)
      return handle
    }

    const start = async (_input, caller) => {
      target = caller?.window
      const previous = stop()
      if (previous) await previous.cancel().catch(() => {})

      const api = await discover()
      const base = `http://127.0.0.1:${api.port}`
      const auth = { Authorization: `Bearer ${api.token}` }
      const response = await fetch(`${base}/dictations`, {
        method: "POST",
        headers: { ...auth, "content-type": "application/json" },
        body: JSON.stringify({ source: "opencode", partials: true }),
      })
      if (!response.ok) throw await apiError(response)
      const created = await response.json()
      if (!created?.id || !created?.ownerToken) throw new Error("Hex returned an invalid dictation id")

      const headers = { ...auth, "x-hex-dictation-token": created.ownerToken }
      const controller = new AbortController()
      const handle = {
        id: created.id,
        base,
        headers,
        controller,
        heartbeat: undefined,
        cancel: () => fetch(`${base}/dictations/${created.id}/cancel`, { method: "POST", headers }).then(() => {}),
      }
      handle.heartbeat = setInterval(() => {
        void fetch(`${base}/dictations/${created.id}/heartbeat`, { method: "POST", headers }).catch(() => {})
      }, 3000)
      active = handle

      void (async () => {
        try {
          const stream = await fetch(`${base}/dictations/${created.id}/partials`, {
            headers,
            signal: controller.signal,
          })
          if (!stream.ok) throw await apiError(stream)
          if (!stream.body) throw new Error("Hex returned no partial stream")
          const reader = stream.body.getReader()
          const decoder = new TextDecoder()
          let buffer = ""
          const processLine = (line) => {
            const trimmed = line.trimEnd()
            if (!trimmed.startsWith("data:")) return
            const data = trimmed.slice(5).trim()
            if (!data) return
            const part = JSON.parse(data)
            const stable = part.stable ?? ""
            if (stable) provider.emit("partial", stable, target)
          }
          while (true) {
            const { value, done } = await reader.read()
            if (done) break
            buffer += decoder.decode(value, { stream: true })
            let index
            while ((index = buffer.indexOf("\n")) >= 0) {
              const line = buffer.slice(0, index)
              buffer = buffer.slice(index + 1)
              processLine(line)
            }
          }
          if (buffer.trim()) processLine(buffer)
          if (active === handle) {
            active = undefined
            clearInterval(handle.heartbeat)
            void handle.cancel().catch(() => {})
            provider.emit("error", "Hex partial stream ended", target)
          }
        } catch (error) {
          if (active === handle) {
            active = undefined
            clearInterval(handle.heartbeat)
            void handle.cancel().catch(() => {})
            provider.emit("error", message(error), target)
          }
        }
      })()
    }

    const finish = async () => {
      const handle = stop()
      if (!handle) return
      try {
        const response = await fetch(`${handle.base}/dictations/${handle.id}/finish`, {
          method: "POST",
          headers: handle.headers,
        })
        if (!response.ok) throw await apiError(response)
        const result = await response.json()
        provider.emit("final", result.transcript ?? "", target)
      } catch (error) {
        provider.emit("error", message(error), target)
      }
    }

    const cancel = async () => {
      const handle = stop()
      if (!handle) return
      try {
        await handle.cancel()
      } catch (error) {
        provider.emit("error", message(error), target)
      }
    }

    const abort = async () => {
      const os = require("node:os")
      const path = require("node:path")
      const candidates = [
        process.env.HEX_BIN,
        "hex",
        path.join(os.homedir(), ".local", "bin", "hex"),
      ].filter(Boolean)

      for (const candidate of candidates) {
        const ok = await new Promise((resolve) => {
          execFile(candidate, ["dictation", "cancel"], { timeout: 5000 }, (error) => resolve(!error))
        })
        if (ok) return
      }
    }

    provider = ctx.provide(Dictation, { start, finish, cancel, abort })

    return () => {
      const handle = stop()
      if (handle) void handle.cancel().catch(() => {})
    }
  },
})

module.exports = plugin
