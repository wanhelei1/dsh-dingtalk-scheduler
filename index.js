// dsh-dingtalk-scheduler — Host entry.
//
// Architecture:
//   * TaskStore  (lib/store.js)  — durable tasks + images, survived restarts.
//   * DwsRunner  (lib/dws.js)    — every DingTalk call goes through dws CLI
//                                  running as the logged-in user.
//   * Scheduler  (below)         — one timer per task, fires at the exact
//                                  sendAt, verifies the target conversation,
//                                  then sends through dws.
//   * Service    (below)         — one Host service `dingtalkScheduler`,
//                                  exposed to the browser panel and to the
//                                  agent tool through the same methods.
//
// Verification-first design (会话选择无错误):
//   createTask accepts only an openConversationId that the dws conversation
//   list actually returned; the panel and the agent tool both resolve names
//   through that list, and the scheduler re-verifies the conversation exists
//   right before sending.

import path from 'node:path'
import os from 'node:os'
import { TaskStore } from './lib/store.js'
import { DwsRunner } from './lib/dws.js'

function resolveCommand(configured) {
  const candidate = typeof configured === 'string' && configured.trim() ? configured.trim() : 'dws'
  return candidate
}

export const name = 'dingtalkScheduler'
export const inject = ['tools']

// No `export const Config`: the Host half keeps ZERO external dependencies so
// cold-boot loading can never depend on peer-package resolution (the profile
// may carry a different schemastery version than the harness itself). The row
// `config` from the profile patch is read as plain JSON; values set there
// override these defaults, unknown keys are ignored.
export const DEFAULTS = {
  dwsCommand: 'dws',
  dataDir: path.join(os.homedir(), '.dsh-dingtalk-scheduler'),
  leadMs: 3000,
  graceMs: 5 * 60_000,
}

function resolveSettings(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const boundedInt = (value, fallback, min, max) => {
    const n = Number(value)
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.trunc(n))) : fallback
  }
  return {
    dwsCommand: typeof source.dwsCommand === 'string' && source.dwsCommand.trim()
      ? source.dwsCommand.trim() : DEFAULTS.dwsCommand,
    dataDir: typeof source.dataDir === 'string' && source.dataDir.trim()
      ? source.dataDir.trim() : DEFAULTS.dataDir,
    leadMs: boundedInt(source.leadMs, DEFAULTS.leadMs, 0, 60_000),
    graceMs: boundedInt(source.graceMs, DEFAULTS.graceMs, 0, 24 * 60 * 60_000),
  }
}

const MISSED_PAST_MS = 60_000 // a send date older than this on load is failed, never sent

