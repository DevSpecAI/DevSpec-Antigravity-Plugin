#!/usr/bin/env node
/**
 * Dedicated coverage for DevSpec item 2145bd84 (decision 6459a009, server PR #1708):
 * - Mechanical `work_subject` wire validation & extraction across all 6 wake kinds
 *   (`server_notice`, `system_notice`, `check_job`, `automation_run`, `command`, `terminal`).
 * - Monotonically advancing `progress_marker` + 24-hour last-resort cutoff shared between
 *   `mirror-turn.mjs` (`NO_SIGN_OF_LIFE_MS`) and `devspec-remote-poll.mjs` (`MAX_TURN_MS`).
 * - Exact non-command turn lifecycle (`report_pickup({ work_subject })`, `report_keepalive`,
 *   `heartbeat_connection`, `poll_connection`, `report_complete({ command_turn_unbound: true })`,
 *   `busy: false, work_subject: null` on idle, and keeping `.turn` intact on `No working attempt`).
 * - Owned background work keeping `busy: true`, `work_subject`, and `progress_marker` alive
 *   across turns, plus `heldParent.workSubject` preservation/restoration across mid-wait pauses.
 * - Live `phase: 'trail'` streaming across standalone notice, check-job, automation, and
 *   background-continuation turns (omitting `command_turn_id` and `command_turn_unbound`,
 *   non-empty `message`, quiet chat on Stop) + single-subagent `invoke_subagent` and current
 *   Antigravity tool normalization (`read_file`, `edit_file`, `write_file`, `run_command`,
 *   `search_web`, `list_dir`) in `extractAntigravityTrailFromTranscript`.
 */

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildWakeDeliveryMessage } from './devspec-remote-listen.mjs'
import {
  buildPollConnectionArguments,
  clearKeepaliveRefusal,
  createTurnActivityReporter,
  isTurnMarkerActive as isPollMarkerActive,
  keepaliveRefusalPath,
  MAX_TURN_MS,
  planTurnActivity,
  recordKeepaliveRefusal,
} from './devspec-remote-poll.mjs'
import { McpToolRefusalError } from './mcp-call.mjs'
import { startLocalTurn } from './local-turn.mjs'
import {
  clearTurnMarker,
  deliveredStepCount,
  extractAntigravityTrailFromTranscript,
  handleMirrorTurn,
  isTurnMarkerActive as isMirrorMarkerActive,
  launchedAntigravityBackgroundWork,
  NO_SIGN_OF_LIFE_MS,
  readTurnMarker,
  readTurnTrailState,
  recordOwnedEnd,
  recordOwnedLaunch,
  recordTurnWake,
  restoreHeldParentIfResumed,
  streamTurnTrailIfChanged,
  trailRefusalPath,
  writeTurnMarker,
} from './mirror-turn.mjs'
import { runPostToolDispatch } from './post-tool-dispatch.mjs'
import {
  extractKeepaliveErrorRefusal,
  isNonCommandWorkSubject,
  isTurnMarkerActive,
  normalizeWorkSubject,
  TURN_ACTIVITY_REQUEST_TIMEOUT_MS,
  TURN_STALENESS_CUTOFF_MS,
  turnProgressMarker,
  wireWorkSubjectFromMarker,
  WORK_SUBJECT_KINDS,
  workSubjectFromEntry,
  workSubjectFromMarker,
  workSubjectFromNotice,
} from './work-subject.mjs'

const CONN_ID = '11111111-2222-4333-8444-555555555555'
const SESS_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const CONV_ID = 'd4407e18-72e0-40c5-81e7-a52859d2811d'
const ATTACH_ID = '99999999-8888-4777-8666-555555555555'
const NOTICE_ID = 'f7d6a637-bb5a-4bcc-98ee-354e5f309a6b'
const SYSTEM_NOTICE_ID = 'e7d6a637-bb5a-4bcc-98ee-354e5f309a6c'
const CHECK_JOB_ID = '12121212-1212-4212-8212-121212121212'
const RUN_ID = '34343434-3434-4434-8434-343434343434'
const CMD_MSG_ID = 'd1111111-1111-4111-8111-111111111111'
const CMD_TURN_ID = '7e7e7e7e-7e7e-47e7-87e7-7e7e7e7e7e7e'

function makeEnvFixture({ sessionId = SESS_ID, withCapability = false } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-work-subject-'))
  const connDir = path.join(home, '.devspec', 'remote-control', 'connections')
  const legacyPath = path.join(home, '.devspec', 'remote-control.json')
  const transcriptPath = path.join(
    home,
    '.gemini',
    'antigravity-cli',
    'brain',
    CONV_ID,
    '.system_generated',
    'logs',
    'transcript.jsonl',
  )
  fs.mkdirSync(connDir, { recursive: true })
  fs.mkdirSync(path.dirname(transcriptPath), { recursive: true })
  const state = {
    enabled: true,
    connection_id: CONN_ID,
    session_id: sessionId,
    local_id: CONV_ID,
    agent_name: 'Antigravity',
    transcript_path: transcriptPath,
    token: 'dvs_test_tok_fake1234',
    mcp_url: 'https://fixture.invalid/api/mcp',
    ...(withCapability
      ? {
          connection_capability: 'dvsc_test_cap',
          speech_attachment_id: ATTACH_ID,
          attached_at: '2026-11-28T17:00:00.000Z',
        }
      : {}),
  }
  fs.writeFileSync(path.join(connDir, `${CONN_ID}.json`), JSON.stringify(state))
  return {
    home,
    connDir,
    legacyPath,
    transcriptPath,
    state,
    cleanup: () => fs.rmSync(home, { recursive: true, force: true }),
  }
}

