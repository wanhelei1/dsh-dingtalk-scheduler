// dsh-dingtalk-scheduler — dws CLI runner.
//
// All DingTalk traffic goes through the official open-source dws CLI
// (https://github.com/DingTalk-Real-AI/dingtalk-workspace-cli) running as the
// logged-in user. Commands used here, verified against dws v1.0.70:
//
//   dws auth status --readonly --format json
//     -> { authenticated: boolean, message: string, ... }
//
//   dws chat +conversation-list --page-all --format json
//     -> paginated conversation list (groups + direct chats) of the current
//        user. Output shape is normalized defensively below.
//
//   dws chat +messages-send --identity user --group <cid> \
//        --markdown "![alt](./image.png)" --yes --wait-delivery --format json
//     -> sends the image inline (dws uploads the local file and posts one
//        rich-text message), then polls the delivery receipt.
//        `--yes` skips the interactive confirmation (the task itself is the
//        confirmation), `--wait-delivery` returns the send receipt.
//
// The child process runs with its cwd inside the image directory so the
// markdown reference stays a safe relative path (dws only accepts in-cwd
// relative paths for local images).

import { spawn } from 'node:child_process'
import { access, constants } from 'node:fs/promises'

const DEFAULT_TIMEOUT_MS = 120_000

/** Resolve the dws executable: explicit path wins, otherwise rely on PATH. */
export async function resolveDwsExecutable(configured) {
  const candidate = typeof configured === 'string' && configured.trim() ? configured.trim() : 'dws'
  if (candidate !== 'dws') {
    await access(candidate, constants.X_OK)
    return { command: candidate, explicit: true }
  }
  return { command: candidate, explicit: false }
}

function run(command, args, options) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: options?.cwd,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    const limit = 4 * 1024 * 1024
    const timer = setTimeout(() => {
      child.kill()
      resolve({ code: null, stdout, stderr: stderr + '\n[dsh-dingtalk-scheduler] 进程超时被终止', timedOut: true })
    }, options?.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    child.stdout.on('data', (chunk) => { if (stdout.length < limit) stdout += String(chunk) })
    child.stderr.on('data', (chunk) => { if (stderr.length < limit) stderr += String(chunk) })
    child.on('error', (error) => {
      clearTimeout(timer)
      resolve({ code: null, stdout, stderr: `${stderr}\n${error.message}`, spawnError: String(error.message ?? error) })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code, stdout, stderr })
    })
  })
}

/** Parse the first JSON object found in dws output (stdout first, then stderr). */
function parseDwsJson(text) {
  if (typeof text !== 'string') return undefined
  const trimmed = text.trim()
  if (!trimmed) return undefined
  try { return JSON.parse(trimmed) } catch { /* fall through to brace scan */ }
  const start = trimmed.indexOf('{')
  if (start < 0) return undefined
  for (let end = trimmed.length; end > start; end--) {
    const slice = trimmed.slice(start, end)
    if (!slice.endsWith('}')) continue
    try { return JSON.parse(slice) } catch { /* keep shrinking */ }
  }
  return undefined
}

/** Pull a conversation array out of any reasonable dws output envelope. */
function extractConversations(payload) {
  if (Array.isArray(payload)) return payload
  const candidates = [
    payload?.result, payload?.items, payload?.conversations,
    payload?.data, payload?.data?.list, payload?.data?.result,
    payload?.result?.list, payload?.result?.items, payload?.result?.conversations,
  ]
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) return candidate
  }
  return undefined
}

/** Normalize one raw dws conversation row to {id, name, type}. */
function normalizeConversation(row) {
  if (row == null || typeof row !== 'object') return undefined
  const id = row.openConversationId ?? row.conversationId ?? row.cid ?? row.id
  if (typeof id !== 'string' || !id) return undefined
  const rawName = row.title ?? row.name ?? row.conversationName ?? row.conversationTitle ?? ''
  const rawType = row.conversationType ?? row.type ?? row.chatType ?? ''
  const type = String(rawType).includes('1') || /group|群/i.test(String(rawType))
    ? 'group'
    : String(rawType).includes('2') || /direct|single|单聊/i.test(String(rawType)) ? 'direct' : 'unknown'
  const name = typeof rawName === 'string' && rawName.trim() ? rawName.trim()
    : type === 'group' ? '（未命名群聊）' : '（单聊）'
  return { id, name, type }
}

export class DwsRunner {
  constructor({ command, explicit, logger } = {}) {
    this.command = command ?? 'dws'
    this.explicit = explicit === true
    this.logger = logger
  }

