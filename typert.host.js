// dsh-dingtalk-scheduler — strict typert contribution (Host face).
//
// The Loader picks this module up through the package's `./typert` export.
// `schemas` is empty because every invocation uses the conservative src-json
// codec; `model` documents the service surface for reflection consumers.
import { INVOCATIONS } from './lib/invocations.js'

export const TYPERT = {
  package: 'dsh-dingtalk-scheduler', face: 'host',
  schemas: [],
  invocations: INVOCATIONS,
  model: {
    services: [{
      key: 'dingtalkScheduler', exportName: 'DingtalkSchedulerService',
      description: 'Sends one image to a verified DingTalk conversation through dws, at a scheduled time; owns the task store and the sending loop.',
      summary: 'DingTalk scheduled image sends', tags: [],
      members: [
        { kind: 'method', name: 'status', signature: 'status(): Promise<StatusView>' },
        { kind: 'method', name: 'conversations', signature: 'conversations(): Promise<ConversationsView>' },
        { kind: 'method', name: 'tasks', signature: 'tasks(): Promise<TasksView>' },
        { kind: 'method', name: 'createTask', signature: 'createTask(payload: CreateTaskPayload): Promise<TaskMutationView>' },
        { kind: 'method', name: 'deleteTask', signature: 'deleteTask(payload: { taskId: string }): Promise<TaskMutationView>' },
        { kind: 'method', name: 'runTask', signature: 'runTask(payload: { taskId: string }): Promise<TaskMutationView>' },
      ],
      types: [],
    }],
    events: [],
    objects: [],
  },
}
export default TYPERT
