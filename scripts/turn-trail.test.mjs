/**
 * Every Activity step of a turn reaches DevSpec once, as it happens (item 69b72464).
 *
 * These drive the live hooks (PostToolUse `runPostToolDispatch`, PreToolUse
 * `runDevspecToolInput`, Stop `handleMirrorTurn`) and `streamTurnTrailIfChanged` itself
 * against a real transcript on disk, and guard what reading the code would not show:
 * - a post to the room does not end the stream, and no step is sent twice or lost;
 * - each update carries only steps DevSpec has not acknowledged, under stable seqs;
 * - an unchanged transcript is not read again, an earlier turn is never read, and an
 *   earlier turn's truncated step never opens the full transcript;
 * - check, notice and automation turns stream in a room, and nothing is sent outside one;
 * - Stop sends what is left before the turn is closed;
 * - whatever cannot be delivered is logged with its reason.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { runDevspecToolInput } from './devspec-tool-input.mjs'
import {
  handleMirrorTurn,
  readTurnTrailState,
  recordTurnWake,
  streamTurnTrailIfChanged,
  TRAIL_UPDATE_MIN_INTERVAL_MS,
  turnMarkerPath,
  writeTurnMarker,
} from './mirror-turn.mjs'
import { runPostToolDispatch } from './post-tool-dispatch.mjs'
import { writeLocalBond, writeStateFile } from './remote-control-state.mjs'
import { findTurnStartOffset, loadFullStepsFromEnd, readTurnRegion } from './transcript-region.mjs'

const CONN_ID = '69b72464-0000-4000-8000-000000000001'
const SESS_ID = '69b72464-0000-4000-8000-000000000002'
const CONV_ID = '69b72464-0000-4000-8000-000000000003'
const TASK_ID = '69b72464-0000-4000-8000-000000000004'

const homes = []
afterEach(() => {
  while (homes.length) fs.rmSync(homes.pop(), { recursive: true, force: true })
})

function fixture({ sessionId = SESS_ID } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-turn-trail-'))
  homes.push(home)
  const rcDir = path.join(home, '.devspec', 'remote-control')
  const connDir = path.join(rcDir, 'connections')
  fs.mkdirSync(connDir, { recursive: true })
  const transcriptPath = path.join(home, 'logs', 'transcript.jsonl')
  fs.mkdirSync(path.dirname(transcriptPath), { recursive: true })
  fs.writeFileSync(transcriptPath, '')
  const state = {
    connection_id: CONN_ID,
    session_id: sessionId,
    local_id: CONV_ID,
    agent_name: 'Antigravity',
    enabled: true,
    token: 'dvs_test_turn_trail_tok',
    mcp_url: 'https://api.devspec.ai/api/mcp',
    transcript_path: transcriptPath,
  }
  writeStateFile(state, connDir)
  writeLocalBond(CONV_ID, { connection_id: CONN_ID }, rcDir)
  return { home, rcDir, connDir, transcriptPath, state }
}

function appendSteps(fx, ...steps) {
  fs.appendFileSync(fx.transcriptPath, steps.map((step) => JSON.stringify(step)).join('\n') + '\n')
}

function toolStep(stepIndex, atMs, toolCalls, extra = {}) {
  return {
    step_index: stepIndex,
    type: 'PLANNER_RESPONSE',
    created_at: new Date(atMs).toISOString(),
    tool_calls: toolCalls,
    ...extra,
  }
}

const read = (file) => ({ name: 'default_api:read_file', args: { Path: file, toolAction: `Reading ${file}` } })
const shell = (command) => ({ name: 'default_api:run_command', args: { CommandLine: command } })
const post = (args) => ({
  name: 'default_api:call_mcp_tool',
  args: { ServerName: 'devspec', ToolName: 'post_session_message', Arguments: JSON.stringify(args) },
})

/** Records every DevSpec call, answering each with `answer(req)` (ok by default). */
function recorder(answer = () => ({ ok: true })) {
  const calls = []
  const call = async (req) => {
    calls.push(req)
    return answer(req)
  }
  return { calls, call, trailPosts: () => calls.filter((c) => c.name === 'post_session_message' && c.arguments.phase === 'trail') }
}

/** The next update comes later than the live stream's interval, as it does in real use. */
function letTrailIntervalPass(fx) {
  const file = path.join(fx.connDir, `${CONN_ID}.trail-state.json`)
  const record = JSON.parse(fs.readFileSync(file, 'utf8'))
  fs.writeFileSync(file, JSON.stringify({ ...record, lastAttemptAt: record.lastAttemptAt - 60_000 }))
}

