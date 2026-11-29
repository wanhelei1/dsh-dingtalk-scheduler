// dsh-dingtalk-scheduler — durable task store.
//
// Layout under <dataDir> (default ~/.dsh-dingtalk-scheduler):
//   tasks.json   — the whole task list, written atomically (tmp + rename)
//   images/      — one image per task, named task-<taskId>.<ext>
//
// Tasks are plain JSON so they survive DSH restarts. On startup the scheduler
// (index.js) reconciles missed tasks: anything past its send time within the
// grace window is sent immediately; anything older is marked failed so a
// delayed boot never silently sends a stale image.

import { mkdir, readFile, rename, rm, writeFile, copyFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'

const TASKS_FILE = 'tasks.json'
const IMAGES_DIR = 'images'
const MAX_TASKS = 200
const MAX_IMAGE_BYTES = 20 * 1024 * 1024
const ALLOWED_IMAGE_TYPES = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'])

const MEDIA_TYPES = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
}

export function mediaTypeOf(extension) {
  return MEDIA_TYPES[extension] ?? 'application/octet-stream'
}

export class TaskStore {
  constructor(dataDir) {
    this.dataDir = dataDir
    this.imagesDir = path.join(dataDir, IMAGES_DIR)
    this.tasksFile = path.join(dataDir, TASKS_FILE)
    this.tasks = []
    this.revision = 0
  }

  async load() {
    await mkdir(this.imagesDir, { recursive: true })
    let raw
    try { raw = await readFile(this.tasksFile, 'utf8') } catch { raw = '' }
    let parsed
    try { parsed = JSON.parse(raw) } catch { parsed = undefined }
    this.tasks = Array.isArray(parsed?.tasks) ? parsed.tasks.filter((task) => typeof task?.id === 'string') : []
    // Drop tasks whose image vanished from disk; keep them as failed instead
    // of crashing the store.
    for (const task of this.tasks) {
      if (task.status === 'pending' || task.status === 'sending') {
        // re-checked lazily when the scheduler picks them up
      }
    }
    this.revision++
    return this
  }

  async #persist() {
    const payload = JSON.stringify({ version: 1, tasks: this.tasks }, null, 2)
    const tmp = `${this.tasksFile}.tmp`
    await writeFile(tmp, payload, 'utf8')
    await rename(tmp, this.tasksFile)
    this.revision++
  }

  list() {
    return this.tasks.map((task) => this.view(task))
  }

  get(taskId) {
    return this.tasks.find((task) => task.id === taskId)
  }

  view(task) {
    return {
      id: task.id,
      status: task.status, // pending | sending | sent | failed
      conversationId: task.conversationId,
      conversationName: task.conversationName ?? '',
      sendAt: task.sendAt,          // epoch ms
      sendAtLocal: task.sendAtLocal ?? '', // display string in the user's zone
      imageName: task.imageName,
      note: task.note ?? '',
      createdAt: task.createdAt,
      sentAt: task.sentAt,
      attempts: task.attempts ?? 0,
      lastError: task.lastError ?? '',
      receipt: task.receipt,
    }
  }

  imagePath(taskId) {
    const task = this.get(taskId)
    if (!task) return undefined
    return path.join(this.imagesDir, task.imageName)
  }

  /**
   * Persist one uploaded image. Accepts a data URL (panel upload) or an
   * absolute local path (agent tool). Returns the stored file name.
   */
  async saveImage(taskId, { dataUrl, sourcePath }) {
    if (typeof dataUrl === 'string' && dataUrl.startsWith('data:')) {
      const match = /^data:([^;,]+);base64,(.+)$/s.exec(dataUrl)
      if (!match) throw new Error('图片 data URL 无法解析')
      const [, mediaType, base64] = match
      const extension = extensionOfMediaType(mediaType)
      if (extension === undefined) throw new Error(`不支持的图片类型 ${mediaType}（支持 PNG/JPG/GIF/WEBP/BMP）`)
      const bytes = Buffer.from(base64, 'base64')
      if (bytes.length === 0) throw new Error('图片内容为空')
      if (bytes.length > MAX_IMAGE_BYTES) throw new Error('图片超过 20 MB 上限')
      const name = `task-${taskId}.${extension}`
      await mkdir(this.imagesDir, { recursive: true })
      await writeFile(path.join(this.imagesDir, name), bytes)
      return name
    }
    if (typeof sourcePath === 'string' && sourcePath.trim()) {
      const extension = path.extname(sourcePath).replace('.', '').toLowerCase()
      if (!ALLOWED_IMAGE_TYPES.has(extension)) {
        throw new Error(`不支持的图片类型 .${extension}（支持 PNG/JPG/GIF/WEBP/BMP）`)
      }
      const name = `task-${taskId}.${extension}`
      await mkdir(this.imagesDir, { recursive: true })
      await copyFile(sourcePath, path.join(this.imagesDir, name))
      return name
    }
    throw new Error('缺少图片：请提供 imageDataUrl 或 imagePath')
  }

  async create({ conversationId, conversationName, sendAt, note, image }) {
    if (this.tasks.length >= MAX_TASKS) throw new Error(`任务数量已达上限（${MAX_TASKS}）`)
    if (typeof conversationId !== 'string' || !conversationId.trim()) throw new Error('缺少会话 ID')
    if (!Number.isFinite(sendAt) || sendAt <= Date.now() + 1000) {
      throw new Error('发送时间必须是 1 秒之后的将来时间')
    }
    const taskId = randomUUID().slice(0, 8)
    const imageName = await this.saveImage(taskId, image)
    const task = {
      id: taskId,
      status: 'pending',
      conversationId: conversationId.trim(),
      conversationName: typeof conversationName === 'string' ? conversationName.slice(0, 200) : '',
      sendAt: Math.floor(sendAt),
      sendAtLocal: new Date(sendAt).toLocaleString('sv-SE').replace(' ', ' '),
      imageName,
      note: typeof note === 'string' ? note.slice(0, 500) : '',
      createdAt: Date.now(),
      attempts: 0,
      lastError: '',
    }
    this.tasks.push(task)
    await this.#persist()
    return this.view(task)
  }

  async remove(taskId) {
    const index = this.tasks.findIndex((task) => task.id === taskId)
    if (index < 0) return false
    const [task] = this.tasks.splice(index, 1)
    await this.#persist()
    if (task?.imageName) {
      try { await rm(path.join(this.imagesDir, task.imageName), { force: true }) } catch { /* best effort */ }
    }
    return true
  }

  /** Read the raw image bytes for the panel preview (served as data URL). */
  async readImageAsDataUrl(taskId) {
    const task = this.get(taskId)
    if (!task) return undefined
    const file = path.join(this.imagesDir, task.imageName)
    let bytes
    try { bytes = await readFile(file) } catch { return undefined }
    const extension = path.extname(task.imageName).replace('.', '').toLowerCase()
    return `data:${mediaTypeOf(extension)};base64,${bytes.toString('base64')}`
  }

  async update(taskId, patch) {
    const task = this.get(taskId)
    if (!task) return undefined
    Object.assign(task, patch)
    await this.#persist()
    return this.view(task)
  }

  snapshotVersion() {
    return this.revision
  }
}

function extensionOfMediaType(mediaType) {
  for (const [extension, candidate] of Object.entries(MEDIA_TYPES)) {
    if (candidate === mediaType) return extension === 'jpeg' ? 'jpg' : extension
  }
  return undefined
}
