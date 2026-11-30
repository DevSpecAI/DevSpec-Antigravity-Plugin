#!/usr/bin/env node
/**
 * Antigravity's status line names the DevSpec work under way (item 1123277f).
 * Run: node --test scripts/terminal-activity.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { noteDevspecWrite, readActivityDetails } from './activity-details.mjs'
import { clearTurnMarker, recordCheckJobRuled, recordTurnWake, writeTurnMarker } from './mirror-turn.mjs'
import { currentActivity, formatStatusLine } from './statusline.mjs'
import { activityLabel, checkJobLabel, noticeLabel } from './terminal-activity.mjs'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'devspec-1123277f-'))
after(() => fs.rmSync(root, { recursive: true, force: true }))
let n = 0
function home() {
  const h = path.join(root, `home-${++n}`)
  fs.mkdirSync(path.join(h, '.devspec', 'remote-control', 'connections'), { recursive: true })
  return { home: h, dir: path.join(h, '.devspec', 'remote-control', 'connections') }
}
const CONN = '11232770-0000-4000-8000-000000000001'
const CHECK = '11232770-0000-4000-8000-0000000000c1'
const NOTICE = '11232770-0000-4000-8000-0000000000a1'
const RUN = '11232770-0000-4000-8000-0000000000b1'
const TASK = { id: '11232770-0000-4000-8000-0000000000d1', title: 'Fix the hook limits' }

const checkWake = (kind = 'conflict') => ({
  type: 'check_job',
  dispatch: { kind: 'check_job', id: CHECK, check_job_id: CHECK, check_kind: kind, record: { type: 'task', id: TASK.id, title: TASK.title } },
})
const noticeWake = (audience, extra = {}) => ({
  type: 'canonical_system_notices',
  execute_notice_ids: [NOTICE],
  ingress: { system_notices: [{ notice_id: NOTICE, kind: 'server_notice', audience, topic: 'pr_check_failed', notice_type: 'in_flight_pr_check_failed', records: [{ record_type: 'pull_request', title: 'PR #74', url: 'https://github.com/o/r/pull/74' }], ...extra }] },
})
const line = (h, view = {}) =>
  formatStatusLine({ state: 'connected', codename: 'Lively Possum', projectName: 'DevSpec', sessionId: 's1', sessionTitle: 'Lane 2', workItems: [], ...view, activity: currentActivity({ home: h, connectionId: CONN, workItems: view.workItems ?? [] }) })

describe('the words, as DevSpec\'s interface says them', () => {
  it('names a check by its kind and never shows an id', () => {
    assert.equal(checkJobLabel('conflict'), 'Ruling on conflict check')
    assert.equal(checkJobLabel('conflict_decisions'), 'Ruling on conflict check')
    assert.equal(checkJobLabel('duplicate'), 'Ruling on duplicate check')
    assert.equal(checkJobLabel('staleness'), 'Ruling on out-of-date check')
    assert.equal(checkJobLabel(null), 'Ruling on check')
  })
  it('tells a broken pull request from a finding on one, and other notices apart', () => {
    assert.equal(noticeLabel({ topic: 'pr_check_failed', prNumber: 74 }), 'Fixing broken PR #74')
    assert.equal(noticeLabel({ topic: 'coherence_finding', noticeType: 'requirement_break', prNumber: 74 }), 'Handling check finding on PR #74')
    assert.equal(noticeLabel({ topic: 'pr_merge_when_cleared', prNumber: 9 }), 'Merging cleared PR #9')
    assert.equal(noticeLabel({ topic: 'deploy_failed' }), 'Fixing failed deployment')
    assert.equal(noticeLabel(null), 'Handling a DevSpec notice')
  })
  it('names a room message, a terminal prompt, a claimed task by title and an automation by name', () => {
    assert.equal(activityLabel({ marker: { otherWake: true, workSubject: { kind: 'command', id: 'x' } } }), 'Answering a room message')
    assert.equal(activityLabel({ marker: { localTurn: { id: 'l' } } }), 'Answering a terminal prompt')
    assert.equal(activityLabel({ marker: { otherWake: true }, work: [TASK] }), 'Implementing “Fix the hook limits”')
    assert.equal(activityLabel({ marker: { otherWake: true, workSubject: { kind: 'automation_run', id: RUN } }, details: { notes: { [`automation_run:${RUN}`]: { automationName: 'Nightly sweep' } } } }), 'Running “Nightly sweep”')
    assert.equal(activityLabel({ marker: null, work: [TASK] }), null, 'no turn, no label')
  })
})

describe('the line through a real turn (turn marker + the wakes it recorded)', () => {
  it('shows a check taken during task work throughout, then the task, and nothing once the turn ends', () => {
    const { home: h, dir } = home()
    writeTurnMarker(CONN, { startedAt: Date.now(), remoteTurn: true, otherWake: true, workSubject: { kind: 'command', id: '11232770-0000-4000-8000-0000000000e1' } }, dir)
    assert.match(line(h, { workItems: [TASK] }), /DevSpec: Lively Possum · DevSpec · “Lane 2” · Implementing “Fix the hook limits”/)

    recordTurnWake(CONN, checkWake('conflict'), dir)
    const during = line(h, { workItems: [TASK] })
    assert.match(during, /“Lane 2” · Ruling on conflict check · working on “Fix the hook limits”/, 'the task stays as context')
    assert.doesNotMatch(during, new RegExp(CHECK))
    // Between tool calls nothing changes it; a read of DevSpec does not settle a check.
    noteDevspecWrite(CONN, 'get_task', dir)
    assert.match(line(h, { workItems: [TASK] }), /Ruling on conflict check/)

    recordCheckJobRuled(CONN, dir, { jobId: CHECK })
    assert.match(line(h, { workItems: [TASK] }), /Implementing “Fix the hook limits”/)

    clearTurnMarker(CONN, dir)
    assert.equal(currentActivity({ home: h, connectionId: CONN, workItems: [TASK] }), null)
    assert.equal(readActivityDetails(CONN, dir), null, 'the turn\'s details go with it')
    assert.match(line(h, { workItems: [TASK] }), /working on “Fix the hook limits”/, 'the claimed task stays on the line')
  })

  it('shows a notice taken mid-task until the agent acts on it, with no room reply needed', () => {
    const { home: h, dir } = home()
    writeTurnMarker(CONN, { startedAt: Date.now() - 1000, remoteTurn: true, otherWake: true }, dir)
    recordTurnWake(CONN, noticeWake('needs_person'), dir, Date.now() - 500)
    assert.match(line(h, { workItems: [TASK] }), /Fixing broken PR #74/)
    noteDevspecWrite(CONN, 'record_implementation', dir)
    assert.match(line(h, { workItems: [TASK] }), /Implementing “Fix the hook limits”/)
  })

  it('never lets a for-the-record notice taken mid-task take over the line', () => {
    const { home: h, dir } = home()
    writeTurnMarker(CONN, { startedAt: Date.now() - 1000, remoteTurn: true, otherWake: true }, dir)
    recordTurnWake(CONN, noticeWake('for_the_record'), dir)
    assert.match(line(h, { workItems: [TASK] }), /Implementing “Fix the hook limits”/)
  })

  it('names a notice that woke the turn for the whole turn, also with no room attached', () => {
    const { home: h, dir } = home()
    recordTurnWake(CONN, noticeWake('for_the_record'), dir)
    noteDevspecWrite(CONN, 'record_implementation', dir)
    const noRoom = formatStatusLine({ state: 'connected', codename: 'Lively Possum', projectName: 'DevSpec', sessionId: null, workItems: [], activity: currentActivity({ home: h, connectionId: CONN }) })
    assert.equal(noRoom, 'DevSpec: Lively Possum · DevSpec · Fixing broken PR #74')
  })

  it('a check that arrives after newer work started never names that work', () => {
    const { home: h, dir } = home()
    writeTurnMarker(CONN, { startedAt: Date.now(), remoteTurn: true, otherWake: true }, dir)
    recordTurnWake(CONN, checkWake('duplicate'), dir)
    recordCheckJobRuled(CONN, dir, { jobId: CHECK })
    // A late repeat of the ruling changes nothing; the turn is back on its own work.
    recordCheckJobRuled(CONN, dir, { jobId: CHECK })
    assert.match(line(h), /Answering a room message/)
  })
})