const postToolUse = (fx, rec, toolCall) =>
  runPostToolDispatch(
    JSON.stringify({ conversationId: CONV_ID, transcriptPath: fx.transcriptPath, tool_name: toolCall.name, tool_input: toolCall.args }),
    { env: {}, home: fx.home, call: rec.call },
  )

const preToolUse = (fx, rec, toolCall, log = () => {}) =>
  runDevspecToolInput(
    JSON.stringify({ conversationId: CONV_ID, transcriptPath: fx.transcriptPath, tool_name: 'call_mcp_tool', tool_input: toolCall.args }),
    { env: {}, home: fx.home, call: rec.call, log },
  )

const stop = (fx, rec) =>
  handleMirrorTurn('stop', JSON.stringify({ conversationId: CONV_ID, transcriptPath: fx.transcriptPath }), {
    env: {},
    connectionsDir: fx.connDir,
    legacyPath: path.join(fx.home, 'legacy.json'),
    call: rec.call,
  })

/** Counts reads of `file` through the shared `fs` module the hooks use. */
function watchReads(file) {
  const target = path.resolve(file)
  const fds = new Set()
  const seen = { opens: 0, bytes: 0 }
  const { openSync, readSync, readFileSync } = fs
  fs.openSync = function (p, ...rest) {
    const fd = openSync.call(fs, p, ...rest)
    if (typeof p === 'string' && path.resolve(p) === target) {
      seen.opens += 1
      fds.add(fd)
    }
    return fd
  }
  fs.readSync = function (fd, ...rest) {
    const n = readSync.call(fs, fd, ...rest)
    if (fds.has(fd)) seen.bytes += n
    return n
  }
  fs.readFileSync = function (p, ...rest) {
    if (typeof p === 'string' && path.resolve(p) === target) seen.opens += 1
    return readFileSync.call(fs, p, ...rest)
  }
  seen.restore = () => {
    fs.openSync = openSync
    fs.readSync = readSync
    fs.readFileSync = readFileSync
  }
  return seen
}