describe('work_subject wire shape & 24-hour staleness cutoff (item 2145bd84)', () => {
  it('validates all 6 exact wire shapes and rejects extra/invalid fields', () => {
    assert.deepEqual(normalizeWorkSubject({ kind: 'terminal' }), { kind: 'terminal' })
    assert.deepEqual(normalizeWorkSubject({ kind: 'terminal', id: NOTICE_ID }), { kind: 'terminal' })
    assert.equal('id' in normalizeWorkSubject({ kind: 'terminal' }), false)

    for (const kind of ['server_notice', 'system_notice', 'check_job', 'automation_run', 'command']) {
      assert.deepEqual(normalizeWorkSubject({ kind, id: NOTICE_ID.toUpperCase() }), {
        kind,
        id: NOTICE_ID.toLowerCase(),
      })
      assert.equal(normalizeWorkSubject({ kind }), null)
      assert.equal(normalizeWorkSubject({ kind, id: 'not-a-uuid' }), null)
    }

    assert.equal(normalizeWorkSubject({ kind: 'freeform', id: NOTICE_ID }), null)
    assert.equal(isNonCommandWorkSubject({ kind: 'command', id: CMD_MSG_ID }), false)
    assert.equal(isNonCommandWorkSubject({ kind: 'server_notice', id: NOTICE_ID }), true)
    assert.equal(isNonCommandWorkSubject({ kind: 'terminal' }), true)
  })

  it('distinguishes server_notice vs system_notice from notice records and extracts subjects for every inbox entry', () => {
    assert.deepEqual(
      workSubjectFromNotice({ kind: 'server_notice', notice_id: NOTICE_ID }),
      { kind: 'server_notice', id: NOTICE_ID },
    )
    assert.deepEqual(
      workSubjectFromNotice({ kind: 'unlinked_commit_item_review', notice_id: SYSTEM_NOTICE_ID }),
      { kind: 'system_notice', id: SYSTEM_NOTICE_ID },
    )
    assert.deepEqual(
      workSubjectFromEntry({
        type: 'check_job',
        dispatch: { kind: 'check_job', check_job_id: CHECK_JOB_ID, id: CHECK_JOB_ID },
      }),
      { kind: 'check_job', id: CHECK_JOB_ID },
    )
    assert.deepEqual(
      workSubjectFromEntry({
        type: 'automation_run',
        dispatch: { kind: 'automation_run', run_id: RUN_ID, id: RUN_ID },
      }),
      { kind: 'automation_run', id: RUN_ID },
    )
    assert.deepEqual(
      workSubjectFromEntry({
        type: 'canonical_commands',
        execute_message_ids: [CMD_MSG_ID],
        ingress: {
          commands: [
            {
              message_id: CMD_MSG_ID,
              order: { sequence: 1 },
              delivery: { turn_id: CMD_TURN_ID },
            },
          ],
        },
      }),
      { kind: 'command', id: CMD_MSG_ID },
    )
  })

  it('shares a single 24-hour staleness cutoff and liveness boundary across mirror-turn.mjs and devspec-remote-poll.mjs', () => {
    const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000
    assert.equal(TURN_STALENESS_CUTOFF_MS, TWENTY_FOUR_HOURS_MS)
    assert.equal(NO_SIGN_OF_LIFE_MS, TURN_STALENESS_CUTOFF_MS)
    assert.equal(MAX_TURN_MS, TURN_STALENESS_CUTOFF_MS)
    assert.strictEqual(isMirrorMarkerActive, isTurnMarkerActive)
    assert.strictEqual(isPollMarkerActive, isTurnMarkerActive)

    const now = 1_800_000_000_000
    const at23h59m = { startedAt: now - (TWENTY_FOUR_HOURS_MS - 60_000) }
    const at24h01m = { startedAt: now - (TWENTY_FOUR_HOURS_MS + 60_000) }
    const heldAt30h = { startedAt: now - 30 * 60 * 60 * 1000, held: true }

    assert.equal(isTurnMarkerActive(at23h59m, now), true)
    assert.equal(isMirrorMarkerActive(at23h59m, now), true)
    assert.equal(isPollMarkerActive(at23h59m, now), true)
    assert.equal(isTurnMarkerActive(at24h01m, now), false)
    assert.equal(isMirrorMarkerActive(at24h01m, now), false)
    assert.equal(isPollMarkerActive(at24h01m, now), false)
    assert.equal(isTurnMarkerActive(heldAt30h, now), true)
    assert.equal(isMirrorMarkerActive(heldAt30h, now), true)
    assert.equal(isPollMarkerActive(heldAt30h, now), true)
  })

  it('pins the 24-hour staleness cutoff and work_subject kinds against DevSpecV2 server TS and SQL migration (requirement 3c5147a7)', async (t) => {
    const SERVER_WORK_SUBJECT = 'packages/core/src/connections/work-subject.ts'
    const SERVER_MIGRATION = 'supabase/migrations/1772_agent_work_subject_and_24h_staleness_bound.sql'
    const here = path.dirname(fileURLToPath(import.meta.url))
    const repoRoot = path.resolve(here, '..')
    const named = process.env.DEVSPEC_V2_ROOT?.trim()
    let serverRoot = null
    if (named) {
      serverRoot = path.resolve(named)
      assert.ok(
        fs.existsSync(path.join(serverRoot, SERVER_WORK_SUBJECT)),
        `DEVSPEC_V2_ROOT names ${serverRoot}, which has no ${SERVER_WORK_SUBJECT}`,
      )
      assert.ok(
        fs.existsSync(path.join(serverRoot, SERVER_MIGRATION)),
        `DEVSPEC_V2_ROOT names ${serverRoot}, which has no ${SERVER_MIGRATION}`,
      )
    } else {
      for (let dir = path.dirname(repoRoot); ; dir = path.dirname(dir)) {
        const candidate = path.join(dir, 'devspecv2')
        if (
          fs.existsSync(path.join(candidate, SERVER_WORK_SUBJECT)) &&
          fs.existsSync(path.join(candidate, SERVER_MIGRATION))
        ) {
          serverRoot = candidate
          break
        }
        if (path.dirname(dir) === dir) break
      }
      if (!serverRoot) {
        t.skip('no paired devspecv2 checkout with work-subject staleness contract beside this repo')
        return
      }
    }

    const workSubjectPath = path.join(serverRoot, SERVER_WORK_SUBJECT)
    const tsx = path.join(serverRoot, 'node_modules/.bin/tsx')
    let serverContract
    if (fs.existsSync(tsx)) {
      const script = `import { ACTIVITY_PROGRESS_STALENESS_HOURS, ACTIVITY_PROGRESS_STALENESS_MS, WORK_SUBJECT_KINDS } from ${JSON.stringify(workSubjectPath)}
process.stdout.write(JSON.stringify({ ACTIVITY_PROGRESS_STALENESS_HOURS, ACTIVITY_PROGRESS_STALENESS_MS, WORK_SUBJECT_KINDS }))`
      serverContract = JSON.parse(
        execFileSync(tsx, ['-e', script], { cwd: serverRoot, encoding: 'utf8' }),
      )
    } else {
      serverContract = await import(pathToFileURL(workSubjectPath).href)
    }

    const migrationSql = fs.readFileSync(path.join(serverRoot, SERVER_MIGRATION), 'utf8')
    const sqlMatch = migrationSql.match(
      /v_stale_before\s+timestamptz\s*:=\s*coalesce\(p_now,\s*now\(\)\)\s*-\s*interval\s*'(\d+)\s+hours'/i,
    )
    assert.ok(sqlMatch, 'server migration must define v_stale_before interval in hours')
    const sqlHours = Number(sqlMatch[1])

    assert.equal(TURN_STALENESS_CUTOFF_MS, serverContract.ACTIVITY_PROGRESS_STALENESS_MS)
    assert.equal(TURN_STALENESS_CUTOFF_MS, serverContract.ACTIVITY_PROGRESS_STALENESS_HOURS * 60 * 60 * 1000)
    assert.equal(TURN_STALENESS_CUTOFF_MS, sqlHours * 60 * 60 * 1000)
    assert.equal(NO_SIGN_OF_LIFE_MS, serverContract.ACTIVITY_PROGRESS_STALENESS_MS)
    assert.equal(MAX_TURN_MS, serverContract.ACTIVITY_PROGRESS_STALENESS_MS)
    assert.deepEqual([...WORK_SUBJECT_KINDS], [...serverContract.WORK_SUBJECT_KINDS])
  })

  it('preserves, forwards, persists, and logs structured renewed:false keepalive refusals (requirement 4e32d1a5)', async () => {
    const fx = makeEnvFixture()
    try {
      const logs = []
      const forwarded = []
      const marker = {
        startedAt: 1_700_000_000_000,
        workSubject: { kind: 'server_notice', id: NOTICE_ID },
        activitySeq: 1,
      }
      const keepaliveRefusal = {
        outcome: 'committed',
        connection_id: CONN_ID,
        attempt_id: '88888888-8888-4888-8888-888888888888',
        phase: 'working',
        renewed: false,
        message:
          'Lease NOT renewed: the progress marker has not advanced within the staleness bound. If the work is done, close it with report_complete; if it is genuinely ongoing, progress (a tool event, a post) renews the next beat.',
        guidance: { next_action: 'report_complete_or_advance_progress' },
      }
      let keepaliveCount = 0
      const reporter = createTurnActivityReporter({
        connectionId: CONN_ID,
        callTool: async ({ name }) => {
          if (name === 'report_keepalive') {
            keepaliveCount += 1
            return keepaliveCount === 1
              ? keepaliveRefusal
              : {
                  outcome: 'committed',
                  connection_id: CONN_ID,
                  attempt_id: keepaliveRefusal.attempt_id,
                  phase: 'working',
                  renewed: true,
                  message: 'Working lease refreshed.',
                }
          }
          return { outcome: 'committed', attempt_id: keepaliveRefusal.attempt_id }
        },
        readMarker: () => marker,
        clearMarker: () => {},
        onKeepaliveRefusal: (refusal) => {
          forwarded.push(refusal)
          recordKeepaliveRefusal(CONN_ID, refusal, { dir: fx.connDir })
        },
        onKeepaliveRenewed: () => clearKeepaliveRefusal(CONN_ID, fx.connDir),
        log: (line) => logs.push(line),
      })

      await reporter.observe(marker, { sessionId: SESS_ID })
      await reporter.observe(marker, { sessionId: SESS_ID })

      assert.deepEqual(forwarded, [keepaliveRefusal])
      assert.deepEqual(reporter.lastKeepaliveRefusal(), keepaliveRefusal)
      assert.equal(logs.length, 1)
      assert.ok(logs[0].includes('"renewed":false'))
      assert.ok(logs[0].includes('"attempt_id":"88888888-8888-4888-8888-888888888888"'))
      assert.ok(logs[0].includes('"next_action":"report_complete_or_advance_progress"'))
      const persisted = JSON.parse(fs.readFileSync(keepaliveRefusalPath(CONN_ID, fx.connDir), 'utf8'))
      assert.deepEqual(persisted.refusal, keepaliveRefusal)

      // Next keepalive renews cleanly -> clears persisted and in-memory refusal state.
      await reporter.observe({ ...marker, activitySeq: 2, lastToolAt: 1_700_000_005_000 }, { sessionId: SESS_ID })
      assert.equal(reporter.lastKeepaliveRefusal(), null)
      assert.equal(fs.existsSync(keepaliveRefusalPath(CONN_ID, fx.connDir)), false)
    } finally {
      fx.cleanup()
    }
  })

  it('produces deterministic progress_marker that stays stable when idle and advances monotonically on real activity', () => {
    const base = {
      startedAt: 1_700_000_000_000,
      workSubject: { kind: 'server_notice', id: NOTICE_ID },
      activitySeq: 1,
    }
    const p1 = turnProgressMarker(base)
    const p1Repeat = turnProgressMarker(base)
    assert.equal(p1, p1Repeat, 'must not depend on wall-clock Date.now()')

    const p2 = turnProgressMarker({ ...base, lastToolAt: 1_700_000_005_000, activitySeq: 2 })
    assert.notEqual(p2, p1, 'advances on tool execution')

    const p3 = turnProgressMarker({ ...base, lastToolAt: 1_700_000_005_000, lastOwnedAt: 1_700_000_006_000, activitySeq: 3 }, { ownedCount: 1 })
    assert.notEqual(p3, p2, 'advances on owned background launch')

    const p4 = turnProgressMarker({ ...base, lastToolAt: 1_700_000_005_000, lastOwnedAt: 1_700_000_010_000, activitySeq: 4, held: true }, { ownedCount: 1 })
    assert.notEqual(p4, p3, 'advances on Stop hold transition')
  })
})

