/**
 * Mechanical wake/work subject, monotonic progress marker, and 24-hour last-resort
 * turn staleness bound (DevSpec decision 6459a009, item 2145bd84, server PR #1708).
 *
 * Single shared source for:
 * - `TURN_STALENESS_CUTOFF_MS` (24 hours, aligned with DevSpecV2
 *   `ACTIVITY_PROGRESS_STALENESS_HOURS = 24`) used by both `mirror-turn.mjs`
 *   (`NO_SIGN_OF_LIFE_MS`) and `devspec-remote-poll.mjs` (`MAX_TURN_MS`).
 * - Exact wire-validated `work_subject` payloads matching server `parseWorkSubjectArg`:
 *     - `{ kind: 'server_notice', id: '<uuid>' }`
 *     - `{ kind: 'system_notice', id: '<uuid>' }`
 *     - `{ kind: 'check_job', id: '<uuid>' }`
 *     - `{ kind: 'automation_run', id: '<uuid>' }`
 *     - `{ kind: 'command', id: '<uuid>' }`
 *     - `{ kind: 'terminal' }` (never includes `id` or extra fields)
 * - Deterministic, monotonic `progress_marker` derived strictly from turn activity
 *   fields (never wall-clock `Date.now()`).
 *
 * Imports only `turn-completion.mjs` so every hook, listener, and poller script can
 * import this module without circular dependencies.
 */

import { commandPickupIdentity, commandTurnsFromEntry } from './turn-completion.mjs'

/**
 * Last-resort cutoff (24 hours) for an unheld turn with no sign of life
 * (decision 6459a009; aligned with DevSpecV2 `ACTIVITY_PROGRESS_STALENESS_HOURS = 24`).
 * Long autonomous reasoning, build, and test turns legitimately run 14+ hours;
 * heartbeat liveness and the 5-minute server working lease still clear crashed or
 * disconnected agents promptly while 24 hours acts strictly as a last resort.
 */
export const TURN_STALENESS_CUTOFF_MS = 24 * 60 * 60 * 1000

/**
 * Single authoritative turn-liveness boundary shared by `mirror-turn.mjs` and
 * `devspec-remote-poll.mjs` (decision 6459a009, requirement 3c5147a7).
 *
 * Held turns stay active while owned background work runs; unheld turns stay
 * active until `maxTurnMs` (default `TURN_STALENESS_CUTOFF_MS`, 24 hours) has
 * elapsed since the latest recorded turn activity (`startedAt` or `lastToolAt`).
 */
export function isTurnMarkerActive(marker, now = Date.now(), maxTurnMs = TURN_STALENESS_CUTOFF_MS) {
  if (!marker || typeof marker.startedAt !== 'number') return false
  if (marker.held === true) return true
  const lastActiveAt = Math.max(
    marker.startedAt,
    typeof marker.lastToolAt === 'number' ? marker.lastToolAt : 0,
  )
  return now - lastActiveAt < maxTurnMs
}

/**
 * Shared HTTP request timeout for mechanical working-state lifecycle calls
 * (`report_pickup`, `report_keepalive`, `report_complete`) and live trail posts
 * across the poller (`devspec-remote-poll.mjs`), listener (`devspec-remote-listen.mjs`),
 * and turn hooks (`mirror-turn.mjs`) (decision 91d7b47c / requirement 3c5147a7,
 * item 2145bd84).
 *
 * Logical justification: 10 seconds tolerates brief network jitter so
 * working-state updates are not dropped while staying well inside the poll
 * interval and hook timeout budgets.
 */
export const TURN_ACTIVITY_REQUEST_TIMEOUT_MS = 10_000

/**
 * Inspect a resolved `report_keepalive` MCP response for a structured non-renewal
 * refusal (e.g. `{ outcome: 'committed', connection_id, attempt_id, phase: 'working',
 * renewed: false, message: 'Lease NOT renewed: ...' }`) (requirement 4e32d1a5).
 * Preserves every structured field unmodified rather than flattening to prose.
 */
