/**
 * What DevSpec work Antigravity's status line names right now (item 1123277f).
 *
 * The status line (statusline.mjs) said who the agent is, the project, the room
 * and a claimed item. That does not say whether the agent is ruling a conflict
 * check, fixing a broken pull request, running an automation or answering a room
 * message. This adds that label, in the words DevSpec's own interface uses for the
 * same work (packages/core/src/connections/now-line.ts on the server, and the
 * Claude Code plugin's status line): a deliberate copy, not a shared module, because
 * each plugin owns its own display.
 *
 * Where the label comes from: only facts the plugin already has, never text the
 * model writes, and no new requests to DevSpec.
 *   - The turn marker (`<connection>.turn`, mirror-turn.mjs): whether a turn is
 *     under way, what woke it (`workSubject`), the notices and check jobs in it, which
 *     notices were replied to and which check jobs were ruled.
 *   - The details each wake carried (activity-details.mjs): a check job's kind and
 *     the kind of record it is on, a notice's topic, type, audience and pull request,
 *     an automation's name, and when the agent last wrote to DevSpec.
 *   - The tasks this conversation holds claimed, with their titles.
 *
 * Ordering. The label is worked out afresh from the current marker each time the
 * status line renders, so a late completion of older work cannot name it, and when
 * no turn is under way there is no label at all.
 *
 * PURE: no imports, so `node --test` and the status line use the same code.
 */

const NOTICE_KINDS = new Set(['server_notice', 'system_notice'])

const lower = (value) => (typeof value === 'string' ? value.trim().toLowerCase() : '')
const ids = (list) => (Array.isArray(list) ? list.map(lower).filter(Boolean) : [])
const cleanText = (text) => String(text || '').replace(/\s+/g, ' ').trim()

/** The interface's words for a check job (now-line.ts `formatCheckJobHeadline`). */
export function checkJobLabel(checkKind) {
  const kind = lower(checkKind)
  if (kind === 'conflict' || kind === 'conflict_decisions' || kind === 'final') return 'Ruling on conflict check'
  if (kind === 'duplicate') return 'Ruling on duplicate check'
  if (kind === 'descriptive_staleness' || kind === 'task_staleness' || kind === 'staleness' || kind === 'out_of_date') {
    return 'Ruling on out-of-date check'
  }
  return 'Ruling on check'
}

/**
 * The interface's words for a notice (now-line.ts `formatServerNoticeHeadline`),
 * with a general label when the notice says too little to be specific. A finding
 * on a pull request reads differently from the pull request's own failing check.
 */
export function noticeLabel(detail) {
  const topic = lower(detail?.topic)
  const type = lower(detail?.noticeType)
  const pr = Number.isInteger(detail?.prNumber) && detail.prNumber > 0 ? detail.prNumber : null
  if (type === 'tracking_branch_check_failed') return 'Fixing broken tracking branch'
  if (
    topic === 'pr_check_failed' || topic === 'github_pr_check_failure' ||
    type === 'in_flight_pr_check_failed' || type === 'pr_check_failure' || type === 'ci_check_failed' ||
    type === 'merge_queue_removed'
  ) {
    return pr ? `Fixing broken PR #${pr}` : 'Fixing broken PR'
  }
  if (topic === 'pr_merge_when_cleared') return pr ? `Merging cleared PR #${pr}` : 'Merging cleared PR'
  if (topic === 'deploy_failed' || type === 'in_flight_deploy_failed') return 'Fixing failed deployment'
  if (topic === 'unlinked_commit_review' || type === 'unlinked_commit_item_review') return 'Reviewing untagged commit'
  if (topic === 'write_quality') return 'Fixing record formatting'
  if (topic === 'task_reconciliation') return 'Reconciling duplicate task'
  if (
    topic === 'coherence_finding' || topic === 'intent_ruling_outcome' || topic === 'pending_edit_outcome' ||
    topic === 'requirement_outcome' || topic === 'confirmation_outcome'
  ) {
    return pr ? `Handling check finding on PR #${pr}` : 'Handling check finding'
  }
  return 'Handling a DevSpec notice'
}