export function apply(ctx, config = {}) {
  const log = (level, message) => { try { ctx.logger?.[level]?.(`[dsh-dingtalk-scheduler] ${message}`) } catch { /* best effort */ } }
  const settings = resolveSettings(config)

  let runner
  try {
    // Config path is validated lazily inside the runner; a bad explicit path
    // surfaces through status() instead of breaking plugin activation.
    runner = new DwsRunner({ command: resolveCommand(settings.dwsCommand), logger: ctx.logger })
  } catch (error) {
    log('warn', `dws 配置异常，插件将以未就绪状态运行：${error?.message ?? error}`)
    runner = new DwsRunner({ command: 'dws', logger: ctx.logger })
  }

  const store = new TaskStore(settings.dataDir)
  const timers = new Map() // taskId -> timeout disposer
  const inFlight = new Set() // taskIds currently sending

  // ---- verification of the target conversation (no-error targeting) ----

  let conversationCache
  let conversationCacheAt = 0

  async function verifiedConversations({ force = false } = {}) {
    const now = Date.now()
    if (!force && conversationCache && now - conversationCacheAt < 30_000) {
      return { fromCache: true, ...conversationCache }
    }
    const result = await runner.conversations()
    conversationCache = result
    conversationCacheAt = now
    return { fromCache: false, ...result }
  }

  async function ensureConversationExists(conversationId, { preferCache = true } = {}) {
    const { ok, items, message } = await verifiedConversations({ force: !preferCache })
    if (!ok) return { ok: false, message }
    const hit = items.find((item) => item.id === conversationId)
    if (!hit) {
      return { ok: false, message: `会话 ${conversationId} 不在当前钉钉账号的会话列表中，已拒绝创建/发送` }
    }
    return { ok: true, conversation: hit }
  }

  // ---- sending loop ----

  async function sendTask(task) {
    if (inFlight.has(task.id)) return
    inFlight.add(task.id)
    const timersEntry = timers.get(task.id)
    timers.delete(task.id)
    timersEntry?.()
    try {
      await store.update(task.id, { status: 'sending' })
      const image = store.imagePath(task.id)
      const verify = await ensureConversationExists(task.conversationId, { preferCache: true })
      if (!verify.ok) {
        await store.update(task.id, {
          status: 'failed',
          lastError: `发送前验证失败：${verify.message}`,
          attempts: (task.attempts ?? 0) + 1,
        })
        return
      }
      const alt = task.note?.trim() || task.conversationName || '定时图片'
      const result = await runner.sendImage({
        conversationId: task.conversationId,
        imageRelativePath: path.basename(image),
        cwd: path.dirname(image),
        alt,
      })
      if (result.ok) {
        await store.update(task.id, {
          status: 'sent', sentAt: Date.now(),
          attempts: (task.attempts ?? 0) + 1,
          receipt: result.receipt, lastError: '',
        })
        log('info', `任务 ${task.id} 已发送至 ${task.conversationName || task.conversationId}`)
      } else {
        await store.update(task.id, {
          status: 'failed',
          lastError: result.message,
          attempts: (task.attempts ?? 0) + 1,
        })
        log('warn', `任务 ${task.id} 发送失败：${result.message}`)
      }
    } catch (error) {
      await store.update(task.id, {
        status: 'failed', lastError: String(error?.message ?? error), attempts: (task.attempts ?? 0) + 1,
      }).catch(() => {})
      log('warn', `任务 ${task.id} 发送异常：${error?.message ?? error}`)
    } finally {
      inFlight.delete(task.id)
    }
  }

  function schedule(task, { immediate = false } = {}) {
    if (timers.has(task.id) || task.status !== 'pending') return
    const delay = task.sendAt - Date.now() - settings.leadMs
    if (immediate && delay <= 0) {
      sendTask(task)
      return
    }
    const capped = Math.max(0, delay)
    const disposer = ctx.timer.timeout(() => {
      const fresh = store.get(task.id)
      if (fresh && fresh.status === 'pending') sendTask(fresh)
    }, capped)
    timers.set(task.id, disposer)
    if (capped > 2147483_000) {
      // Node timeout cap: re-arm for very distant dates at half the cap.
      timers.delete(task.id)
      disposer()
      const rearm = ctx.timer.timeout(() => schedule(store.get(task.id) ?? task), 2147480_000)
      timers.set(task.id, rearm)
    }
  }

  // ---- Host service (panel + tool share these methods) ----
  //
  // Remote participation without any DSH import: the service is a CLASS whose
  // prototype carries the typert-protocol method-marker descriptor (plain
  // string key, structural contract — see lib/PROTOCOL-NOTES.md). The gateway's
  // SRC fallback builds wire descriptors from the real function signatures with
  // src-json codecs, so no typert manifest is needed; exporting none also keeps
  // typert-loader's cold-boot manifest validation away from this package
  // entirely (the root cause of the 2026-11-30 crashes).

  const REMOTE_METHOD_DESCRIPTOR_KEY = '@deepseek-ai/dsh-typert-protocol/remote-methods'

  function markRemoteMethods(prototype, methodNames) {
    const previous = Object.getOwnPropertyDescriptor(prototype, REMOTE_METHOD_DESCRIPTOR_KEY)?.value
    const inherited = previous?.version === 1 && Array.isArray(previous.methods) ? previous.methods : []
    const markers = methodNames.map((methodName) => Object.freeze({
      method: methodName,
      invocation: Object.freeze({ kind: 'direct' }),
    }))
    Object.defineProperty(prototype, REMOTE_METHOD_DESCRIPTOR_KEY, {
      configurable: true,
      value: Object.freeze({ version: 1, methods: Object.freeze([...inherited, ...markers]) }),
    })
  }

  class DingtalkSchedulerService {
    constructor(deps) { this.deps = deps }

    async status() { return this.deps.status() }

    async conversations() { return this.deps.conversations() }

    async tasks() { return this.deps.tasks() }

    async createTask(payload) { return this.deps.createTask(payload) }

    async deleteTask(payload) { return this.deps.deleteTask(payload) }

    async runTask(payload) { return this.deps.runTask(payload) }
  }
  markRemoteMethods(DingtalkSchedulerService.prototype, [
    'status', 'conversations', 'tasks', 'createTask', 'deleteTask', 'runTask',
  ])

  const impl = {
    status: async () => {
      const dws = await runner.status()
      return {
        ok: true,
        dws,
        tasks: {
          total: store.tasks.length,
          pending: store.tasks.filter((task) => task.status === 'pending').length,
          sent: store.tasks.filter((task) => task.status === 'sent').length,
          failed: store.tasks.filter((task) => task.status === 'failed').length,
        },
        now: Date.now(),
      }
    },

    conversations: async () => {
      const result = await verifiedConversations({ force: true })
      if (!result.ok) return { ok: false, code: result.code, message: result.message }
      return { ok: true, items: result.items }
    },

    tasks: async () => {
      const tasks = store.list()
      const withImages = []
      for (const task of tasks) {
        withImages.push({ ...task, imageDataUrl: await store.readImageAsDataUrl(task.id) })
      }
      return { ok: true, items: withImages }
    },

    createTask: async (payload = {}) => {
      const image = imageOf(payload)
      const sendAt = normalizeSendAt(payload.sendAt)
      // The conversation must come from the verified list.
      const verify = await ensureConversationExists(String(payload.conversationId ?? ''), { preferCache: false })
      if (!verify.ok) return { ok: false, message: verify.message }
      const task = await store.create({
        conversationId: verify.conversation.id,
        conversationName: payload.conversationName || verify.conversation.name,
        sendAt, note: typeof payload.note === 'string' ? payload.note : '',
        image,
      })
      schedule(store.get(task.id))
      log('info', `已创建定时任务 ${task.id}：${new Date(sendAt).toLocaleString('sv-SE')} -> ${task.conversationName || task.conversationId}`)
      return { ok: true, task }
    },

    deleteTask: async (payload = {}) => {
      const removed = await store.remove(String(payload.taskId ?? ''))
      if (!removed) return { ok: false, message: '任务不存在或已删除' }
      const disposer = timers.get(String(payload.taskId))
      timers.delete(String(payload.taskId))
      disposer?.()
      return { ok: true }
    },

    runTask: async (payload = {}) => {
      const task = store.get(String(payload.taskId ?? ''))
      if (!task) return { ok: false, message: '任务不存在' }
      if (inFlight.has(task.id)) return { ok: false, message: '任务正在发送中' }
      if (task.status === 'sent') return { ok: false, message: '任务已发送；如需重发请新建任务' }
      await store.update(task.id, { status: 'pending' })
      sendTask(store.get(task.id))
      return { ok: true, task: store.view(store.get(task.id)) }
    },
  }

  const service = new DingtalkSchedulerService(impl)
  service.typertRemote = Object.freeze({ service, serviceKey: name, namespace: name })
  ctx.provide(name, service)

  // ---- agent tool: one tool, action parameter ----

  const toolDisposers = []
  const registerTool = (definition) => {
    const dispose = ctx.tools.register(definition)
    if (typeof dispose === 'function') toolDisposers.push(dispose)
  }

  const taskSchema = {
    type: 'object',
    properties: {
      id: { type: 'string', description: '任务 ID' },
      status: { type: 'string', description: 'pending / sending / sent / failed' },
      conversationName: { type: 'string', description: '目标会话名称（群名或单聊对象）' },
      conversationId: { type: 'string', description: '目标会话 openConversationId' },
      sendAtLocal: { type: 'string', description: '计划发送时间（本地时区）' },
      imageName: { type: 'string', description: '已保存的图片文件名' },
      note: { type: 'string', description: '备注' },
      sentAt: { type: 'number', description: '实际发送完成时间戳（毫秒）' },
      lastError: { type: 'string', description: '最近一次失败原因（成功为空）' },
    },
    additionalProperties: true,
  }

  registerTool({
    name: 'dingtalk_scheduler',
    description:
      '创建、查询或删除"定时把图片发到钉钉会话"的任务（dws 官方 CLI 通道，以当前登录用户身份发送）。' +
      '时间未到由插件准时发送；重启错过的任务在宽限期内补发。' +
      '使用前提：本机已安装 dws 并完成 `dws auth login`（在 DSH 外的终端执行一次即可）。',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['conversations', 'create', 'list', 'delete', 'run', 'status'],
          description:
            'conversations=列出钉钉会话（含 id/名称/类型）；create=新建定时任务；list=查看全部任务；' +
            'delete=删除任务；run=立即执行某任务；status=检查 dws 登录状态',
        },
        conversationId: { type: 'string', description: 'create 必填：目标会话的 openConversationId，来自 conversations 的返回' },
        sendAt: {
          type: 'string',
          description: 'create 必填：发送时刻，本地时区，格式 "YYYY-MM-DD HH:mm" 或 "YYYY-MM-DD HH:mm:ss"，须晚于当前时间',
        },
        imagePath: { type: 'string', description: 'create 必填：本机图片绝对路径（PNG/JPG/GIF/WEBP/BMP，≤20MB）' },
        note: { type: 'string', description: '可选：任务备注，同时作为图片的替代文字' },
        taskId: { type: 'string', description: 'delete/run 必填：任务 ID' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (args, value) => {
        const lines = []
        const v = value ?? {}
        if (v.ok !== true && v.message) lines.push(`失败：${v.message}`)
        if (Array.isArray(v.items)) {
          for (const item of v.items) {
            if (item.type === 'group' || item.type === 'direct') {
              lines.push(`${item.id}  ${item.type === 'group' ? '[群]' : '[单聊]'}  ${item.name}`)
            } else {
              lines.push(`${item.id}  ${item.status}  ${item.sendAtLocal}  ${item.conversationName}  ${item.lastError ? '失败:' + item.lastError : ''}`)
            }
          }
        }
        if (v.task) {
          lines.push(`任务 ${v.task.id}：${v.task.sendAtLocal} -> ${v.task.conversationName}（${v.task.status}）`)
        }
        if (v.dws) {
          lines.push(`dws：${v.dws.authenticated === true ? '已登录' : `未登录（${v.dws.message ?? ''}）`}`)
        }
        return [{ type: 'text', text: lines.length ? lines.join('\n') : JSON.stringify(v) }]
      },
    },
    timeoutMs: 120_000,
    async execute(args) {
      const a = args ?? {}
      try {
        if (a.action === 'conversations') {
          const result = await service.conversations()
          const items = result.ok ? result.items : []
          return { ok: result.ok, message: result.ok ? undefined : result.message, items }
        }
        if (a.action === 'status') return await service.status()
        if (a.action === 'list') {
          const result = await service.tasks()
          return { ok: true, items: result.items.map((task) => { const { imageDataUrl, ...rest } = task; return rest }) }
        }
        if (a.action === 'create') {
          if (!a.conversationId) return { ok: false, message: '缺少 conversationId，请先用 action=conversations 获取' }
          if (!a.sendAt) return { ok: false, message: '缺少 sendAt（格式 YYYY-MM-DD HH:mm:ss）' }
          if (!a.imagePath) return { ok: false, message: '缺少 imagePath（本机图片绝对路径）' }
          const result = await service.createTask({
            conversationId: a.conversationId,
            sendAt: a.sendAt,
            imagePath: a.imagePath,
            note: a.note,
          })
          return result
        }
        if (a.action === 'delete') {
          if (!a.taskId) return { ok: false, message: '缺少 taskId' }
          return await service.deleteTask({ taskId: a.taskId })
        }
        if (a.action === 'run') {
          if (!a.taskId) return { ok: false, message: '缺少 taskId' }
          return await service.runTask({ taskId: a.taskId })
        }
        return { ok: false, message: `未知 action：${a.action}` }
      } catch (error) {
        return { ok: false, message: String(error?.message ?? error) }
      }
    },
  })

  // ---- boot: load store, reconcile missed tasks, arm timers ----
  // Everything here is best-effort: a broken data dir or one poisoned task
  // record must never reject this promise (an unhandled rejection at boot
  // could take the whole host process down).

  const boot = (async () => {
    try {
      await store.load()
    } catch (error) {
      log('warn', `任务数据加载失败：${error?.message ?? error}`)
      return
    }
    try {
      const now = Date.now()
      for (const task of store.tasks) {
        if (task.status === 'pending') {
          const lateBy = now - task.sendAt
          if (lateBy > MISSED_PAST_MS && lateBy > settings.graceMs) {
            await store.update(task.id, { status: 'failed', lastError: 'DSH 重启期间错过发送时间且超出宽限期' })
          } else {
            schedule(task, { immediate: lateBy > 0 })
          }
        }
        if (task.status === 'sending') {
          // crashed mid-send: allow a manual retry
          await store.update(task.id, { status: 'failed', lastError: '上次发送被中断，可手动重试' })
        }
      }
    } catch (error) {
      log('warn', `启动对账中断（不影响插件运行）：${error?.message ?? error}`)
    }
  })()
  boot.catch((error) => { log('warn', `启动任务意外失败：${error?.message ?? error}`) })

  ctx.effect(() => () => {
    // Sync disposer per the Cordis effect contract; the boot promise above
    // already carries its own rejection handler.
    for (const disposer of timers.values()) { try { disposer() } catch { /* best effort */ } }
    timers.clear()
    for (const disposer of toolDisposers) { try { disposer() } catch { /* best effort */ } }
  }, 'dingtalk-scheduler')
}

// ---- helpers ----

function imageOf(payload) {
  if (typeof payload.imageDataUrl === 'string' && payload.imageDataUrl) return { dataUrl: payload.imageDataUrl }
  if (typeof payload.imagePath === 'string' && payload.imagePath) return { sourcePath: payload.imagePath }
  return {}
}

function normalizeSendAt(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value !== 'string' || !value.trim()) throw new Error('缺少 sendAt')
  const text = value.trim().replace('T', ' ')
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})[ ](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?$/.exec(text)
  if (!match) throw new Error(`sendAt 无法解析：${value}（格式 YYYY-MM-DD HH:mm:ss，本地时区）`)
  const [, y, mo, d, h, mi, s] = match
  const date = new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s ?? 0))
  if (Number.isNaN(date.getTime())) throw new Error(`sendAt 不是有效时间：${value}`)
  return date.getTime()
}
