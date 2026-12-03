import { recordAppLog } from './appLog.js';

export interface StatusTrackedInstance {
  id: string;
  name: string;
  status?: string;
}

/**
 * Compare the latest instance statuses with the previous poll and record any
 * transitions in the silent session log. Returns the status map for the next
 * poll. Newly seen instances do not produce a transition entry.
 */
export function recordStatusTransitions(
  previous: Map<string, string>,
  instances: StatusTrackedInstance[]
): Map<string, string> {
  const next = new Map<string, string>();
  for (const instance of instances) {
    const status = instance.status;
    if (!status) continue;
    next.set(instance.id, status);
    const previousStatus = previous.get(instance.id);
    if (previousStatus && previousStatus !== status) {
      recordAppLog(
        `Workflow ${instance.name} changed status: ${previousStatus} -> ${status}`,
        status === 'failed' ? 'error' : 'info'
      );
    }
  }
  return next;
}
