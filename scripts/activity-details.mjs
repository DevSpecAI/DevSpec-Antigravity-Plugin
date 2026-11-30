/**
 * The details each wake carried, kept for the status line's activity label (item
 * 1123277f, terminal-activity.mjs).
 *
 * The turn marker records which notices and check jobs a turn holds, by id. The
 * words for them need what the wake said about each: a check job's kind and the
 * kind of record it is on, a notice's topic, type, audience and pull request, an
 * automation's name. This file, `<connection>.activity.json`, keeps exactly that,
 * plus when the agent last wrote to DevSpec (which settles a notice taken in the
 * middle of other work). It is written when a wake is recorded on the turn and when
 * the agent writes to DevSpec, and removed with the turn marker, so it only ever
 * describes the turn under way.
 *
 * Imports only Node built-ins and the plugin's private-state helper.
 */

import fs from 'node:fs'
import path from 'node:path'
import { ensurePrivateDir } from './private-state.mjs'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function activityDetailsPath(connectionId, dir) {
  return path.join(dir, `${connectionId}.activity.json`)
}

export function readActivityDetails(connectionId, dir) {
  try {
    const parsed = JSON.parse(fs.readFileSync(activityDetailsPath(connectionId, dir), 'utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

function writeActivityDetails(connectionId, dir, next) {
  try {
    ensurePrivateDir(dir)
    const file = activityDetailsPath(connectionId, dir)
    const tmp = `${file}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(next), { mode: 0o600 })
    fs.renameSync(tmp, file)
    return true
  } catch {
    return false
  }
}

export function clearActivityDetails(connectionId, dir) {
  try {
    fs.rmSync(activityDetailsPath(connectionId, dir), { force: true })
  } catch {
    /* ignore */
  }
}

/** The pull request a notice names, from its `pull_request` record's title or link. */
function noticePrNumber(notice) {
  for (const record of Array.isArray(notice?.records) ? notice.records : []) {
    if (String(record?.record_type || '').toLowerCase() !== 'pull_request') continue
    const fromTitle = typeof record.title === 'string' ? record.title.match(/#(\d+)\b/) : null
    const fromUrl = typeof record.url === 'string' ? record.url.match(/\/pull\/(\d+)\b/) : null
    const n = Number.parseInt(fromTitle?.[1] ?? fromUrl?.[1] ?? '', 10)
    if (Number.isInteger(n) && n > 0) return n
  }
  return null
}

/** What one delivered inbox entry says about the work it brings, keyed `<kind>:<id>`. */
export function wakeActivityNotes(entry, now = Date.now()) {
  const notes = {}
  if (!entry || typeof entry !== 'object') return notes
  if (entry.type === 'check_job') {
    const job = entry.dispatch && typeof entry.dispatch === 'object' ? entry.dispatch : entry
    const id = String(job.check_job_id || job.id || '').toLowerCase()
    if (UUID.test(id)) {
      notes[`check_job:${id}`] = {
        at: now,
        checkKind: typeof job.check_kind === 'string' ? job.check_kind : null,
        recordType: typeof job.record?.type === 'string' ? job.record.type : null,
      }
    }
  } else if (entry.type === 'canonical_system_notices') {
    for (const notice of Array.isArray(entry.ingress?.system_notices) ? entry.ingress.system_notices : []) {
      const id = String(notice?.notice_id || '').toLowerCase()
      if (!UUID.test(id)) continue
      const kind = notice.kind === 'server_notice' ? 'server_notice' : 'system_notice'
      notes[`${kind}:${id}`] = {
        at: now,
        topic: typeof notice.topic === 'string' ? notice.topic : null,
        noticeType: typeof notice.notice_type === 'string' ? notice.notice_type : null,
        audience: typeof notice.audience === 'string' ? notice.audience : null,
        prNumber: noticePrNumber(notice),
      }
    }
  } else if (entry.type === 'automation_run') {
    const run = entry.dispatch && typeof entry.dispatch === 'object' ? entry.dispatch : entry
    const id = String(run.run_id || run.id || '').toLowerCase()
    if (UUID.test(id)) {
      notes[`automation_run:${id}`] = {
        at: now,
        automationName: typeof run.automation_name === 'string' ? run.automation_name : null,
      }
    }
  }
  return notes
}

/** Keep what a wake recorded on the turn says about its work. */
export function rememberWakeActivity(connectionId, entry, dir, now = Date.now()) {
  if (!connectionId) return false
  const notes = wakeActivityNotes(entry, now)
  if (Object.keys(notes).length === 0) return false
  const current = readActivityDetails(connectionId, dir) || {}
  return writeActivityDetails(connectionId, dir, { ...current, notes: { ...(current.notes || {}), ...notes } })
}

/** DevSpec verbs that only read, and the connection's own plumbing: neither is acting on a notice. */
const NOT_A_WRITE = /^(get|search|list|read|query|preview|validate|generate|devspec_help|heartbeat|poll|report_keepalive|report_pickup|report_complete|register|claim_check_job)/

/** Note that the agent wrote to DevSpec now (a reply, a fix, a record): it settles a notice taken mid-turn. */
export function noteDevspecWrite(connectionId, verb, dir, now = Date.now()) {
  if (!connectionId || typeof verb !== 'string' || !verb || NOT_A_WRITE.test(verb)) return false
  const current = readActivityDetails(connectionId, dir)
  if (!current) return false
  return writeActivityDetails(connectionId, dir, { ...current, lastWriteAt: Math.max(Number(current.lastWriteAt) || 0, now) })
}