describe('every step of a turn reaches Activity once, as it happens (item 69b72464)', () => {
  it('keeps every step of a turn that posts progress, runs more commands, then posts its answer, each sent once', async () => {
    const fx = fixture()
    const t0 = Date.now() - 60_000
    writeTurnMarker(CONN_ID, { startedAt: t0, remoteTurn: true, otherWake: true }, fx.connDir)
    const rec = recorder()

    appendSteps(fx, toolStep(1, t0 + 1_000, [read('/repo/src/app.ts')]))
    await postToolUse(fx, rec, read('/repo/src/app.ts'))

    // A progress post: PreToolUse flushes (nothing new), the post carries no steps, and
    // PostToolUse marks it as the turn's reply as before.
    const progress = post({ message: 'Tests pass, pushing now.' })
    appendSteps(fx, toolStep(2, t0 + 2_000, [progress]))
    const progressOut = await preToolUse(fx, rec, progress)
    assert.equal('trail_events' in JSON.parse(progressOut.overwrite.Arguments), false)
    await postToolUse(fx, rec, progress)

    // The work after the progress post still streams.
    letTrailIntervalPass(fx)
    appendSteps(fx, toolStep(3, t0 + 3_000, [shell('git push origin fix/branch')]))
    await postToolUse(fx, rec, shell('git push origin fix/branch'))
    // A quick next step is held back by the interval, not lost...
    appendSteps(fx, toolStep(4, t0 + 4_000, [shell('gh pr create --fill')]))
    await postToolUse(fx, rec, shell('gh pr create --fill'))

    // ...and goes with the update just before the answer.
    const answer = post({ message: 'Opened the pull request.', complete_turn: true })
    appendSteps(fx, toolStep(5, t0 + 5_000, [answer]))
    const answerOut = await preToolUse(fx, rec, answer)
    assert.equal('trail_events' in JSON.parse(answerOut.overwrite.Arguments), false, 'the answer carries no steps')
    await postToolUse(fx, rec, answer)
    await stop(fx, rec)

    const updates = rec.trailPosts().map((c) => c.arguments.trail_events.map((e) => [e.seq, e.name, e.args]))
    assert.deepEqual(updates, [
      [[1, 'read', '/repo/src/app.ts']],
      [[2, 'bash', 'git push']],
      [[3, 'bash', 'gh pr create']],
    ])
    assert.equal(
      rec.calls.filter((c) => c.name === 'post_session_message' && c.arguments.phase !== 'trail').length,
      0,
      'the hooks post no reply of their own: the agent answered',
    )
  })

  it('resends a step whose content changed under the seq it was first given, and nothing else', async () => {
    const fx = fixture()
    const t0 = Date.now() - 60_000
    writeTurnMarker(CONN_ID, { startedAt: t0, remoteTurn: true }, fx.connDir)
    const rec = recorder()
    const createTask = {
      name: 'default_api:call_mcp_tool',
      args: { ServerName: 'devspec', ToolName: 'create_task', Arguments: JSON.stringify({ title: 'Stream every step' }) },
    }
    appendSteps(fx, toolStep(1, t0 + 1_000, [read('/repo/a.ts')]), toolStep(2, t0 + 2_000, [createTask]))
    await streamTurnTrailIfChanged(fx.state, { connectionsDir: fx.connDir, home: fx.home, call: rec.call, now: t0 + 10_000 })
    const [first] = rec.trailPosts()
    assert.deepEqual(first.arguments.trail_events.map((e) => [e.seq, e.kind, e.id ?? null]), [
      [1, 'tool', null],
      [2, 'domain', null],
    ])

    // The tool's result names the record it created: that step changes, the first does not.
    appendSteps(fx, {
      step_index: 3,
      type: 'GENERIC',
      created_at: new Date(t0 + 3_000).toISOString(),
      content: JSON.stringify({ outcome: 'committed', id: TASK_ID, title: 'Stream every step' }),
    })
    await streamTurnTrailIfChanged(fx.state, { connectionsDir: fx.connDir, home: fx.home, call: rec.call, now: t0 + 20_000 })
    const second = rec.trailPosts()[1]
    assert.deepEqual(second.arguments.trail_events.map((e) => [e.seq, e.kind, e.id]), [[2, 'domain', TASK_ID]])
  })

  it('does not read an unchanged transcript again, and reads only the current turn of a changed one', async () => {
    const fx = fixture()
    const t0 = Date.now() - 60_000
    // An earlier turn: a long step (a big tool output) well over a megabyte, then its last step.
    appendSteps(
      fx,
      { step_index: 0, type: 'GENERIC', created_at: new Date(t0 - 30_000).toISOString(), content: 'x'.repeat(2 * 1024 * 1024) },
      { step_index: 1, type: 'PLANNER_RESPONSE', created_at: new Date(t0 - 20_000).toISOString(), content: 'Done.' },
    )
    writeTurnMarker(CONN_ID, { startedAt: t0, remoteTurn: true }, fx.connDir)
    appendSteps(fx, toolStep(2, t0 + 1_000, [read('/repo/a.ts')]))
    const rec = recorder()
    const turnBytes = fs.statSync(fx.transcriptPath).size

    let reads = watchReads(fx.transcriptPath)
    try {
      await streamTurnTrailIfChanged(fx.state, { connectionsDir: fx.connDir, home: fx.home, call: rec.call, now: t0 + 10_000 })
    } finally {
      reads.restore()
    }
    assert.equal(rec.trailPosts().length, 1)
    assert.ok(reads.bytes < 1024 * 1024, `the earlier turn is not read (${reads.bytes} of ${turnBytes} bytes)`)

    reads = watchReads(fx.transcriptPath)
    let unchanged
    try {
      unchanged = await streamTurnTrailIfChanged(fx.state, { connectionsDir: fx.connDir, home: fx.home, call: rec.call, now: t0 + 20_000 })
    } finally {
      reads.restore()
    }
    assert.equal(unchanged.reason, 'unchanged')
    assert.equal(reads.opens, 0, 'an unchanged transcript is not opened')
    assert.equal(rec.trailPosts().length, 1)

    appendSteps(fx, toolStep(3, t0 + 2_000, [read('/repo/b.ts')]))
    reads = watchReads(fx.transcriptPath)
    try {
      await streamTurnTrailIfChanged(fx.state, { connectionsDir: fx.connDir, home: fx.home, call: rec.call, now: t0 + 30_000 })
    } finally {
      reads.restore()
    }
    assert.ok(reads.bytes < 1024 * 1024, 'the turn start is remembered: no walk back through the earlier turn')
    assert.deepEqual(rec.trailPosts()[1].arguments.trail_events.map((e) => [e.seq, e.args]), [[2, '/repo/b.ts']])
  })

  it("never opens the full transcript for an earlier turn's truncated step, and reads it back only as far as this turn's", async () => {
    const fx = fixture()
    const fullPath = path.join(path.dirname(fx.transcriptPath), 'transcript_full.jsonl')
    const t0 = Date.now() - 60_000
    const earlierTruncated = toolStep(1, t0 - 30_000, [read('/repo/old.ts')], { truncated_fields: ['tool_calls'] })
    appendSteps(fx, earlierTruncated)
    fs.writeFileSync(
      fullPath,
      JSON.stringify({ ...earlierTruncated, truncated_fields: [], padding: 'y'.repeat(2 * 1024 * 1024) }) + '\n',
    )
    writeTurnMarker(CONN_ID, { startedAt: t0, remoteTurn: true }, fx.connDir)
    appendSteps(fx, toolStep(2, t0 + 1_000, [read('/repo/a.ts')]))
    const rec = recorder()

    let reads = watchReads(fullPath)
    try {
      await streamTurnTrailIfChanged(fx.state, { connectionsDir: fx.connDir, home: fx.home, call: rec.call, now: t0 + 10_000 })
    } finally {
      reads.restore()
    }
    assert.equal(reads.opens, 0, "an earlier turn's truncated step never opens the full transcript")

    // This turn's own truncated step is read whole from the full transcript, from its end.
    const fullStep = toolStep(3, t0 + 2_000, [read('/repo/whole-path-from-full.ts')])
    appendSteps(fx, { ...fullStep, tool_calls: [{ name: 'default_api:read_file', args: {} }], truncated_fields: ['tool_calls'] })
    fs.appendFileSync(fullPath, JSON.stringify(toolStep(2, t0 + 1_000, [read('/repo/a.ts')])) + '\n' + JSON.stringify(fullStep) + '\n')
    reads = watchReads(fullPath)
    try {
      await streamTurnTrailIfChanged(fx.state, { connectionsDir: fx.connDir, home: fx.home, call: rec.call, now: t0 + 20_000 })
    } finally {
      reads.restore()
    }
    assert.equal(reads.opens, 1)
    assert.ok(reads.bytes < 1024 * 1024, `only this turn's part of the full transcript is read (${reads.bytes} bytes)`)
    assert.deepEqual(rec.trailPosts()[1].arguments.trail_events.map((e) => [e.seq, e.args]), [[2, '/repo/whole-path-from-full.ts']])
  })

  it('streams a check-job turn in a room, and sends nothing for one outside a room (no log line either)', async () => {
    for (const sessionId of [SESS_ID, null]) {
      const fx = fixture({ sessionId })
      recordTurnWake(CONN_ID, { type: 'check_job', check_job_id: TASK_ID }, fx.connDir)
      const t0 = Date.now()
      appendSteps(fx, toolStep(1, t0 + 1_000, [read('/repo/spec.md')]))
      const rec = recorder()
      const logged = []
      const res = await streamTurnTrailIfChanged(fx.state, {
        connectionsDir: fx.connDir,
        home: fx.home,
        call: rec.call,
        now: t0 + 10_000,
        log: (line) => logged.push(line),
      })
      if (sessionId) {
        assert.equal(res.streamed, true)
        assert.equal(rec.trailPosts()[0].arguments.session_id, SESS_ID)
        assert.deepEqual(rec.trailPosts()[0].arguments.trail_events.map((e) => e.args), ['/repo/spec.md'])
      } else {
        assert.equal(res.reason, 'not_in_room')
        assert.equal(rec.calls.length, 0)
        assert.deepEqual(logged, [])
      }
    }
  })

  it('sends the steps left at Stop before the turn closes: before the fallback reply, the idle beat and the completion, with the turn still open', async () => {
    const fx = fixture()
    const t0 = Date.now() - 60_000
    writeTurnMarker(CONN_ID, { startedAt: t0, remoteTurn: true, otherWake: true }, fx.connDir)
    appendSteps(fx, toolStep(1, t0 + 1_000, [read('/repo/a.ts')]))
    const markerAtTrail = []
    const rec = recorder((req) => {
      if (req.arguments?.phase === 'trail') markerAtTrail.push(fs.existsSync(turnMarkerPath(CONN_ID, fx.connDir)))
      return { ok: true }
    })
    await streamTurnTrailIfChanged(fx.state, { connectionsDir: fx.connDir, home: fx.home, call: rec.call })
    // The last step is held back by the interval, and the turn ends.
    appendSteps(fx, toolStep(2, t0 + 2_000, [read('/repo/b.ts')]))
    const held = await streamTurnTrailIfChanged(fx.state, { connectionsDir: fx.connDir, home: fx.home, call: rec.call })
    assert.equal(held.reason, 'throttled')
    appendSteps(fx, { step_index: 3, type: 'PLANNER_RESPONSE', created_at: new Date(t0 + 3_000).toISOString(), content: 'Both files read.' })

    rec.calls.length = 0
    markerAtTrail.length = 0
    await stop(fx, rec)
    const order = rec.calls.map((c) => (c.name === 'post_session_message' ? `post:${c.arguments.phase ?? 'answer'}` : c.name))
    assert.deepEqual(order.slice(0, 2), ['post:trail', 'post:answer'])
    assert.ok(order.indexOf('report_complete') > 1, `completion comes last (${order.join(', ')})`)
    assert.deepEqual(rec.calls[0].arguments.trail_events.map((e) => [e.seq, e.args]), [[2, '/repo/b.ts']])
    assert.deepEqual(markerAtTrail, [true], 'the turn is still open when its last steps are sent')
    assert.equal(rec.calls[1].arguments.message, 'Both files read.')
    assert.equal(fs.existsSync(turnMarkerPath(CONN_ID, fx.connDir)), false, 'then the turn is closed')
  })

  it('logs steps it cannot deliver with the reason, once per refusal on the live stream, and every time at a flush', async () => {
    const fx = fixture()
    const t0 = Date.now() - 60_000
    writeTurnMarker(CONN_ID, { startedAt: t0, remoteTurn: true, otherWake: true }, fx.connDir)
    appendSteps(fx, toolStep(1, t0 + 1_000, [read('/repo/a.ts')]))
    const refusal = { error: 'Attempt already closed', reason: 'attempt_closed', retryable: false }
    const rec = recorder(() => ({ isError: true, structuredContent: refusal }))
    const logged = []
    const log = (line) => logged.push(line)
    const parse = (line) => JSON.parse(line.replace(/^\[devspec-trail\] /, ''))

    const first = await streamTurnTrailIfChanged(fx.state, { connectionsDir: fx.connDir, home: fx.home, call: rec.call, now: t0 + 10_000, log })
    assert.equal(first.reason, 'server_refused')
    assert.equal(logged.length, 1)
    assert.deepEqual(parse(logged[0]), { reason: 'server_refused', undelivered: 1, refusal })

    // The same refusal on the next update is not logged again; the step stays pending.
    appendSteps(fx, toolStep(2, t0 + 2_000, [read('/repo/b.ts')]))
    await streamTurnTrailIfChanged(fx.state, { connectionsDir: fx.connDir, home: fx.home, call: rec.call, now: t0 + 20_000, log })
    assert.equal(rec.trailPosts()[1].arguments.trail_events.length, 2, 'the refused step is retried with the new one')
    assert.equal(logged.length, 1)
    assert.equal(readTurnTrailState(CONN_ID, fx.connDir, t0).pending.length, 2)

    // Stop's flush logs what is still undelivered, every time.
    const stopLogged = []
    const origWrite = process.stderr.write
    process.stderr.write = (chunk) => {
      stopLogged.push(String(chunk))
      return true
    }
    try {
      await stop(fx, rec)
    } finally {
      process.stderr.write = origWrite
    }
    const stopLine = stopLogged.find((line) => line.startsWith('[devspec-trail] '))
    assert.ok(stopLine, 'Stop logs the steps it could not deliver')
    assert.deepEqual(parse(stopLine), { reason: 'stop_flush_failed', undelivered: 2, flush: 'server_refused', refusal })
    assert.equal(stopLine.includes('dvs_test_turn_trail_tok'), false, 'the token never reaches the log')
  })

  it('logs a room turn whose transcript cannot be found, once', async () => {
    const fx = fixture()
    fs.rmSync(fx.transcriptPath)
    writeTurnMarker(CONN_ID, { startedAt: Date.now() - 60_000, remoteTurn: true }, fx.connDir)
    const logged = []
    const rec = recorder()
    for (const offset of [0, 10_000]) {
      const res = await streamTurnTrailIfChanged(fx.state, {
        connectionsDir: fx.connDir,
        home: fx.home,
        call: rec.call,
        now: Date.now() + offset,
        log: (line) => logged.push(line),
      })
      assert.equal(res.reason, 'no_transcript')
    }
    assert.equal(logged.length, 1)
    assert.match(logged[0], /"reason":"no_transcript"/)
    assert.equal(rec.calls.length, 0)
  })

  it('holds the live stream to TRAIL_UPDATE_MIN_INTERVAL_MS between attempts, and never holds back a flush', async () => {
    const fx = fixture()
    const t0 = Date.now() - 60_000
    writeTurnMarker(CONN_ID, { startedAt: t0, remoteTurn: true }, fx.connDir)
    appendSteps(fx, toolStep(1, t0 + 1_000, [read('/repo/a.ts')]))
    const rec = recorder()
    const at = t0 + 10_000
    await streamTurnTrailIfChanged(fx.state, { connectionsDir: fx.connDir, home: fx.home, call: rec.call, now: at })
    appendSteps(fx, toolStep(2, t0 + 2_000, [read('/repo/b.ts')]))
    const soon = await streamTurnTrailIfChanged(fx.state, { connectionsDir: fx.connDir, home: fx.home, call: rec.call, now: at + TRAIL_UPDATE_MIN_INTERVAL_MS - 1 })
    assert.equal(soon.reason, 'throttled')
    const flushed = await streamTurnTrailIfChanged(fx.state, { connectionsDir: fx.connDir, home: fx.home, call: rec.call, now: at + 1, flush: true })
    assert.equal(flushed.streamed, true)
    assert.deepEqual(rec.trailPosts().map((c) => c.arguments.trail_events.map((e) => e.seq)), [[1], [2]])
  })
})

