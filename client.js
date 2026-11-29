// dsh-dingtalk-scheduler — Client panel.
//
// Registered in the `plugins.bundle.config` slot (keyed by package name), so
// the panel renders on this bundle's own detail page in Plugin Manager,
// between its description and its rows — no shell replacement, no extra app
// root, no DOM writes outside our slot entry.
//
// Data flows through the typert Remote bridge: ctx.remote.$mount installs the
// descriptors from lib/invocations.js, then ctx.inject(['remote.dingtalkScheduler'])
// resolves the namespace and we call methods directly.

window.__ModuleLoader__.load({
  id: 'dsh-dingtalk-scheduler',
  factory(require) {
    'use strict'
    const React = require('react')
    const { useState, useEffect, useCallback, useMemo, useRef } = React
    const h = React.createElement

    const MESSAGES = Object.freeze({
      en: Object.freeze({
        'panel.title': 'DingTalk scheduled images',
        'panel.empty': 'No tasks yet. Create one below.',
        'panel.stepConversation': 'Conversation',
        'panel.stepImage': 'Image',
        'panel.stepTime': 'Time',
        'panel.createTask': 'Schedule send',
        'panel.refresh': 'Refresh',
        'panel.retry': 'Retry now',
        'panel.delete': 'Delete',
        'panel.cancel': 'Cancel',
        'panel.creating': 'Scheduling…',
        'panel.searchPlaceholder': 'Search conversations…',
        'panel.noConversation': 'Load your DingTalk conversation list first.',
        'panel.conversationLoading': 'Loading conversations…',
        'panel.pickConversation': 'Pick a conversation',
        'panel.group': 'group',
        'panel.direct': 'direct chat',
        'panel.noImage': 'Choose an image (PNG/JPG/GIF/WEBP/BMP, ≤20MB)',
        'panel.timeLabel': 'Send at (local time)',
        'panel.timeHelp': 'Format YYYY-MM-DD HH:mm:ss',
        'panel.noteLabel': 'Note (optional)',
        'panel.statusPending': 'scheduled',
        'panel.statusSending': 'sending',
        'panel.statusSent': 'sent',
        'panel.statusFailed': 'failed',
        'panel.inSeconds': 'in {seconds}',
        'panel.at': 'at {time}',
        'panel.dwsMissing': 'dws CLI not found. Install dws, run "dws auth login" once, then reopen DSH.',
        'panel.dwsNotLoggedIn': 'dws is not logged in. Run "dws auth login" once in a terminal, then refresh.',
        'panel.dwsOk': 'dws: signed in{version}',
        'panel.error': 'Error: {message}',
        'panel.emptyState': 'Everything ready. Create your first scheduled image.',
        'panel.countdown': 'sends in {duration}',
        'panel.confirmDelete': 'Delete this task?',
        'panel.imageTooLarge': 'Image exceeds 20MB.',
        'panel.timeInPast': 'Send time must be in the future.',
      }),
      zh: Object.freeze({
        'panel.title': '钉钉定时发图',
        'panel.empty': '还没有任务，在下面创建一个吧。',
        'panel.stepConversation': '选择会话',
        'panel.stepImage': '选择图片',
        'panel.stepTime': '设定时间',
        'panel.createTask': '创建定时任务',
        'panel.refresh': '刷新',
        'panel.retry': '立即重试',
        'panel.delete': '删除',
        'panel.cancel': '取消',
        'panel.creating': '创建中…',
        'panel.searchPlaceholder': '搜索会话…',
        'panel.noConversation': '请先拉取钉钉会话列表。',
        'panel.conversationLoading': '正在加载会话…',
        'panel.pickConversation': '点击选择会话',
        'panel.group': '群聊',
        'panel.direct': '单聊',
        'panel.noImage': '选择图片（PNG/JPG/GIF/WEBP/BMP，≤20MB）',
        'panel.timeLabel': '发送时间（本地时区）',
        'panel.timeHelp': '格式 YYYY-MM-DD HH:mm:ss',
        'panel.noteLabel': '备注（可选）',
        'panel.statusPending': '等待发送',
        'panel.statusSending': '正在发送',
        'panel.statusSent': '已发送',
        'panel.statusFailed': '发送失败',
        'panel.inSeconds': '还剩 {seconds}',
        'panel.at': '发送于 {time}',
        'panel.dwsMissing': '未找到 dws 命令。请安装 dws 并执行一次 dws auth login，然后重启 DSH。',
        'panel.dwsNotLoggedIn': 'dws 尚未登录。请在终端执行一次 dws auth login，然后刷新。',
        'panel.dwsOk': 'dws：已登录{version}',
        'panel.error': '出错：{message}',
        'panel.emptyState': '一切就绪，创建你的第一个定时发图任务。',
        'panel.countdown': '{duration}后发送',
        'panel.confirmDelete': '确定删除该任务？',
        'panel.imageTooLarge': '图片超过 20MB 上限。',
        'panel.timeInPast': '发送时间必须晚于当前时间。',
      }),
    })

    function languageOf(locale) {
      try {
        const active = locale?.getSnapshot?.().active
        return typeof active === 'string' && /^zh(?:$|[-_])/i.test(active) ? 'zh' : 'en'
      } catch { return 'en' }
    }

    function tr(language, key, values = {}) {
      const dict = MESSAGES[language] ?? MESSAGES.en
      const message = dict[key] ?? MESSAGES.en[key] ?? key
      return message.replace(/\{(\w+)\}/g, (match, name) => (Object.hasOwn(values, name) ? String(values[name]) : match))
    }

    function formatDuration(ms) {
      if (ms <= 0) return '0s'
      const totalSeconds = Math.ceil(ms / 1000)
      const days = Math.floor(totalSeconds / 86400)
      const hours = Math.floor((totalSeconds % 86400) / 3600)
      const minutes = Math.floor((totalSeconds % 3600) / 60)
      const seconds = totalSeconds % 60
      const parts = []
      if (days) parts.push(`${days}d`)
      if (hours) parts.push(`${hours}h`)
      if (minutes) parts.push(`${minutes}m`)
      if (seconds && !days) parts.push(`${seconds}s`)
      return parts.join(' ') || '0s'
    }

    function localTimeInput(date) {
      const pad = (n) => String(n).padStart(2, '0')
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
    }

    // ---- Remote bridge -------------------------------------------------
    // Modeled on the whale-pet plugin's acquire pattern: $mount is idempotent
    // per root context; the child fiber resolves the mounted namespace.

    const namespaceMounts = new WeakMap()
    function acquireRemote(ctx) {
      const remote = ctx.remote
      if (!remote || typeof remote.$mount !== 'function') return null
      const owner = ctx.root ?? remote
      let entry = namespaceMounts.get(owner)
      if (!entry || entry.closed || entry.failed) {
        const previous = entry?.closing
        entry = { refs: 0, closed: false, failed: false }
        entry.ready = Promise.resolve(previous).catch(() => {}).then(() => remote.$mount({ package: 'dsh-dingtalk-scheduler', descriptors: descriptorsOf() }))
          .then(() => undefined)
          .catch(() => { entry.failed = true; throw new Error('Local mount failed') })
        entry.ready.catch(() => {})
        namespaceMounts.set(owner, entry)
      }
      entry.refs += 1
      let released = false
      return {
        ready: entry.ready,
        release() {
          if (released) return
          released = true
          entry.refs -= 1
          if (entry.refs !== 0) return
          entry.closing = Promise.resolve(entry.closing).then(() => entry.ready).then(async () => {
            if (entry.refs !== 0 || entry.closed) return
            entry.closed = true
            await remote.$unmount?.({ package: 'dsh-dingtalk-scheduler' })
          }).catch(() => {}).finally(() => {
            if ((entry.closed || entry.failed) && namespaceMounts.get(owner) === entry) namespaceMounts.delete(owner)
          })
        },
      }
    }

    const SERVICE_METHODS = [
      ['status', []], ['conversations', []], ['tasks', []],
      ['createTask', ['payload']], ['deleteTask', ['payload']], ['runTask', ['payload']],
    ]
    function descriptorsOf() {
      const namespace = 'dingtalkScheduler'
      return SERVICE_METHODS.map(([method, args]) => {
        const endpoint = `${namespace}/${method}`
        return {
          id: `dsh-dingtalk-scheduler#${endpoint}`,
          service: 'dingtalkScheduler',
          namespace,
          method,
          invocation: { kind: 'direct' },
          parameters: args.map((name) => ({ name, wire: name, codec: { mode: 'src-json' } })),
          result: { mode: 'src-json' },
        }
      })
    }

    function acquireNamespace(ctx) {
      return new Promise((resolve, reject) => {
        let fiber
        let disposed = false
        const dispose = () => {
          if (disposed) return
          disposed = true
          abort.removeEventListener('abort', cancelled)
          return Promise.resolve(fiber?.dispose?.()).catch(() => {})
        }
        const abort = new AbortController()
        const cancelled = () => {
          reject(new Error('dingtalkScheduler namespace unavailable'))
          Promise.resolve(dispose()).catch(() => {})
        }
        abort.signal.addEventListener('abort', cancelled, { once: true })
        try {
          fiber = ctx.inject(['remote.dingtalkScheduler'], (scope) => {
            if (disposed || abort.signal.aborted) return
            scope.effect(() => () => abort.abort(), 'dingtalk-scheduler.client')
            resolve({ service: scope.remote.dingtalkScheduler, dispose })
          })
          if (disposed) Promise.resolve(fiber.dispose?.()).catch(() => {})
          Promise.resolve(fiber).catch((error) => { reject(error); Promise.resolve(dispose()).catch(() => {}) })
        } catch (error) {
          reject(error)
          Promise.resolve(dispose()).catch(() => {})
        }
      })
    }

    function useSchedulerService(ctx) {
      const [service, setService] = useState(null)
      const [error, setError] = useState('')
      useEffect(() => {
        let cancelled = false
        const lease = acquireRemote(ctx)
        if (!lease) { setError('bridge-unavailable'); return () => {} }
        let namespace
        const boot = async () => {
          try {
            await lease.ready
            namespace = await acquireNamespace(ctx)
            if (!cancelled) setService(namespace.service)
          } catch (e) {
            if (!cancelled) setError(String(e?.message ?? e))
          }
        }
        void boot()
        return () => {
          cancelled = true
          Promise.resolve(namespace?.dispose?.()).catch(() => {})
          lease.release()
        }
      }, [])
      return { service, error }
    }

    // ---- Panel component ------------------------------------------------

    const CSS = `dsk-panel{display:flex;flex-direction:column;gap:14px}
dsk-panel *,dsk-panel *::before,dsk-panel *::after{box-sizing:border-box}
.dsk-head{display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between}
.dsk-title{font-size:14px;font-weight:600;color:var(--dsw-alias-label-primary)}
.dsk-sub{font-size:12px;color:var(--dsw-alias-label-tertiary)}
.dsk-chip{display:inline-flex;gap:4px;align-items:center;font-size:11px;padding:2px 8px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary)}
.dsk-chip[data-ok="true"]{color:var(--dsw-alias-status-success, var(--dsw-alias-label-primary))}
.dsk-chip[data-ok="false"]{color:var(--dsw-alias-status-danger, var(--dsw-alias-label-primary))}
.dsk-section{border:1px solid var(--dsw-alias-border-l1);border-radius:8px;padding:12px;display:flex;flex-direction:column;gap:10px;background:var(--dsw-alias-bg-module-platform, transparent)}
.dsk-label{font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary)}
.dsk-input,.dsk-select{font:inherit;font-size:13px;padding:6px 8px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-module-platform, transparent);color:var(--dsw-alias-label-primary);width:100%}
.dsk-select[multiple]{min-height:132px}
.dsk-option{padding:6px 8px;border-radius:6px;cursor:pointer;display:flex;gap:8px;align-items:center;font-size:13px}
.dsk-option:hover{background:var(--dsw-alias-interactive-bg-hover, transparent)}
.dsk-option[data-selected="true"]{background:var(--dsw-alias-interactive-bg-active, transparent)}
.dsk-option-id{font-size:10px;color:var(--dsw-alias-label-tertiary);font-family:var(--dsw-font-family-mono, monospace);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:18em}
.dsk-drop{border:1.5px dashed var(--dsw-alias-border-l2);border-radius:8px;padding:14px;text-align:center;font-size:12px;color:var(--dsw-alias-label-secondary);cursor:pointer}
.dsk-drop[data-has="true"]{border-style:solid}
.dsk-preview{max-width:160px;max-height:100px;border-radius:6px;border:1px solid var(--dsw-alias-border-l1)}
.dsk-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.dsk-btn{font:inherit;font-size:13px;padding:6px 14px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-module-platform, transparent);color:var(--dsw-alias-label-primary);cursor:pointer}
.dsk-btn:hover{background:var(--dsw-alias-interactive-bg-hover, transparent)}
.dsk-btn[data-primary="true"]{background:var(--dsw-alias-brand-primary);color:var(--dsw-alias-label-primary-foreground);border-color:transparent}
.dsk-btn[data-danger="true"]{color:var(--dsw-alias-status-danger, var(--dsw-alias-label-primary))}
.dsk-btn:disabled{opacity:.55;cursor:not-allowed}
.dsk-list{display:flex;flex-direction:column;gap:8px}
.dsk-task{border:1px solid var(--dsw-alias-border-l1);border-radius:8px;padding:10px;display:flex;gap:10px;align-items:center}
.dsk-task img{width:48px;height:48px;object-fit:cover;border-radius:6px;border:1px solid var(--dsw-alias-border-l1)}
.dsk-task-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.dsk-task-name{font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsk-task-meta{font-size:11px;color:var(--dsw-alias-label-tertiary)}
.dsk-task-err{font-size:11px;color:var(--dsw-alias-status-danger, var(--dsw-alias-label-primary))}
.dsk-badge{font-size:10px;padding:1px 6px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary)}
.dsk-badge[data-status="sent"]{color:var(--dsw-alias-status-success, var(--dsw-alias-label-primary))}
.dsk-badge[data-status="failed"]{color:var(--dsw-alias-status-danger, var(--dsw-alias-label-primary))}
.dsk-empty{font-size:13px;color:var(--dsw-alias-label-tertiary);text-align:center;padding:16px}
.dsk-warn{font-size:12px;padding:8px 10px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary)}
.dsk-create{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px}
.dsk-create .full{grid-column:1/-1}
.dsk-file{display:none}`

    function Panel(ctx) {
      const language = languageOf(ctx.locale)
      const t = (key, values) => tr(language, key, values)
      const { service } = useSchedulerService(ctx)

      const [status, setStatus] = useState(null)
      const [conversations, setConversations] = useState(null) // null=未加载, []=空, array
      const [conversationQuery, setConversationQuery] = useState('')
      const [selected, setSelected] = useState(null)
      const [tasks, setTasks] = useState([])
      const [image, setImage] = useState(null) // { dataUrl, name, size }
      const [sendAt, setSendAt] = useState('')
      const [note, setNote] = useState('')
      const [busy, setBusy] = useState(false)
      const [message, setMessage] = useState('')
      const [now, setNow] = useState(() => Date.now())
      const fileRef = useRef(null)

      // ticking clock for countdowns
      useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 1000)
        return () => clearInterval(timer)
      }, [])

      const refreshAll = useCallback(async () => {
        if (!service) return
        try {
          const [statusResult, tasksResult] = await Promise.all([service.status(), service.tasks()])
          setStatus(statusResult)
          setTasks(Array.isArray(tasksResult?.items) ? tasksResult.items : [])
          setMessage('')
        } catch (e) { setMessage(String(e?.message ?? e)) }
      }, [service])

      useEffect(() => { if (service) void refreshAll() }, [service, refreshAll])

      const filteredConversations = useMemo(() => {
        if (!Array.isArray(conversations)) return []
        const query = conversationQuery.trim().toLowerCase()
        if (!query) return conversations.slice(0, 200)
        return conversations.filter((c) => c.name.toLowerCase().includes(query)).slice(0, 200)
      }, [conversations, conversationQuery])

      const dwsChip = useMemo(() => {
        const dws = status?.dws
        if (!dws) return null
        if (dws.found === false) return { ok: false, text: t('panel.dwsMissing') }
        if (dws.authenticated !== true) return { ok: false, text: t('panel.dwsNotLoggedIn') }
        const version = dws.version ? `（${dws.version}）` : ''
        return { ok: true, text: t('panel.dwsOk', { version }) }
      }, [status, language])

      async function loadConversations() {
        if (!service) return
        setBusy(true)
        try {
          const result = await service.conversations()
          if (result?.ok === true) {
            setConversations(result.items ?? [])
          } else {
            setConversations([])
            setMessage(result?.message ?? t('panel.noConversation'))
          }
        } catch (e) { setMessage(String(e?.message ?? e)) } finally { setBusy(false) }
      }

      function onPickImage(files) {
        const file = files?.[0]
        if (!file) return
        if (file.size > 20 * 1024 * 1024) { setMessage(t('panel.imageTooLarge')); return }
        const reader = new FileReader()
        reader.onload = () => setImage({ dataUrl: String(reader.result), name: file.name, size: file.size })
        reader.readAsDataURL(file)
      }

      async function createTask() {
        if (!service) return
        if (!selected) { setMessage(t('panel.noConversation')); return }
        if (!image) { setMessage(t('panel.noImage')); return }
        if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(sendAt.trim())) { setMessage(t('panel.timeHelp')); return }
        const when = new Date(sendAt.replace(' ', 'T'))
        if (Number.isNaN(when.getTime()) || when.getTime() <= Date.now()) { setMessage(t('panel.timeInPast')); return }
        setBusy(true)
        try {
          const result = await service.createTask({
            conversationId: selected.id,
            conversationName: selected.name,
            sendAt: sendAt.trim(),
            imageDataUrl: image.dataUrl,
            note: note.trim(),
          })
          if (result?.ok === true) {
            setImage(null); setSendAt(''); setNote(''); setSelected(null)
            if (fileRef.current) fileRef.current.value = ''
            await refreshAll()
          } else {
            setMessage(result?.message ?? 'error')
          }
        } catch (e) { setMessage(String(e?.message ?? e)) } finally { setBusy(false) }
      }

      async function runTask(taskId) {
        if (!service) return
        setBusy(true)
        try {
          const result = await service.runTask({ taskId })
          if (result?.ok !== true) setMessage(result?.message ?? 'error')
          setTimeout(() => void refreshAll(), 1500)
        } catch (e) { setMessage(String(e?.message ?? e)) } finally { setBusy(false) }
      }

      async function deleteTask(taskId) {
        if (!service) return
        if (!window.confirm(t('panel.confirmDelete'))) return
        setBusy(true)
        try {
          const result = await service.deleteTask({ taskId })
          if (result?.ok !== true) setMessage(result?.message ?? 'error')
          await refreshAll()
        } catch (e) { setMessage(String(e?.message ?? e)) } finally { setBusy(false) }
      }

      const pendingCount = tasks.filter((task) => task.status === 'pending').length
      const ready = dwsChip?.ok === true

      return h('dsk-panel', null,
        h('style', null, CSS),
        h('div', { className: 'dsk-head' },
          h('span', { className: 'dsk-title' }, t('panel.title')),
          h('span', { className: 'dsk-row' },
            dwsChip ? h('span', { className: 'dsk-chip', 'data-ok': String(dwsChip.ok), title: dwsChip.text },
              dwsChip.ok ? '✓' : '⚠', ' dws') : null,
            pendingCount ? h('span', { className: 'dsk-chip' }, `${pendingCount}`) : null,
            h('button', { className: 'dsk-btn', onClick: () => void refreshAll(), disabled: !service }, t('panel.refresh')))),
        dwsChip && !dwsChip.ok ? h('div', { className: 'dsk-warn' }, dwsChip.text) : null,
        message ? h('div', { className: 'dsk-warn' }, t('panel.error', { message })) : null,

        // task list
        h('div', { className: 'dsk-section' },
          tasks.length === 0
            ? h('div', { className: 'dsk-empty' }, ready ? t('panel.emptyState') : t('panel.empty'))
            : h('div', { className: 'dsk-list' }, tasks.map((task) => taskRow(task)))),

        // create form
        h('div', { className: 'dsk-section' },
          h('div', { className: 'dsk-create' },
            h('div', { className: 'full' },
              h('div', { className: 'dsk-label' }, t('panel.stepConversation')),
              conversations === null
                ? h('div', { className: 'dsk-row' },
                    h('button', { className: 'dsk-btn', onClick: () => void loadConversations(), disabled: busy || !service }, t('panel.conversationLoading') === 'Loading conversations…' && language === 'en' ? 'Load conversations' : '拉取会话列表'))
                : h('div', null,
                    h('input', { className: 'dsk-input', placeholder: t('panel.searchPlaceholder'), value: conversationQuery, onChange: (e) => setConversationQuery(e.target.value) }),
                    h('div', { style: { maxHeight: '180px', overflowY: 'auto', marginTop: '6px' } },
                      filteredConversations.map((c) => h('div', {
                        key: c.id, className: 'dsk-option', 'data-selected': String(selected?.id === c.id),
                        onClick: () => setSelected(selected?.id === c.id ? null : c),
                      },
                        h('span', { className: 'dsk-badge' }, c.type === 'group' ? t('panel.group') : t('panel.direct')),
                        h('span', null, c.name),
                        h('span', { className: 'dsk-option-id', title: c.id }, c.id))))),
              selected ? h('div', { className: 'dsk-sub', style: { marginTop: '4px' } }, `→ ${selected.name}`) : null),
            h('div', { className: 'full' },
              h('div', { className: 'dsk-label' }, t('panel.stepImage')),
              h('div', { className: 'dsk-row' },
                image ? h('img', { className: 'dsk-preview', src: image.dataUrl, alt: image.name }) : null,
                h('div', { className: 'dsk-drop', 'data-has': String(Boolean(image)), onClick: () => fileRef.current?.click() },
                  image ? image.name : t('panel.noImage')),
                h('input', { ref: fileRef, type: 'file', className: 'dsk-file', accept: 'image/png,image/jpeg,image/gif,image/webp,image/bmp', onChange: (e) => onPickImage(e.target.files) }))),
            h('div', null,
              h('div', { className: 'dsk-label' }, t('panel.stepTime')),
              h('input', { className: 'dsk-input', placeholder: t('panel.timeHelp'), value: sendAt, onChange: (e) => setSendAt(e.target.value) }),
              h('div', { className: 'dsk-sub' }, t('panel.timeHelp'))),
            h('div', null,
              h('div', { className: 'dsk-label' }, t('panel.noteLabel')),
              h('input', { className: 'dsk-input', value: note, onChange: (e) => setNote(e.target.value) })),
            h('div', { className: 'full dsk-row', style: { justifyContent: 'flex-end' } },
              h('button', { className: 'dsk-btn', 'data-primary': 'true', disabled: busy || !ready || !service, onClick: () => void createTask() },
                busy ? t('panel.creating') : t('panel.createTask'))))))

      function taskRow(task) {
        const statusKey = `panel.status${task.status.charAt(0).toUpperCase()}${task.status.slice(1)}`
        const remaining = task.status === 'pending' ? task.sendAt - now : null
        return h('div', { key: task.id, className: 'dsk-task' },
          task.imageDataUrl ? h('img', { src: task.imageDataUrl, alt: task.note || task.imageName }) : null,
          h('div', { className: 'dsk-task-main' },
            h('div', { className: 'dsk-task-name' }, task.conversationName || task.conversationId),
            h('div', { className: 'dsk-task-meta' },
              task.status === 'sent' && task.sentAt
                ? t('panel.at', { time: new Date(task.sentAt).toLocaleString() })
                : task.sendAtLocal || '',
              remaining !== null && remaining > 0 ? ` · ${t('panel.countdown', { duration: formatDuration(remaining) })}` : ''),
            task.lastError ? h('div', { className: 'dsk-task-err' }, task.lastError) : null,
            task.note ? h('div', { className: 'dsk-task-meta' }, task.note) : null),
          h('span', { className: 'dsk-badge', 'data-status': task.status }, t(statusKey)),
          h('div', { className: 'dsk-row' },
            task.status === 'failed' || task.status === 'pending'
              ? h('button', { className: 'dsk-btn', disabled: busy, onClick: () => void runTask(task.id) }, t('panel.retry')) : null,
            h('button', { className: 'dsk-btn', 'data-danger': 'true', disabled: busy, onClick: () => void deleteTask(task.id) }, t('panel.delete'))))
      }
    }

    return {
      inject: ['locale', 'remote', 'connection', 'slots'],
      apply(ctx) {
        ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register(
          { key: 'dsh-dingtalk-scheduler' },
          () => h(Panel, { ctx }),
        ))
      },
    }
  },
})