export function automationLabel(name) {
  const clean = cleanText(name)
  return clean ? `Running “${clean}”` : 'Running an automation'
}

/** Claimed task work, by the title DevSpec gave, never by its id. */
export function taskLabel(work) {
  const items = Array.isArray(work) ? work.filter((w) => w && (w.id || w.title)) : []
  if (items.length === 0) return null
  const latest = items[items.length - 1]
  const title = cleanText(latest.title)
  const more = items.length > 1 ? ` +${items.length - 1}` : ''
  return title ? `Implementing “${title}”${more}` : `Implementing a task${more}`
}

function detailFor(details, kind, id) {
  const notes = details?.notes && typeof details.notes === 'object' ? details.notes : {}
  return notes[`${kind}:${id}`] || null
}

/**
 * The label for the DevSpec work under way, or null for none.
 *
 *   marker   the turn marker, or null when no turn is under way
 *   details  activity-details.mjs's record for this turn
 *   work     the tasks this conversation holds claimed, oldest first: [{ id, title }]
 *   automation  the automation run this conversation claimed: { automation_name }
 *
 * Order, like the interface's: an automation run, then a check job not yet ruled,
 * then a notice still being handled, then claimed task work, then what woke the turn.
 */
export function activityLabel({ marker, details = null, work = [], automation = null }) {
  if (!marker) return null
  const subject = marker.workSubject && typeof marker.workSubject === 'object' ? marker.workSubject : null
  const subjectKind = lower(subject?.kind)
  const subjectId = lower(subject?.id)

  if (subjectKind === 'automation_run' || marker.automationRunId) {
    const runId = subjectKind === 'automation_run' ? subjectId : lower(marker.automationRunId)
    return automationLabel(detailFor(details, 'automation_run', runId)?.automationName || automation?.automation_name || '')
  }

  if (marker.checkJobWake && !marker.checkJobRuled) {
    const settled = new Set(ids(marker.settledCheckJobIds))
    const job = ids(marker.checkJobIds).find((id) => !settled.has(id)) || (subjectKind === 'check_job' ? subjectId : null)
    return checkJobLabel(job ? detailFor(details, 'check_job', job)?.checkKind : null)
  }

  // A notice taken in the middle of other work shows only until it is dealt with: a
  // for-the-record notice needs nothing, and a notice answered with a reply or
  // followed by any DevSpec write is settled (the Claude Code line's b517f4ce rule).
  // The notice that woke the turn is the turn's work, so it keeps its label until it
  // is answered or the turn ends.
  const replied = new Set(ids(marker.repliedNoticeIds))
  const lastWriteAt = Number(details?.lastWriteAt) || 0
  const notices = [
    ...ids(marker.noticeIds).map((id) => ({ id, forTheRecord: false })),
    ...ids(marker.recordNoticeIds).map((id) => ({ id, forTheRecord: true })),
  ]
    .map((n) => {
      const detail = detailFor(details, 'server_notice', n.id) || detailFor(details, 'system_notice', n.id)
      return { ...n, detail, at: Number(detail?.at) || 0 }
    })
    .filter((n) => !replied.has(n.id))
    .filter((n) => {
      const wokeTheTurn = NOTICE_KINDS.has(subjectKind) && n.id === subjectId
      if (wokeTheTurn) return true
      return !n.forTheRecord && !(lastWriteAt > n.at)
    })
    .sort((a, b) => a.at - b.at)
  const notice = notices[notices.length - 1]
  if (notice) return noticeLabel(notice.detail)

  const claimed = taskLabel(work)
  if (claimed) return claimed
  if (subjectKind === 'command' || (marker.otherWake && !marker.localTurn && !marker.localPromptMirrored)) {
    return 'Answering a room message'
  }
  if (subjectKind === 'terminal' || marker.localTurn || marker.localPromptMirrored) return 'Answering a terminal prompt'
  return 'Working'
}
