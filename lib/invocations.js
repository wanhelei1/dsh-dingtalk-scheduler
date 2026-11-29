// dsh-dingtalk-scheduler — Remote invocation descriptors.
//
// This single module is shared by the two typert mounts, so the wire contract
// cannot drift between them:
//   * Host side: typert.host.js re-exports it as the package's `invocations`.
//   * Client side: client.js passes it to `ctx.remote.$mount(...)`.
//
// Every method is an invoke-style request/response call: `mode` is omitted
// (only "stream" is a legal explicit value), parameters use the conservative
// `src-json` codec (plain JSON over the wire, validated inside the Host
// service), and results are plain JSON too. The Host service validates every
// payload defensively — see index.js.

const PACKAGE = 'dsh-dingtalk-scheduler'
const SERVICE = 'dingtalkScheduler'
const NAMESPACE = 'dingtalkScheduler'

/** One JSON payload parameter named `payload`. */
const PAYLOAD = [
  { name: 'payload', wire: 'payload', codec: { mode: 'src-json' } },
]
const NO_PARAMETERS = []
const JSON_RESULT = { mode: 'src-json' }

function invocation(method) {
  return {
    id: `${PACKAGE}#${NAMESPACE}/${method}`,
    service: SERVICE,
    namespace: NAMESPACE,
    method,
    invocation: { kind: 'direct' },
    parameters: PAYLOAD,
    result: JSON_RESULT,
  }
}

function invocationNoArgs(method) {
  return {
    id: `${PACKAGE}#${NAMESPACE}/${method}`,
    service: SERVICE,
    namespace: NAMESPACE,
    method,
    invocation: { kind: 'direct' },
    parameters: NO_PARAMETERS,
    result: JSON_RESULT,
  }
}

/**
 * The Remote invocation contract of this package. Descriptors are registered
 * once by $mount on the Client and resolved by the Host typert gateway; both
 * sides derive them from this array.
 */
export const INVOCATIONS = [
  // dws + store health snapshot for the panel header.
  invocationNoArgs('status'),
  // Real conversation list from the logged-in DingTalk account.
  invocationNoArgs('conversations'),
  // All tasks with live status.
  invocationNoArgs('tasks'),
  // Create one scheduled send. payload:
  //   { openConversationId, conversationName?, sendAt, imageDataUrl? | imagePath?, note? }
  invocation('createTask'),
  // Remove one pending task. payload: { taskId }
  invocation('deleteTask'),
  // Send one task immediately (manual run / retry). payload: { taskId }
  invocation('runTask'),
]

export const TYPERT_REMOTE = { package: PACKAGE, descriptors: INVOCATIONS }