describe('full turn lifecycle with work_subject, progress_marker, and live trails (item 2145bd84)', () => {
  it('handles a PR requirement-break server_notice from wake through owned subagent hold, live trail, continuation, and quiet Stop', async () => {
    const fx = makeEnvFixture()
    try {
      const noticeEntry = {
        type: 'canonical_system_notices',
        connection_id: CONN_ID,
        session_id: SESS_ID,
        execute_notice_ids: [NOTICE_ID],
        ingress: {
          envelope_id: '7b48f5da-53fb-4480-97da-6a95bb8d4131',
          system_notices: [
            {
              version: 1,
              kind: 'server_notice',
              notice_id: NOTICE_ID,
              topic: 'intent_ruling_outcome',
              notice_type: 'requirement_broken',
              summary: 'PR #1708 broke requirement 3c5147a7.',
              prompt: 'Fix the branch and re-push.',
              contract_uri: 'devspec://product/remote-ingress-contract',
              records: [],
              allowed_outcomes: ['fix_on_branch'],
              allowed_tools: ['get_task', 'record_implementation'],
              audience: 'needs_person',
            },
          ],
        },
      }
      const wakeMsg = buildWakeDeliveryMessage(noticeEntry, { connectionId: CONN_ID })
      const t0 = Date.now()
      fs.writeFileSync(
        fx.transcriptPath,
        JSON.stringify({
          step_index: 1,
          type: 'USER_INPUT',
          created_at: new Date(t0).toISOString(),
          content: `<USER_REQUEST>\n${wakeMsg}\n</USER_REQUEST>`,
        }) + '\n',
      )

      const calls = []
      const mockCall = async (req) => {
        calls.push(req)
        return { ok: true }
      }
      const hookInput = JSON.stringify({ conversationId: CONV_ID, transcriptPath: fx.transcriptPath })

      // 1. PreInvocation starts the server_notice turn
      await handleMirrorTurn('user_prompt', hookInput, {
        env: {},
        connectionsDir: fx.connDir,
        legacyPath: fx.legacyPath,
        call: mockCall,
      })
      const pickupCall = calls.find((c) => c.name === 'report_pickup')
      assert.deepEqual(pickupCall?.arguments, {
        connection_id: CONN_ID,
        work_subject: { kind: 'server_notice', id: NOTICE_ID },
      })
      const liveBeat1 = calls.find((c) => c.name === 'heartbeat_connection')
      assert.equal(liveBeat1?.arguments.status, 'live')
      assert.equal(liveBeat1?.arguments.busy, true)
      assert.deepEqual(liveBeat1?.arguments.work_subject, { kind: 'server_notice', id: NOTICE_ID })
      assert.ok(typeof liveBeat1?.arguments.progress_marker === 'string' && liveBeat1.arguments.progress_marker.length > 0)

      // 2. PostToolUse on read_file + single-subagent invoke_subagent tracks owned subagent
      //    while posting ZERO phase:'trail' Technical details on non-command notice turns.
      const subId = 'subagent-2145bd84-1'
      fs.appendFileSync(
        fx.transcriptPath,
        [
          JSON.stringify({
            step_index: 2,
            type: 'PLANNER_RESPONSE',
            created_at: new Date(t0 + 1000).toISOString(),
            thinking: 'Checking failing requirement on branch.',
            tool_calls: [
              { name: 'default_api:read_file', args: { Path: '/repo/src/policy.ts', StartLine: 1, EndLine: 80 } },
              {
                name: 'default_api:invoke_subagent',
                args: { TypeName: 'self', Role: 'PR Fixer', Prompt: 'Fix failing requirement check on branch' },
              },
            ],
          }),
          JSON.stringify({
            step_index: 3,
            type: 'GENERIC',
            created_at: new Date(t0 + 1200).toISOString(),
            content: `Created the following subagent:\n{"conversationId": "${subId}"}`,
          }),
        ].join('\n') + '\n',
      )

      calls.length = 0
      await runPostToolDispatch(
        JSON.stringify({
          conversationId: CONV_ID,
          transcriptPath: fx.transcriptPath,
          stepIdx: 3,
          toolCall: {
            name: 'invoke_subagent',
            args: { TypeName: 'self', Role: 'PR Fixer', Prompt: 'Fix failing requirement check on branch' },
          },
          tool_response: { output: `Created the following subagent:\n{"conversationId": "${subId}"}` },
        }),
        { env: {}, home: fx.home, call: mockCall },
      )
      // The notice's work reaches Activity like any other work in a room (item 69b72464): as
      // structured steps, never text or the model's thinking (decision 0c496777).
      const noticeTrail = calls.filter((c) => c.name === 'post_session_message')
      assert.equal(noticeTrail.length, 1)
      assert.equal(noticeTrail[0].arguments.phase, 'trail')
      assert.equal('message' in noticeTrail[0].arguments, false)
      assert.deepEqual(
        noticeTrail[0].arguments.trail_events.map((e) => e.kind),
        ['tool', 'subagent'],
      )
      assert.equal(JSON.stringify(noticeTrail[0].arguments).includes('Checking failing requirement'), false)

      // 3. Stop holds turn open while owned subagent is running, preserving workSubject + advancing progress_marker
      const markerBeforeHold = readTurnMarker(CONN_ID, fx.connDir)
      const progressBeforeHold = turnProgressMarker(markerBeforeHold, { ownedCount: 1 })
      const stopHeld = await handleMirrorTurn('stop', hookInput, {
        env: {},
        connectionsDir: fx.connDir,
        legacyPath: fx.legacyPath,
        call: mockCall,
      })
      assert.equal(stopHeld.held, true)
      const heldMarker = readTurnMarker(CONN_ID, fx.connDir)
      assert.deepEqual(heldMarker.workSubject, { kind: 'server_notice', id: NOTICE_ID })
      assert.notEqual(turnProgressMarker(heldMarker, { ownedCount: 1 }), progressBeforeHold)

      // 4. Subagent finishes -> background continuation preserves server_notice workSubject
      fs.appendFileSync(
        fx.transcriptPath,
        [
          JSON.stringify({
            step_index: 4,
            type: 'SYSTEM_MESSAGE',
            created_at: new Date(t0 + 4000).toISOString(),
            content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-11-28T18:00:00Z sender=${subId} content=Fixed the branch.\n</SYSTEM_MESSAGE>`,
          }),
          JSON.stringify({
            step_index: 5,
            type: 'PLANNER_RESPONSE',
            created_at: new Date(t0 + 5000).toISOString(),
            content: 'Settled silently in place.',
          }),
        ].join('\n') + '\n',
      )
      calls.length = 0
      await handleMirrorTurn('user_prompt', hookInput, {
        env: {},
        connectionsDir: fx.connDir,
        legacyPath: fx.legacyPath,
        call: mockCall,
      })
      const contMarker = readTurnMarker(CONN_ID, fx.connDir)
      assert.equal(contMarker.backgroundContinuation, true)
      assert.deepEqual(contMarker.workSubject, { kind: 'server_notice', id: NOTICE_ID })
      const contBeat = calls.find((c) => c.name === 'heartbeat_connection')
      assert.deepEqual(contBeat?.arguments.work_subject, { kind: 'server_notice', id: NOTICE_ID })

      // 5. Final Stop ends turn quietly (no phase:answer), sends busy: false + work_subject: null, and closes unbound
      calls.length = 0
      const stopFinal = await handleMirrorTurn('stop', hookInput, {
        env: {},
        connectionsDir: fx.connDir,
        legacyPath: fx.legacyPath,
        call: mockCall,
      })
      assert.equal(stopFinal.busy, false)
      assert.equal(calls.filter((c) => c.name === 'post_session_message').length, 0)
      const idleBeat = calls.find((c) => c.name === 'heartbeat_connection')
      assert.equal(idleBeat?.arguments.status, 'live')
      assert.equal(idleBeat?.arguments.busy, false)
      assert.equal(idleBeat?.arguments.work_subject, null)
      const completeCall = calls.find((c) => c.name === 'report_complete')
      assert.deepEqual(completeCall?.arguments, {
        connection_id: CONN_ID,
        command_turn_unbound: true,
        reason: 'turn_end',
      })
    } finally {
      fx.cleanup()
    }
  })

  it('admits attached terminal prompts via exact startLocalTurn without mixing work_subject, and unattached terminal prompts via work_subject:{kind:"terminal"}', async () => {
    // 1. Attached with capability + attachment -> exact startLocalTurn (no work_subject on report_pickup), live heartbeat carries terminal work_subject
    const attached = makeEnvFixture({ sessionId: SESS_ID, withCapability: true })
    try {
      fs.writeFileSync(
        attached.transcriptPath,
        JSON.stringify({
          step_index: 1,
          type: 'USER_INPUT',
          created_at: new Date().toISOString(),
          content: '<USER_REQUEST>\nRun tests locally\n</USER_REQUEST>',
        }) + '\n',
      )
      const calls = []
      await handleMirrorTurn(
        'user_prompt',
        JSON.stringify({ conversationId: CONV_ID, transcriptPath: attached.transcriptPath }),
        {
          env: {},
          connectionsDir: attached.connDir,
          legacyPath: attached.legacyPath,
          call: async (req) => {
            calls.push(req)
            if (req.name === 'report_pickup' && req.arguments.local_activity_version === 1) {
              return {
                status: 'working',
                connection_id: CONN_ID,
                attempt_id: req.arguments.attempt_id,
                expected_session_id: SESS_ID,
              }
            }
            return { ok: true }
          },
        },
      )
      const pickups = calls.filter((c) => c.name === 'report_pickup')
      assert.equal(pickups.length, 1)
      assert.equal(pickups[0].arguments.local_activity_version, 1)
      assert.equal(pickups[0].arguments.local_turn, true)
      assert.equal(pickups[0].arguments.work_subject, undefined, 'never mix work_subject into startLocalTurn report_pickup')
      const hb = calls.find((c) => c.name === 'heartbeat_connection')
      assert.equal(hb?.arguments.busy, true)
      assert.deepEqual(hb?.arguments.work_subject, { kind: 'terminal' })
      assert.equal('id' in hb.arguments.work_subject, false)
    } finally {
      attached.cleanup()
    }

    // 2. Sessionless terminal prompt -> report_pickup({ connection_id, work_subject: { kind: 'terminal' } })
    const sessionless = makeEnvFixture({ sessionId: null, withCapability: false })
    try {
      fs.writeFileSync(
        sessionless.transcriptPath,
        JSON.stringify({
          step_index: 1,
          type: 'USER_INPUT',
          created_at: new Date().toISOString(),
          content: '<USER_REQUEST>\nRefactor parser locally\n</USER_REQUEST>',
        }) + '\n',
      )
      const calls = []
      await handleMirrorTurn(
        'user_prompt',
        JSON.stringify({ conversationId: CONV_ID, transcriptPath: sessionless.transcriptPath }),
        {
          env: {},
          connectionsDir: sessionless.connDir,
          legacyPath: sessionless.legacyPath,
          call: async (req) => {
            calls.push(req)
            return { ok: true }
          },
        },
      )
      const pickups = calls.filter((c) => c.name === 'report_pickup')
      assert.deepEqual(pickups.map((p) => p.arguments), [
        { connection_id: CONN_ID, work_subject: { kind: 'terminal' } },
      ])
      const hb = calls.find((c) => c.name === 'heartbeat_connection')
      assert.deepEqual(hb?.arguments.work_subject, { kind: 'terminal' })

      // Sessionless non-automation trail skips gracefully without calling post_session_message
      const trailRes = await streamTurnTrailIfChanged(sessionless.state, {
        connectionsDir: sessionless.connDir,
        home: sessionless.home,
        call: async () => {
          throw new Error('should not be called when sessionless non-automation')
        },
      })
      assert.equal(trailRes.streamed, false)
      assert.equal(trailRes.reason, 'not_in_room')
    } finally {
      sessionless.cleanup()
    }
  })

  it('preserves heldParent.workSubject across mid-wait check-job pauses and restores it on resume', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-held-subject-'))
    try {
      recordTurnWake(
        CONN_ID,
        {
          type: 'canonical_commands',
          execute_message_ids: [CMD_MSG_ID],
          ingress: {
            commands: [
              {
                message_id: CMD_MSG_ID,
                order: { sequence: 1 },
                delivery: { turn_id: CMD_TURN_ID },
              },
            ],
          },
        },
        dir,
      )
      recordOwnedLaunch(CONN_ID, { id: `${CONV_ID}/task-1`, kind: 'command', label: 'npm test' }, { dir })
      writeTurnMarker(CONN_ID, { held: true, preserveExplicitReply: true }, dir)
      assert.deepEqual(readTurnMarker(CONN_ID, dir).workSubject, { kind: 'command', id: CMD_MSG_ID })

      // Mid-wait check job parks parent workSubject and switches active subject to check_job
      recordTurnWake(
        CONN_ID,
        {
          type: 'check_job',
          dispatch: { kind: 'check_job', check_job_id: CHECK_JOB_ID, id: CHECK_JOB_ID },
        },
        dir,
      )
      const paused = readTurnMarker(CONN_ID, dir)
      assert.deepEqual(paused.workSubject, { kind: 'check_job', id: CHECK_JOB_ID })
      assert.deepEqual(paused.heldParent?.workSubject, { kind: 'command', id: CMD_MSG_ID })

      // Check settles and parent background task finishes -> heldParent restores command workSubject
      writeTurnMarker(CONN_ID, { checkJobRuled: true, preserveExplicitReply: true }, dir)
      recordOwnedEnd(CONN_ID, `${CONV_ID}/task-1`, { dir })
      const restored = restoreHeldParentIfResumed(CONN_ID, readTurnMarker(CONN_ID, dir), {
        dir,
        conversationId: CONV_ID,
      })
      assert.equal(restored.restored, true)
      assert.deepEqual(restored.marker.workSubject, { kind: 'command', id: CMD_MSG_ID })
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps non-command turns alive without clearing .turn on No working attempt keepalive refusals and includes work_subject/progress_marker on poll args', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-noncmd-keepalive-'))
    try {
      const calls = []
      const reporter = createTurnActivityReporter({
        connectionId: CONN_ID,
        callTool: async (req) => {
          calls.push(req)
          if (req.name === 'report_keepalive') {
            throw new Error('No working attempt to keep alive for this connection.')
          }
          return { ok: true }
        },
        readMarker: () => readTurnMarker(CONN_ID, dir),
        clearMarker: () => clearTurnMarker(CONN_ID, dir),
        log: () => {},
      })
      recordTurnWake(
        CONN_ID,
        {
          type: 'automation_run',
          dispatch: { kind: 'automation_run', run_id: RUN_ID, id: RUN_ID },
        },
        dir,
      )
      await reporter.observe(readTurnMarker(CONN_ID, dir), { sessionId: null })
      await reporter.observe(readTurnMarker(CONN_ID, dir), { sessionId: null })
      await reporter.observe(readTurnMarker(CONN_ID, dir), { sessionId: null })

      assert.ok(readTurnMarker(CONN_ID, dir), 'non-command .turn must remain intact on No working attempt refusal')
      assert.deepEqual(
        calls.filter((c) => c.name === 'report_pickup').map((c) => c.arguments),
        [{ connection_id: CONN_ID, work_subject: { kind: 'automation_run', id: RUN_ID } }],
      )
      assert.equal(
        calls.filter((c) => c.name === 'report_keepalive').length,
        2,
        'non-command keepsAlive continues cleanly without clearing .turn',
      )

      const pollArgs = buildPollConnectionArguments({
        connectionId: CONN_ID,
        agentName: 'Antigravity',
        waitMs: 25_000,
        busy: true,
        workSubject: { kind: 'automation_run', id: RUN_ID },
        progressMarker: turnProgressMarker(readTurnMarker(CONN_ID, dir)),
      })
      assert.deepEqual(pollArgs.work_subject, { kind: 'automation_run', id: RUN_ID })
      assert.ok(typeof pollArgs.progress_marker === 'string' && pollArgs.progress_marker.length > 0)

      const idlePollArgs = buildPollConnectionArguments({
        connectionId: CONN_ID,
        agentName: 'Antigravity',
        waitMs: 30_000,
        busy: false,
        workSubject: null,
      })
      assert.equal(idlePollArgs.work_subject, null)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('normalizes current Antigravity tools and single-subagent invoke_subagent calls in extractAntigravityTrailFromTranscript', () => {
    const transcript = [
      JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-11-28T18:00:01.000Z',
        thinking: 'Inspecting files and delegating verification.',
        tool_calls: [
          { name: 'default_api:read_file', args: { Path: '/repo/a.ts', StartLine: 10, EndLine: 40 } },
          { name: 'default_api:edit_file', args: { Path: '/repo/a.ts' } },
          { name: 'default_api:write_file', args: { Path: '/repo/b.ts' } },
          { name: 'default_api:run_command', args: { CommandLine: 'npm test' } },
          { name: 'default_api:run_command', args: { CommandLine: 'git commit -m "private details" -- src/secret.ts' } },
          { name: 'default_api:run_command', args: { CommandLine: 'node -e "console.log(process.env.PRIVATE)"', toolSummary: 'Inspect local state' } },
          { name: 'default_api:run_command', args: { CommandLine: 'curl -H "X-Custom: val" https://internal.invalid/path' } },
          { name: 'default_api:search_web', args: { query: 'node test runner' } },
          {
            name: 'default_api:invoke_subagent',
            args: {
              TypeName: 'research',
              Role: 'Codebase Auditor',
              Model: 'flash',
              Prompt: 'Verify all call sites of parseWorkSubjectArg.',
            },
          },
          { name: 'default_api:view_file', args: { AbsolutePath: '/repo/legacy.ts', StartLine: 1, EndLine: 20 } },
          { name: 'default_api:replace_file_content', args: { TargetFile: '/repo/legacy.ts' } },
          { name: 'default_api:write_to_file', args: { TargetFile: '/repo/legacy-new.ts' } },
        ],
      }),
    ].join('\n')

    const extracted = extractAntigravityTrailFromTranscript(transcript, {
      sinceMs: Date.parse('2026-11-28T18:00:00.000Z'),
    })
    const { events } = extracted
    assert.equal('markdown' in extracted, false, 'no text copy of the Activity list is built')

    const toolEvents = events.filter((e) => e.kind === 'tool')
    assert.deepEqual(
      toolEvents.map((e) => [e.name, e.args]),
      [
        ['read', '/repo/a.ts:10-40'],
        ['edit', '/repo/a.ts'],
        ['write', '/repo/b.ts'],
        ['bash', 'npm test'],
        ['bash', 'git commit'],
        ['bash', 'Inspect local state'],
        ['bash', 'http request'],
        ['search', 'node test runner'],
        ['read', '/repo/legacy.ts:1-20'],
        ['edit', '/repo/legacy.ts'],
        ['write', '/repo/legacy-new.ts'],
      ],
    )

    const subEvent = events.find((e) => e.kind === 'subagent')
    assert.ok(subEvent, 'single-subagent invoke_subagent emits kind:subagent')
    assert.equal(subEvent.role, 'Codebase Auditor')
    assert.deepEqual(subEvent.children, [
      {
        key: 'Codebase Auditor:0',
        agent: 'Codebase Auditor',
        status: 'running',
        model: 'flash',
        summary: 'Delegated subagent work',
      },
    ])
    assert.equal(subEvent.name, 'invoke_subagent')
    assert.equal(JSON.stringify(events).includes('private details'), false, 'summarized commands keep their operands out of every event')
    assert.equal(JSON.stringify(events).includes('Inspecting files and delegating verification.'), false)

    // Single-subagent launchedAntigravityBackgroundWork also preserves Role as label
    const bg = launchedAntigravityBackgroundWork(
      'default_api:invoke_subagent',
      { TypeName: 'research', Role: 'Codebase Auditor', Prompt: 'Check files' },
      { output: '{"conversationId":"conv-sub-99"}' },
    )
    assert.deepEqual(bg, { id: 'conv-sub-99', kind: 'subagent', label: 'Codebase Auditor' })
  })

  it('streams structured steps on automation and room command turns in a room, never raw work_trail or model thinking (decision 0c496777, item 69b72464)', async () => {
    const fx = makeEnvFixture({ sessionId: SESS_ID })
    try {
      const t0 = Date.now()
      fs.writeFileSync(
        fx.transcriptPath,
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          created_at: new Date(t0 + 100).toISOString(),
          thinking: 'SYNTHETIC_AGY_THINKING_MARKER',
          tool_calls: [{ name: 'default_api:read_file', args: { Path: '/repo/a.ts' } }],
        }) + '\n',
      )
      for (const workSubject of [
        { kind: 'automation_run', id: RUN_ID },
        { kind: 'command', id: CMD_MSG_ID },
      ]) {
        clearTurnMarker(CONN_ID, fx.connDir)
        writeTurnMarker(CONN_ID, { startedAt: t0, remoteTurn: true, workSubject }, fx.connDir)
        const posted = []
        const res = await streamTurnTrailIfChanged(fx.state, {
          connectionsDir: fx.connDir,
          home: fx.home,
          call: async (req) => {
            posted.push(req)
            return { ok: true }
          },
        })
        assert.equal(res.streamed, true, workSubject.kind)
        assert.equal(posted.length, 1)
        assert.equal(posted[0].arguments.phase, 'trail')
        assert.equal(posted[0].arguments.session_id, SESS_ID)
        assert.equal(posted[0].arguments.work_trail, undefined, 'must not send raw work_trail')
        assert.equal('message' in posted[0].arguments, false, 'must not send a text copy of the Activity list')
        assert.equal(JSON.stringify(posted[0]).includes('SYNTHETIC_AGY_THINKING_MARKER'), false, 'must never transmit model thinking')
        assert.equal(posted[0].arguments.trail_events.some((e) => e.kind === 'thinking'), false)
        assert.deepEqual(posted[0].arguments.trail_events.map((e) => [e.kind, e.args]), [['tool', '/repo/a.ts']])
      }
    } finally {
      fx.cleanup()
    }
  })

  it('keeps parked parent room-command subject intact and never emits non-command pickup during a mid-wait check pause (decisions 6459a009 & a2d9f38f)', () => {
    const parentTurnId = '77777777-7777-4777-8777-777777777777'
    const parentMsgId = '88888888-8888-4888-8888-888888888888'
    const parentMarker = {
      startedAt: 1_700_000_000_000,
      held: true,
      remoteTurn: true,
      otherWake: true,
      commandTurns: [{ turnId: parentTurnId, messageId: parentMsgId, sequence: 1 }],
      workSubject: { kind: 'command', id: parentMsgId },
    }
    const pauseMarker = {
      startedAt: 1_700_000_000_000,
      held: false,
      heldParent: parentMarker,
      remoteTurn: true,
      checkJobWake: true,
      checkJobIds: [CHECK_JOB_ID],
      workSubject: { kind: 'check_job', id: CHECK_JOB_ID },
    }
    assert.deepEqual(wireWorkSubjectFromMarker(pauseMarker), { kind: 'command', id: parentMsgId })
    const planned = planTurnActivity(null, pauseMarker)
    assert.equal(
      planned.steps.filter((s) => s.verb === 'pickup').length,
      0,
      'must not emit non-command report_pickup over a parked parent room command',
    )
  })

  it('preserves full structured refusal details on error envelopes, skipped deliveries, and thrown refusals in streamTurnTrailIfChanged & post-tool-dispatch (requirement 4e32d1a5)', async () => {
    const fx = makeEnvFixture({ sessionId: SESS_ID })
    try {
      const t0 = Date.now()
      writeTurnMarker(CONN_ID, { startedAt: t0, remoteTurn: true, workSubject: { kind: 'command', id: CMD_MSG_ID } }, fx.connDir)
      fs.writeFileSync(
        fx.transcriptPath,
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          created_at: new Date(t0 + 100).toISOString(),
          tool_calls: [{ name: 'default_api:read_file', args: { Path: '/repo/a.ts' } }],
        }) + '\n',
      )

      // 1. Error envelope preserves full structuredContent without marking trail sent
      const errRefusal = {
        error: 'Attempt already closed',
        attempt_id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
        reason: 'attempt_closed',
        retryable: false,
      }
      const envRes = await streamTurnTrailIfChanged(fx.state, {
        connectionsDir: fx.connDir,
        home: fx.home,
        now: t0 + 200,
        log: () => {},
        call: async (req) => {
          assert.equal(req.timeoutMs, TURN_ACTIVITY_REQUEST_TIMEOUT_MS)
          return { isError: true, structuredContent: errRefusal }
        },
      })
      assert.equal(envRes.streamed, false)
      assert.equal(envRes.reason, 'server_refused')
      assert.deepEqual(envRes.refusal, errRefusal)
      assert.equal(deliveredStepCount(readTurnTrailState(CONN_ID, fx.connDir)), 0, 'refused trail must not be recorded as sent')
      assert.equal(readTurnTrailState(CONN_ID, fx.connDir).pending.length, 1, 'the refused step stays pending')
      const refusalAfterErr = JSON.parse(fs.readFileSync(trailRefusalPath(CONN_ID, fx.connDir), 'utf8'))
      assert.deepEqual(refusalAfterErr.refusal, errRefusal)

      // 2. Structured skipped delivery is NOT recorded as sent and preserves full payload
      const skippedPayload = {
        delivery: {
          status: 'skipped',
          reason: 'no_active_attempt',
          attempt_id: 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff',
          retryable: true,
        },
      }
      const skipRes = await streamTurnTrailIfChanged(fx.state, {
        connectionsDir: fx.connDir,
        home: fx.home,
        now: t0 + 5_000,
        log: () => {},
        call: async () => skippedPayload,
      })
      assert.equal(skipRes.streamed, false)
      assert.equal(skipRes.reason, 'delivery_skipped')
      assert.deepEqual(skipRes.refusal, skippedPayload)
      assert.equal(deliveredStepCount(readTurnTrailState(CONN_ID, fx.connDir)), 0, 'skipped delivery must not be recorded as sent')
      const refusalAfterSkip = JSON.parse(fs.readFileSync(trailRefusalPath(CONN_ID, fx.connDir), 'utf8'))
      assert.deepEqual(refusalAfterSkip.refusal, skippedPayload)

      // 3. Thrown McpToolRefusalError is caught with full details and surfaced by post-tool-dispatch (never swallowed)
      const thrownDetails = {
        error: 'Trail update refused',
        attempt_id: 'cccccccc-dddd-4eee-8fff-111111111111',
        reason: 'attempt_mismatch',
        retryable: false,
      }
      const stderrChunks = []
      const origWrite = process.stderr.write
      process.stderr.write = (chunk) => {
        stderrChunks.push(String(chunk))
        return true
      }
      try {
        await runPostToolDispatch(
          JSON.stringify({
            conversation_id: fx.state.local_id,
            transcript_path: fx.transcriptPath,
            tool_name: 'read_file',
            tool_input: { Path: '/repo/a.ts' },
          }),
          {
            home: fx.home,
            env: { HOME: fx.home, ANTIGRAVITY_CONVERSATION_ID: fx.state.local_id },
            call: async (req) => {
              if (req.name === 'post_session_message') {
                throw new McpToolRefusalError(JSON.stringify(thrownDetails), thrownDetails)
              }
              return { ok: true }
            },
          },
        )
      } finally {
        process.stderr.write = origWrite
      }
      const stderrText = stderrChunks.join('')
      assert.ok(stderrText.includes('cccccccc-dddd-4eee-8fff-111111111111'), 'stderr must surface attempt_id')
      assert.ok(stderrText.includes('attempt_mismatch'), 'stderr must surface refusal reason')
      assert.ok(stderrText.includes('"retryable":false'), 'stderr must surface retryable flag')
      assert.equal(deliveredStepCount(readTurnTrailState(CONN_ID, fx.connDir)), 0, 'thrown refusal must not be recorded as sent')
      const refusalAfterThrow = JSON.parse(fs.readFileSync(trailRefusalPath(CONN_ID, fx.connDir), 'utf8'))
      assert.deepEqual(refusalAfterThrow.refusal, thrownDetails)
    } finally {
      fx.cleanup()
    }
  })

  it('enforces shared TURN_ACTIVITY_REQUEST_TIMEOUT_MS on Antigravity hook report_pickup and report_complete calls (requirement 3c5147a7)', async () => {
    const fx = makeEnvFixture({ sessionId: null })
    try {
      const seen = []
      await handleMirrorTurn(
        'user_prompt',
        JSON.stringify({
          conversation_id: fx.state.local_id,
          prompt: 'hello terminal',
        }),
        {
          connectionsDir: fx.connDir,
          legacyPath: path.join(fx.home, '.devspec', 'remote-control.json'),
          home: fx.home,
          env: { HOME: fx.home, ANTIGRAVITY_CONVERSATION_ID: fx.state.local_id },
          call: async (req) => {
            seen.push(req)
            return { ok: true }
          },
        },
      )
      const pickupCall = seen.find((r) => r.name === 'report_pickup')
      assert.ok(pickupCall, 'expected report_pickup call')
      assert.equal(pickupCall.timeoutMs, TURN_ACTIVITY_REQUEST_TIMEOUT_MS)
      assert.equal(TURN_ACTIVITY_REQUEST_TIMEOUT_MS, 10_000)
    } finally {
      fx.cleanup()
    }
  })

  it('preserves and surfaces the final predecessor_changed refusal when Antigravity local pickup retries exhaust (requirement 4e32d1a5)', async () => {
    const scope = {
      connection_id: CONN_ID,
      expected_session_id: SESS_ID,
      expected_attachment_id: ATTACH_ID,
      expected_attached_at: '2026-11-28T17:00:00.000Z',
    }
    const ATTEMPT = '88888888-8888-4888-8888-888888888888'
    const PREV_1 = '99999999-9999-4999-8999-999999999991'
    const PREV_2 = '99999999-9999-4999-8999-999999999992'
    const seen = []
    let calls = 0
    const res = await startLocalTurn({
      scope,
      attemptId: ATTEMPT,
      onRefusal: (refusal) => seen.push(refusal),
      call: async (args) => {
        calls += 1
        return {
          connection_id: args.connection_id,
          attempt_id: args.attempt_id,
          expected_session_id: args.expected_session_id,
          status: 'predecessor_changed',
          previous_attempt_id: calls === 1 ? PREV_1 : PREV_2,
          detail: `retry-${calls}`,
        }
      },
    })
    assert.equal(res, null)
    assert.equal(calls, 2)
    assert.deepEqual(seen, [
      {
        connection_id: CONN_ID,
        attempt_id: ATTEMPT,
        expected_session_id: SESS_ID,
        status: 'predecessor_changed',
        previous_attempt_id: PREV_2,
        detail: 'retry-2',
      },
    ])

    // End-to-end handleMirrorTurn persists and logs the final predecessor_changed receipt
    const fx = makeEnvFixture({
      sessionId: SESS_ID,
      withCapability: true,
    })
    const stderrChunks = []
    const origWrite = process.stderr.write
    process.stderr.write = (chunk) => {
      stderrChunks.push(String(chunk))
      return true
    }
    try {
      let pickupCount = 0
      await handleMirrorTurn(
        'user_prompt',
        JSON.stringify({
          conversation_id: fx.state.local_id,
          prompt: 'hello with exhausted retry',
        }),
        {
          connectionsDir: fx.connDir,
          legacyPath: path.join(fx.home, '.devspec', 'remote-control.json'),
          home: fx.home,
          env: { HOME: fx.home, ANTIGRAVITY_CONVERSATION_ID: fx.state.local_id },
          call: async (req) => {
            if (req.name === 'report_pickup' && req.arguments?.local_turn === true) {
              pickupCount += 1
              return {
                connection_id: req.arguments.connection_id,
                attempt_id: req.arguments.attempt_id,
                expected_session_id: req.arguments.expected_session_id,
                status: 'predecessor_changed',
                previous_attempt_id: pickupCount === 1 ? PREV_1 : PREV_2,
                reason: 'concurrent_predecessor',
              }
            }
            return { ok: true }
          },
        },
      )
      assert.equal(pickupCount, 2)
      const refusalFile = path.join(fx.connDir, `${CONN_ID}.local-turn-refusal.json`)
      assert.ok(fs.existsSync(refusalFile), 'exhausted local pickup refusal must be persisted')
      const persisted = JSON.parse(fs.readFileSync(refusalFile, 'utf8'))
      assert.equal(persisted.refusal.status, 'predecessor_changed')
      assert.equal(persisted.refusal.previous_attempt_id, PREV_2)
      assert.equal(persisted.refusal.reason, 'concurrent_predecessor')
      const stderrText = stderrChunks.join('')
      assert.ok(stderrText.includes('predecessor_changed'), 'stderr must surface predecessor_changed')
      assert.ok(stderrText.includes(PREV_2), 'stderr must surface final previous_attempt_id')
      assert.ok(!stderrText.includes('dvsc_test_cap'), 'credentials must never leak')

      // Thrown McpToolRefusalError carries structured details in err.details
      const errDetails = {
        error: 'Local pickup refused',
        status: 'foreground_owned',
        owner_attempt_id: PREV_2,
        retryable: false,
      }
      const mcpErr = new McpToolRefusalError(JSON.stringify(errDetails), errDetails)
      assert.deepEqual(extractKeepaliveErrorRefusal(mcpErr), errDetails)
      const thrownSeen = []
      assert.equal(
        await startLocalTurn({
          scope,
          attemptId: ATTEMPT,
          onRefusal: (r) => thrownSeen.push(r),
          call: async () => {
            throw mcpErr
          },
        }),
        null,
      )
      assert.deepEqual(thrownSeen, [errDetails])
    } finally {
      process.stderr.write = origWrite
      fx.cleanup()
    }
  })
})