  #log(level, message) {
    try { this.logger?.[level]?.(`[dsh-dingtalk-scheduler] ${message}`) } catch { /* logging is best-effort */ }
  }

  /** dws availability + login snapshot, never throws. */
  async status() {
    const { code, stdout, stderr, spawnError, timedOut } = await run(this.command, [
      'auth', 'status', '--readonly', '--format', 'json',
    ], { timeoutMs: 20_000 })
    if (spawnError !== undefined) {
      return {
        found: false,
        authenticated: false,
        message: this.explicit
          ? `无法启动配置的 dws（${this.command}）：${spawnError}`
          : `未找到 dws 命令（PATH 中无 dws）。请先安装 dws 并重新打开 DSH。`,
      }
    }
    if (timedOut) return { found: true, authenticated: false, message: 'dws auth status 超时' }
    const payload = parseDwsJson(stdout) ?? parseDwsJson(stderr)
    const authenticated = payload?.authenticated === true
    const version = typeof payload?.version_check?.current === 'string' ? payload.version_check.current : undefined
    let message = typeof payload?.message === 'string' ? payload.message : ''
    if (!authenticated && !message) {
      message = code === 0 ? '未登录' : `dws 返回异常（退出码 ${code ?? '?'}）`
    }
    return { found: true, authenticated, version, message }
  }

  /** Real conversation list of the logged-in user. Never throws. */
  async conversations() {
    const { code, stdout, stderr, spawnError, timedOut } = await run(this.command, [
      'chat', '+conversation-list', '--page-all', '--format', 'json',
    ], { timeoutMs: 60_000 })
    if (spawnError !== undefined) {
      return { ok: false, code: 'DWS_NOT_FOUND', message: `无法启动 dws：${spawnError}` }
    }
    if (timedOut) return { ok: false, code: 'DWS_TIMEOUT', message: '获取会话列表超时' }
    const payload = parseDwsJson(stdout) ?? parseDwsJson(stderr)
    const error = payload?.error
    if (error && typeof error === 'object' && error.message) {
      return { ok: false, code: 'DWS_API', message: extractErrorMessage(error, code) }
    }
    const rows = extractConversations(payload)
    if (rows === undefined) {
      const hint = typeof stderr === 'string' && stderr.trim() ? stderr.trim().slice(0, 400) : `退出码 ${code ?? '?'}`
      return { ok: false, code: 'DWS_PARSE', message: `无法解析 dws 会话列表输出：${hint}` }
    }
    const items = []
    const seen = new Set()
    for (const row of rows) {
      const normalized = normalizeConversation(row)
      if (normalized === undefined || seen.has(normalized.id)) continue
      seen.add(normalized.id)
      items.push(normalized)
    }
    return { ok: true, items }
  }

  /**
   * Send one image to one conversation. `imageRelativePath` must be relative
   * to `cwd` (the task image directory). Never throws; returns the dws
   * receipt or a structured failure.
   */
  async sendImage({ conversationId, imageRelativePath, cwd, alt, timeoutMs }) {
    const markdown = `![${alt.replace(/[[\]()]/g, '')}](${imageRelativePath})`
    const { code, stdout, stderr, spawnError, timedOut } = await run(this.command, [
      'chat', '+messages-send',
      '--identity', 'user',
      '--group', conversationId,
      '--markdown', markdown,
      '--yes', '--wait-delivery',
      '--format', 'json',
    ], { cwd, timeoutMs: timeoutMs ?? DEFAULT_TIMEOUT_MS })
    if (spawnError !== undefined) {
      return { ok: false, code: 'DWS_NOT_FOUND', message: `无法启动 dws：${spawnError}` }
    }
    if (timedOut) return { ok: false, code: 'DWS_TIMEOUT', message: 'dws 发送超时' }
    const payload = parseDwsJson(stdout) ?? parseDwsJson(stderr)
    this.#log('info', `dws send exit=${code ?? '?'} payload=${JSON.stringify(payload)?.slice(0, 600)}`)
    const error = payload?.error
    if (error && typeof error === 'object' && error.message) {
      return { ok: false, code: 'DWS_API', message: extractErrorMessage(error, code) }
    }
    // dws uses several envelopes for a successful send; treat exit 0 with
    // either no error object or an explicit success marker as delivered.
    const explicitSuccess = payload?.success === true
      || payload?.sendStatus === 'SENT'
      || payload?.result?.sendStatus === 'SENT'
    if (code === 0 || explicitSuccess) {
      return {
        ok: true,
        receipt: compactReceipt(payload),
        raw: typeof stdout === 'string' ? stdout.trim().slice(0, 2000) : '',
      }
    }
    const hint = typeof stderr === 'string' && stderr.trim() ? stderr.trim().slice(0, 400)
      : typeof stdout === 'string' && stdout.trim() ? stdout.trim().slice(0, 400)
        : `退出码 ${code ?? '?'}`
    return { ok: false, code: 'DWS_SEND', message: `dws 发送失败：${hint}` }
  }
}

function extractErrorMessage(error, code) {
  const parts = []
  if (typeof error.message === 'string' && error.message.trim()) parts.push(error.message.trim())
  else if (typeof error === 'string') parts.push(error)
  if (error.code !== undefined && String(error.code) !== '0') parts.push(`（错误码 ${error.code}）`)
  if (!parts.length) parts.push(`dws 退出码 ${code ?? '?'}`)
  return parts.join(' ').slice(0, 500)
}

function compactReceipt(payload) {
  if (payload == null || typeof payload !== 'object') return undefined
  const result = payload.result && typeof payload.result === 'object' ? payload.result : payload
  const receipt = {}
  for (const key of ['openTaskId', 'openMessageId', 'sendStatus', 'messageId', 'processQueryKey']) {
    if (result[key] !== undefined) receipt[key] = result[key]
  }
  return Object.keys(receipt).length ? receipt : undefined
}