export function parseKeepaliveRefusal(response) {
  if (!response || typeof response !== 'object' || Array.isArray(response)) {
    return { refused: false, refusal: null }
  }
  if (
    response.renewed === false ||
    response.ok === false ||
    typeof response.error === 'string' ||
    (typeof response.outcome === 'string' && response.outcome !== 'committed')
  ) {
    return { refused: true, refusal: response }
  }
  return { refused: false, refusal: null }
}

/** Extract a structured refusal object from a thrown error (`McpToolRefusalError`), or null. */
export function extractKeepaliveErrorRefusal(err) {
  if (!err || typeof err !== 'object') return null
  if (err.details && typeof err.details === 'object' && !Array.isArray(err.details)) {
    return err.details
  }
  if (err.refusal && typeof err.refusal === 'object' && !Array.isArray(err.refusal)) {
    return err.refusal
  }
  if (err.raw && typeof err.raw === 'object' && !Array.isArray(err.raw)) {
    return err.raw
  }
  return null
}

/** Serialize a structured keepalive refusal as credential-redacted JSON (zero field loss). */
export function formatKeepaliveRefusal(refusal) {
  if (!refusal || typeof refusal !== 'object') return ''
  const redact = (value) =>
    String(value)
      .replace(/\b(dvs_[A-Za-z0-9_-]{4})[A-Za-z0-9_-]+/g, '$1…')
      .replace(/\b(dvsc_[A-Za-z0-9_-]{4})[A-Za-z0-9_-]+/g, '$1…')
      .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, '$1[redacted]')
  try {
    return redact(JSON.stringify(refusal))
  } catch {
    return redact(String(refusal))
  }
}

export const WORK_SUBJECT_KINDS = Object.freeze([
  'server_notice',
  'system_notice',
  'check_job',
  'automation_run',
  'command',
  'terminal',
])

const IDENTIFIED_KINDS = new Set([
  'server_notice',
  'system_notice',
  'check_job',
  'automation_run',
  'command',
])

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function validUuid(value) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return UUID_RE.test(trimmed) ? trimmed.toLowerCase() : null
}

/**
 * Validate and normalize a `work_subject` object into the exact wire shape accepted
 * by DevSpecV2 `parseWorkSubjectArg`, or `null` when invalid/absent.
 */
export function normalizeWorkSubject(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const kind = typeof raw.kind === 'string' ? raw.kind.trim() : ''
  if (kind === 'terminal') {
    return { kind: 'terminal' }
  }
  if (!IDENTIFIED_KINDS.has(kind)) return null
  const id = validUuid(raw.id)
  if (!id) return null
  return { kind, id }
}

/** True when `subject` is a valid non-command `work_subject` (never `command`). */
export function isNonCommandWorkSubject(subject) {
  const normalized = normalizeWorkSubject(subject)
  return Boolean(normalized && normalized.kind !== 'command')
}

/** Stable string key for comparing or embedding a `work_subject`, or `null`. */
export function workSubjectKey(subject) {
  const normalized = normalizeWorkSubject(subject)
  if (!normalized) return null
  return normalized.id ? `${normalized.kind}:${normalized.id}` : normalized.kind
}

export function sameWorkSubject(a, b) {
  return workSubjectKey(a) === workSubjectKey(b)
}

/** Build `{ kind: 'server_notice' | 'system_notice', id }` from one notice record. */
export function workSubjectFromNotice(notice) {
  if (!notice || typeof notice !== 'object') return null
  const id = validUuid(notice.notice_id)
  if (!id) return null
  const kind = notice.kind === 'server_notice' ? 'server_notice' : 'system_notice'
  return { kind, id }
}

/**
 * Extract the exact wire `work_subject` from one persisted inbox entry, or `null`
 * for controls and directed-question continuations (which use their own exact lanes).
 */