describe('transcript-region.mjs', () => {
  function writeLines(file, steps) {
    fs.writeFileSync(file, steps.map((s) => JSON.stringify(s)).join('\n') + '\n')
  }

  it('finds where a turn starts by walking back to the first older step, across reads and through lines with no timestamp', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-region-'))
    homes.push(dir)
    const file = path.join(dir, 'transcript.jsonl')
    const t0 = Date.parse('2026-11-29T10:00:00.000Z')
    const older = { step_index: 1, type: 'GENERIC', created_at: new Date(t0 - 1).toISOString(), content: 'z'.repeat(600 * 1024) }
    const noTime = { step_index: 2, type: 'GENERIC', content: 'no timestamp' }
    const inTurn = { step_index: 3, type: 'PLANNER_RESPONSE', created_at: new Date(t0).toISOString(), content: 'w'.repeat(400 * 1024) }
    writeLines(file, [older, noTime, inTurn])
    const start = findTurnStartOffset(file, t0)
    assert.equal(start, Buffer.byteLength(JSON.stringify(older)) + 1, 'the turn starts right after the older step')
    assert.equal(findTurnStartOffset(file, t0 - 10_000), 0, 'no older step: the whole file')
    assert.equal(findTurnStartOffset(file, t0 + 1), fs.statSync(file).size, 'nothing yet: the end of the file')

    const region = readTurnRegion(file, t0)
    assert.equal(region.start, start)
    assert.equal(region.text.split('\n').filter(Boolean).length, 2)
    // A file rewritten under the cached start is found again, never read from a stale offset.
    writeLines(file, [inTurn])
    assert.equal(readTurnRegion(file, t0, { cached: { start: region.start, head: region.head } }).start, 0)
  })

  it('looks up truncated steps from the end of the full transcript and stops below the oldest asked for', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-region-full-'))
    homes.push(dir)
    const file = path.join(dir, 'transcript_full.jsonl')
    writeLines(file, [1, 2, 3, 4, 5].map((i) => ({ step_index: i, type: 'PLANNER_RESPONSE', tool_calls: [{ name: `t${i}` }] })))
    const found = loadFullStepsFromEnd(file, new Set([4, 2]))
    assert.deepEqual([...found.keys()].sort(), [2, 4])
    assert.equal(found.get(4).tool_calls[0].name, 't4')
    assert.equal(loadFullStepsFromEnd(file, new Set([9])).size, 0, 'a step not there is absent, not an error')
    assert.equal(loadFullStepsFromEnd(path.join(dir, 'missing.jsonl'), new Set([1])).size, 0)
  })
})