export function workSubjectFromEntry(entry) {
  if (!entry || typeof entry !== 'object') return null
  if (entry.type === 'canonical_control') return null
  if (entry.type === 'interaction_answer' || entry.type === 'question_dismissal') return null

  if (entry.type === 'check_job') {
    const id = validUuid(
      entry.dispatch?.check_job_id || entry.dispatch?.id || entry.check_job_id || entry.id,
    )
    return id ? { kind: 'check_job', id } : null
  }

  if (entry.type === 'automation_run') {
    const id = validUuid(
      entry.dispatch?.run_id || entry.dispatch?.id || entry.run_id || entry.id,
    )
    return id ? { kind: 'automation_run', id } : null
  }

  if (entry.type === 'canonical_system_notices') {
    const notices = Array.isArray(entry.ingress?.system_notices) ? entry.ingress.system_notices : []
    const executeIds = Array.isArray(entry.execute_notice_ids)
      ? new Set(entry.execute_notice_ids.map((id) => validUuid(id)).filter(Boolean))
      : null
    const executed = notices.filter(
      (n) => !executeIds || executeIds.size === 0 || executeIds.has(validUuid(n?.notice_id)),
    )
    for (let i = executed.length - 1; i >= 0; i--) {
      const subject = workSubjectFromNotice(executed[i])
      if (subject) return subject
    }
    if (Array.isArray(entry.execute_notice_ids)) {
      for (let i = entry.execute_notice_ids.length - 1; i >= 0; i--) {
        const id = validUuid(entry.execute_notice_ids[i])
        if (id) return { kind: 'system_notice', id }
      }
    }
    return null
  }

  if (entry.type === 'canonical_commands') {
    const pickup = commandPickupIdentity(commandTurnsFromEntry(entry))
    const pickupId = validUuid(pickup.command_message_id)
    if (pickupId) return { kind: 'command', id: pickupId }
    if (Array.isArray(entry.execute_message_ids)) {
      for (let i = entry.execute_message_ids.length - 1; i >= 0; i--) {
        const id = validUuid(entry.execute_message_ids[i])
        if (id) return { kind: 'command', id }
      }
    }
    return null
  }

  if (entry.type === 'owner_messages' && Array.isArray(entry.messages)) {
    for (let i = entry.messages.length - 1; i >= 0; i--) {
      const id = validUuid(entry.messages[i]?.message_id || entry.messages[i]?.id)
      if (id) return { kind: 'command', id }
    }
    return null
  }

  return null
}

/** Extract a non-command `work_subject` from an inbox entry, or `null`. */
export function nonCommandWorkSubjectFromEntry(entry) {
  const subject = workSubjectFromEntry(entry)
  return isNonCommandWorkSubject(subject) ? subject : null
}

/**
 * True when `marker` is either a mid-wait pause (`heldParent`) or a parked parent
 * turn (`held: true`) whose parent room command or local turn still owns the
 * server's active working attempt. Calling `report_pickup({ work_subject })` or
 * stamping a check/notice `work_subject` while this is true would overwrite the
 * still-working parent attempt on DevSpecV2 (decisions 6459a009 & a2d9f38f).
 */
export function hasParkedParentTurn(marker) {
  if (!marker || typeof marker !== 'object') return false
  if (marker.heldParent && typeof marker.heldParent === 'object') return true
  if (marker.held === true) {
    const cmd = commandPickupIdentity(marker.commandTurns)
    if (cmd.command_turn_id || cmd.command_message_id) return true
    if (marker.localTurn || marker.localPromptMirrored) return true
    const subj = normalizeWorkSubject(marker.workSubject)
    if (subj?.kind === 'command' || subj?.kind === 'terminal') return true
  }
  return false
}

/**
 * Resolve the `work_subject` safe to report on the wire (`poll_connection`,
 * `heartbeat_connection`, `report_keepalive`) for `marker`.
 *
 * When a check job or notice runs inside a mid-wait pause (`marker.heldParent`),
 * the parked parent room command / local turn still owns the server's active
 * working attempt; keep the parent's subject on the wire so the check/notice
 * never overwrites the person's command attempt (decisions 6459a009 & a2d9f38f).
 */
export function wireWorkSubjectFromMarker(marker, { localTurn = null } = {}) {
  if (!marker || typeof marker !== 'object') return null
  if (marker.heldParent && typeof marker.heldParent === 'object') {
    return workSubjectFromMarker(marker.heldParent, { localTurn })
  }
  return workSubjectFromMarker(marker, { localTurn })
}

/**
 * Resolve the active turn's exact `work_subject` from a `.turn` marker (with safe
 * fallbacks for partial/legacy markers written without `workSubject`).
 */
export function workSubjectFromMarker(marker, { localTurn = null } = {}) {
  if (!marker || typeof marker !== 'object') return null
  const explicit = normalizeWorkSubject(marker.workSubject)
  if (explicit) return explicit

  const cmd = commandPickupIdentity(marker.commandTurns)
  const cmdId = validUuid(cmd.command_message_id)
  if (cmdId) return { kind: 'command', id: cmdId }

  if (marker.checkJobWake && Array.isArray(marker.checkJobIds)) {
    for (let i = marker.checkJobIds.length - 1; i >= 0; i--) {
      const id = validUuid(marker.checkJobIds[i])
      if (id) return { kind: 'check_job', id }
    }
  }

  const autoId = validUuid(marker.automationRunId)
  if (autoId) return { kind: 'automation_run', id: autoId }

  const noticeLists = [marker.noticeIds, marker.recordNoticeIds]
  for (const list of noticeLists) {
    if (!Array.isArray(list)) continue
    for (let i = list.length - 1; i >= 0; i--) {
      const id = validUuid(list[i])
      if (id) return { kind: 'system_notice', id }
    }
  }

  if (
    !marker.remoteTurn &&
    (marker.localPromptMirrored || marker.localTurn || localTurn || marker.otherWake)
  ) {
    return { kind: 'terminal' }
  }

  return null
}

/**
 * Deterministic, monotonically advancing `progress_marker` derived strictly from
 * recorded turn activity (never wall-clock `Date.now()`). Changes whenever a new
 * turn starts, its subject switches, a tool finishes (`lastToolAt` / `activitySeq`),
 * owned background work launches/completes (`lastOwnedAt` / `ownedCount`), or a
 * mid-wait pause/resume transitions.
 */
export function turnProgressMarker(marker, { ownedCount = 0, localTurn = null } = {}) {
  if (!marker || typeof marker.startedAt !== 'number' || !Number.isFinite(marker.startedAt)) {
    return null
  }
  const subjectPart = workSubjectKey(workSubjectFromMarker(marker, { localTurn })) || 'turn'
  const lastTool =
    typeof marker.lastToolAt === 'number' && Number.isFinite(marker.lastToolAt)
      ? marker.lastToolAt
      : 0
  const pauseAt =
    typeof marker.lastPauseActivityAt === 'number' && Number.isFinite(marker.lastPauseActivityAt)
      ? marker.lastPauseActivityAt
      : 0
  const resumedAt =
    typeof marker.resumedFromPauseAt === 'number' && Number.isFinite(marker.resumedFromPauseAt)
      ? marker.resumedFromPauseAt
      : 0
  const ownedAt =
    typeof marker.lastOwnedAt === 'number' && Number.isFinite(marker.lastOwnedAt)
      ? marker.lastOwnedAt
      : 0
  const seq =
    typeof marker.activitySeq === 'number' && Number.isFinite(marker.activitySeq)
      ? marker.activitySeq
      : 0
  const step =
    typeof marker.lastStepIndex === 'number' && Number.isFinite(marker.lastStepIndex)
      ? marker.lastStepIndex
      : 0
  const held = marker.held === true ? 1 : 0
  const owned = Number.isInteger(ownedCount) && ownedCount >= 0 ? ownedCount : 0
  const lastActivity = Math.max(marker.startedAt, lastTool, pauseAt, resumedAt, ownedAt)
  return `t:${marker.startedAt}:${subjectPart}:a:${lastActivity}:s:${seq}:i:${step}:h:${held}:o:${owned}`
}
