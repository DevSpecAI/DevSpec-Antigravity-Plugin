#!/usr/bin/env node
/**
 * A reply to a DevSpec notice reaches the room as a notice reply, never as a late
 * answer to an earlier command (item fdc96b30; server item 8885423d).
 *
 * These run the real hooks over a real connection directory:
 * - the wake hands the model the exact ids and call;
 * - the listener, the wait script and PreInvocation record what woke the turn;
 * - PreToolUse stamps the turn's notices only when every wake of the turn was a
 *   notice, turns a string-shaped `system_notice_ids` into an array, and never
 *   gives a notice reply a trail or local-turn flags;
 * - a notice reply never counts as the reply to a command, so Stop still answers it;
 * - Stop ends a notice-only turn quietly when the model did not post (never scraping
 *   local terminal notes into the room), and streams no trail during it.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { buildWakeDeliveryMessage } from './devspec-remote-listen.mjs'
import { buildCanonicalSystemNoticeEvents } from './devspec-remote-wait.mjs'
import { prepareDevspecToolInput } from './devspec-tool-input.mjs'
import {
  currentTurnNoticeIds,
  explicitReplyMarkerPath,
  handleMirrorTurn,
  readTurnMarker,
  recordOwnedLaunch,
  recordTurnWake,
  streamTurnTrailIfChanged,
  writeTurnMarker,
} from './mirror-turn.mjs'
import { normalizeNoticeIds } from './notice-reply.mjs'
import { runPostToolDispatch } from './post-tool-dispatch.mjs'
import { writeLocalBond, writeStateFile } from './remote-control-state.mjs'
import { appendRequestEvent } from './requests.mjs'

const CONN_ID = '11111111-2222-4333-8444-555555555555'
const PROJ_ID = '24c4abaa-2cb9-496a-8492-cf1f1aa1090b'
const SESS_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const CONV_ID = 'ca2d5a24-57ea-4252-90d0-82d4dd2504d1'
const NOTICE_A = 'f7d6a637-bb5a-4bcc-98ee-354e5f309a6b'
const NOTICE_B = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
const REQ = 'f1111111-1111-4111-8111-111111111111'
const PROV = 'c1111111-1111-4111-8111-111111111111'
const MSG = 'd1111111-1111-4111-8111-111111111111'
const USER = 'a1111111-1111-4111-8111-111111111111'

function serverNotice(noticeId, summary) {
  return {
    version: 1,
    kind: 'server_notice',
    notice_id: noticeId,
    topic: 'intent_ruling_outcome',
    notice_type: 'go_ahead',
    summary,
    prompt: 'Merge the work into the tracking branch, then tell the person it landed.',
    contract_uri: 'devspec://product/remote-ingress-contract',
    records: [],
    allowed_outcomes: ['merge_or_open_pr_to_tracking_branch', 'acknowledge_outcome'],
    allowed_tools: ['get_task', 'update_task'],
  }
}

function noticeEntry(...ids) {
  return {
    type: 'canonical_system_notices',
    connection_id: CONN_ID,
    session_id: SESS_ID,
    execute_notice_ids: ids,
    ingress: { envelope_id: '7b48f5da-53fb-4480-97da-6a95bb8d4131', system_notices: ids.map((id, i) => serverNotice(id, `Notice ${i + 1}`)) },
  }
}

const COMMAND_ENTRY = { type: 'canonical_commands', connection_id: CONN_ID, session_id: SESS_ID, execute_message_ids: [MSG] }

function fixture() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-notice-reply-'))
  const rcDir = path.join(home, '.devspec', 'remote-control')
  const connDir = path.join(rcDir, 'connections')
  fs.mkdirSync(connDir, { recursive: true })
  const transcriptPath = path.join(home, 'transcript.jsonl')
  writeStateFile(
    {
      connection_id: CONN_ID,
      session_id: SESS_ID,
      project_id: PROJ_ID,
      local_id: CONV_ID,
      agent_name: 'Antigravity',
      enabled: true,
      token: 'dvs_test_tok',
      mcp_url: 'https://api.devspec.ai/api/mcp',
      transcript_path: transcriptPath,
    },
    connDir,
  )
  writeLocalBond(CONV_ID, { connection_id: CONN_ID }, rcDir)
  // One step of work since the turn began, so an ordinary answer would carry a trail.
  fs.writeFileSync(
    transcriptPath,
    `${JSON.stringify({
      step_index: 2,
      type: 'PLANNER_RESPONSE',
      created_at: new Date(Date.now() + 1000).toISOString(),
      tool_calls: [{ name: 'view_file', args: { AbsolutePath: '"/tmp/a.md"', toolAction: '"Reading a.md"' } }],
    })}\n`,
  )
  return {
    home,
    connDir,
    transcriptPath,
    cleanup: () => fs.rmSync(home, { recursive: true, force: true }),
  }
}

/** A command being worked: delivered, opened as a request and current. */
function openCommand(fx) {
  appendRequestEvent(CONN_ID, { op: 'open', id: REQ, kind: 'command', message_id: MSG, provenance_ref: PROV, requested_by: USER }, { dir: fx.connDir })
  appendRequestEvent(CONN_ID, { op: 'current', ref: REQ }, { dir: fx.connDir })
  recordTurnWake(CONN_ID, COMMAND_ENTRY, fx.connDir)
}

/** PreToolUse on a post the way Antigravity's model makes it: call_mcp_tool, Arguments as a JSON string. */
function prePost(fx, args) {
  const res = prepareDevspecToolInput(
    {
      conversationId: CONV_ID,
      transcriptPath: fx.transcriptPath,
      tool_name: 'call_mcp_tool',
      tool_input: { ServerName: '"devspec"', ToolName: '"post_session_message"', Arguments: JSON.stringify(args) },
    },
    { home: fx.home, env: {} },
  )
  return res.overwrite ? JSON.parse(res.overwrite.Arguments) : args
}

const TURN_ONLY = ['work_trail', 'trail_events', 'local_turn', 'command_turn_unbound', 'command_turn_id', 'reply_to_message_id']

describe('the wake hands the model the exact ids and the call', () => {
  it('names each notice id in the call under it, and all of them for a batch', () => {
    const single = buildWakeDeliveryMessage(noticeEntry(NOTICE_A), { connectionId: CONN_ID })
    assert.ok(single.includes(`post_session_message({ message, system_notice_ids: ["${NOTICE_A}"] })`))
    assert.match(single, /complete_turn has no effect on it/)
    assert.match(single, /attached to no room, tell the person here in the terminal/)
    assert.match(single, /semantics\.notice_reply in devspec:\/\/product\/remote-ingress-contract/)

    const batch = buildWakeDeliveryMessage(noticeEntry(NOTICE_A, NOTICE_B), { connectionId: CONN_ID })
    assert.ok(batch.includes(`system_notice_ids: ["${NOTICE_A}","${NOTICE_B}"]`))

    const [event] = buildCanonicalSystemNoticeEvents(noticeEntry(NOTICE_A), { inboxFile: 'inbox' })
    assert.ok(event.content.includes(`system_notice_ids: ["${NOTICE_A}"]`), 'the wait script delivers the same line')
  })
})

describe('a turn woken only by notices', () => {
  it('stamps the turn notices on a plain post, with no trail, no local-turn flags and no reply marker', () => {
    const fx = fixture()
    try {
      recordTurnWake(CONN_ID, noticeEntry(NOTICE_A), fx.connDir)
      const sent = prePost(fx, { message: 'The work landed on staging.', complete_turn: true })
      assert.deepEqual(sent.system_notice_ids, [NOTICE_A])
      assert.equal(sent.connection_id, CONN_ID)
      for (const key of TURN_ONLY) assert.equal(sent[key], undefined, `${key} must not ride on a notice reply`)
      assert.equal(fs.existsSync(explicitReplyMarkerPath(CONN_ID, fx.connDir)), false)
      assert.equal(typeof readTurnMarker(CONN_ID, fx.connDir).noticeReplyAt, 'number')
    } finally {
      fx.cleanup()
    }
  })

  it('leaves a post aimed at a room message alone', () => {
    const fx = fixture()
    try {
      recordTurnWake(CONN_ID, noticeEntry(NOTICE_A), fx.connDir)
      const sent = prePost(fx, { message: 'Answering you.', reply_to_message_id: MSG })
      assert.equal(sent.system_notice_ids, undefined)
    } finally {
      fx.cleanup()
    }
  })

  it('records the notices from the wake step itself at PreInvocation', async () => {
    const fx = fixture()
    try {
      const wake = buildWakeDeliveryMessage(noticeEntry(NOTICE_A), { connectionId: CONN_ID })
      fs.appendFileSync(
        fx.transcriptPath,
        `${JSON.stringify({ step_index: 3, type: 'SYSTEM_MESSAGE', created_at: new Date().toISOString(), content: `<SYSTEM_MESSAGE>\n${wake}\n</SYSTEM_MESSAGE>` })}\n`,
      )
      await handleMirrorTurn('user_prompt', JSON.stringify({ conversationId: CONV_ID, transcriptPath: fx.transcriptPath }), {
        env: {},
        connectionsDir: fx.connDir,
        legacyPath: path.join(fx.home, 'legacy.json'),
        call: async () => ({ ok: true }),
      })
      assert.deepEqual(currentTurnNoticeIds(CONN_ID, { dir: fx.connDir }), [NOTICE_A])
    } finally {
      fx.cleanup()
    }
  })

  it('sends a standalone notice turn\'s steps to Activity while in a room (item 69b72464)', async () => {
    const fx = fixture()
    try {
      recordTurnWake(CONN_ID, noticeEntry(NOTICE_A), fx.connDir)
      fs.appendFileSync(
        fx.transcriptPath,
        `${JSON.stringify({
          step_index: 4,
          type: 'PLANNER_RESPONSE',
          created_at: new Date(Date.now() + 1000).toISOString(),
          thinking: 'Checking the held branch before replying.',
          tool_calls: [{ name: 'read_file', args: { Path: '/repo/src/index.ts' } }],
        })}\n`,
      )
      const calls = []
      const state = JSON.parse(fs.readFileSync(path.join(fx.connDir, `${CONN_ID}.json`), 'utf8'))
      const res = await streamTurnTrailIfChanged(state, {
        connectionsDir: fx.connDir,
        home: fx.home,
        call: async (c) => {
          calls.push(c)
          return { ok: true }
        },
      })
      assert.equal(res.streamed, true)
      assert.equal(calls.length, 1)
      assert.equal(calls[0].arguments.phase, 'trail')
      assert.equal(calls[0].arguments.session_id, SESS_ID)
      assert.equal('message' in calls[0].arguments, false, 'steps, never words in the room')
      assert.deepEqual(
        calls[0].arguments.trail_events.map((e) => [e.name, e.args]),
        [
          ['read', '/tmp/a.md'],
          ['read', '/repo/src/index.ts'],
        ],
      )
    } finally {
      fx.cleanup()
    }
  })

  it('ends quietly at Stop without scraping terminal text when the model posted nothing, and posts nothing extra when it replied', async () => {
    const fx = fixture()
    try {
      const stop = async () => {
        const calls = []
        await handleMirrorTurn('stop', JSON.stringify({ conversationId: CONV_ID, transcriptPath: fx.transcriptPath }), {
          env: {},
          connectionsDir: fx.connDir,
          legacyPath: path.join(fx.home, 'legacy.json'),
          call: async (c) => {
            calls.push(c)
            return { ok: true }
          },
        })
        return calls.filter((c) => c.name === 'post_session_message' && c.arguments?.phase !== 'trail')
      }
      fs.appendFileSync(
        fx.transcriptPath,
        `${JSON.stringify({ step_index: 4, type: 'PLANNER_RESPONSE', created_at: new Date(Date.now() + 2000).toISOString(), content: 'Settled quietly in place; finishing quietly per notice handling rules.' })}\n`,
      )
      recordTurnWake(CONN_ID, noticeEntry(NOTICE_A, NOTICE_B), fx.connDir)
      assert.deepEqual(await stop(), [], 'Stop never scrapes local terminal notes into the room on a notice turn')

      // Even if .turn was missing at Stop on a zero-tool-call notice wake, transcript inference keeps Stop quiet.
      const wake = buildWakeDeliveryMessage(noticeEntry(NOTICE_A), { connectionId: CONN_ID })
      fs.appendFileSync(
        fx.transcriptPath,
        [
          JSON.stringify({ step_index: 5, type: 'SYSTEM_MESSAGE', created_at: new Date(Date.now() + 3000).toISOString(), content: `<SYSTEM_MESSAGE>\n${wake}\n</SYSTEM_MESSAGE>` }),
          JSON.stringify({ step_index: 6, type: 'PLANNER_RESPONSE', created_at: new Date(Date.now() + 4000).toISOString(), content: 'Read the wake payload quietly; nothing needs a person.' }),
        ].join('\n') + '\n',
      )
      assert.deepEqual(await stop(), [], 'zero-tool notice turn without .turn marker still ends quietly without command fallback')

      recordTurnWake(CONN_ID, noticeEntry(NOTICE_A), fx.connDir)
      prePost(fx, { message: 'Merged.' })
      assert.deepEqual(await stop(), [], 'no second post after the model replied to the notice')
    } finally {
      fx.cleanup()
    }
  })

  it('restores a held parent turn at Stop without scraping terminal text when a mid-wait notice turn stays quiet', async () => {
    const fx = fixture()
    try {
      const parentStartedAt = Date.now() - 10_000
      openCommand(fx)
      writeTurnMarker(
        CONN_ID,
        { startedAt: parentStartedAt, held: true, remoteTurn: true, otherWake: true },
        fx.connDir,
      )
      recordOwnedLaunch(
        CONN_ID,
        { id: `${CONV_ID}/task-99`, kind: 'command' },
        { dir: fx.connDir, now: parentStartedAt },
      )

      // A notice wakes the agent while the parent command turn is held on background work.
      recordTurnWake(CONN_ID, noticeEntry(NOTICE_A), fx.connDir)
      const midMarker = readTurnMarker(CONN_ID, fx.connDir)
      assert.equal(midMarker.held, false)
      assert.equal(midMarker.heldParent?.otherWake, true)
      assert.deepEqual(midMarker.noticeIds, [NOTICE_A])

      fs.appendFileSync(
        fx.transcriptPath,
        `${JSON.stringify({ step_index: 4, type: 'PLANNER_RESPONSE', created_at: new Date(Date.now() + 2000).toISOString(), content: 'Settled during held parent wait; finishing quietly.' })}\n`,
      )
      const calls = []
      const stopRes = await handleMirrorTurn(
        'stop',
        JSON.stringify({ conversationId: CONV_ID, transcriptPath: fx.transcriptPath }),
        {
          env: {},
          connectionsDir: fx.connDir,
          legacyPath: path.join(fx.home, 'legacy.json'),
          call: async (c) => {
            calls.push(c)
            return { ok: true }
          },
        },
      )
      assert.equal(stopRes.held, true)
      assert.deepEqual(stopRes.outstanding, [`${CONV_ID}/task-99`])
      assert.deepEqual(
        calls.filter((c) => c.name === 'post_session_message'),
        [],
        'mid-wait notice turn must not scrape terminal text into the room on Stop',
      )
      const restored = readTurnMarker(CONN_ID, fx.connDir)
      assert.equal(restored.held, true)
      assert.equal(restored.heldParent, null)
      assert.equal(restored.otherWake, true)
      assert.deepEqual(restored.noticeIds, [])
    } finally {
      fx.cleanup()
    }
  })
})

describe('a notice that arrives while a command is being worked', () => {
  it('stamps nothing on the command answer, and the model passes the ids for a separate reply', () => {
    const fx = fixture()
    try {
      openCommand(fx)
      recordTurnWake(CONN_ID, noticeEntry(NOTICE_A), fx.connDir)
      assert.equal(currentTurnNoticeIds(CONN_ID, { dir: fx.connDir }), null)

      const answer = prePost(fx, { message: 'Done with your request.', complete_turn: true })
      assert.equal(answer.system_notice_ids, undefined, 'the command answer is never stamped')
      assert.equal(answer.work_trail, undefined, 'raw work_trail is omitted')
      assert.equal(answer.trail_events, undefined, 'the command answer carries no Activity: steps go as live updates')

      // A host whose cached schema predates system_notice_ids sent the array as a string.
      const reply = prePost(fx, { message: 'Heads up: a finding on your work.', system_notice_ids: `["${NOTICE_A}"]` })
      assert.deepEqual(reply.system_notice_ids, [NOTICE_A])
      for (const key of TURN_ONLY) assert.equal(reply[key], undefined, key)
    } finally {
      fx.cleanup()
    }
  })

  it('still answers the command at Stop after the model only replied to the notice', async () => {
    const fx = fixture()
    try {
      openCommand(fx)
      recordTurnWake(CONN_ID, noticeEntry(NOTICE_A), fx.connDir)
      const reply = { ServerName: '"devspec"', ToolName: '"post_session_message"', Arguments: JSON.stringify({ message: 'A finding.', system_notice_ids: [NOTICE_A] }) }
      prePost(fx, JSON.parse(reply.Arguments))
      await runPostToolDispatch(
        JSON.stringify({ conversationId: CONV_ID, tool_name: 'call_mcp_tool', tool_input: reply, tool_response: {} }),
        { env: {}, home: fx.home, call: async () => ({ ok: true }) },
      )
      assert.equal(fs.existsSync(explicitReplyMarkerPath(CONN_ID, fx.connDir)), false, 'a notice reply is not the turn reply')

      fs.appendFileSync(
        fx.transcriptPath,
        `${JSON.stringify({ step_index: 5, type: 'PLANNER_RESPONSE', created_at: new Date(Date.now() + 3000).toISOString(), content: 'Your request is done.' })}\n`,
      )
      const calls = []
      await handleMirrorTurn('stop', JSON.stringify({ conversationId: CONV_ID, transcriptPath: fx.transcriptPath }), {
        env: {},
        connectionsDir: fx.connDir,
        legacyPath: path.join(fx.home, 'legacy.json'),
        call: async (c) => {
          calls.push(c)
          return { ok: true }
        },
      })
      const post = calls.find((c) => c.name === 'post_session_message' && c.arguments.phase !== 'trail')
      assert.ok(post, 'the command still gets its answer')
      assert.equal(post.arguments.complete_turn, true)
      assert.equal(post.arguments.system_notice_ids, undefined)
      assert.equal(post.arguments.trail_events, undefined, 'the answer carries no Activity')
    } finally {
      fx.cleanup()
    }
  })

  it('a prompt typed at the terminal is never a notice-only turn, and a notice reply in it carries no local-turn flags', async () => {
    const fx = fixture()
    try {
      fs.appendFileSync(
        fx.transcriptPath,
        `${JSON.stringify({ step_index: 3, type: 'USER_INPUT', created_at: new Date().toISOString(), content: 'Tidy the README please' })}\n`,
      )
      await handleMirrorTurn('user_prompt', JSON.stringify({ conversationId: CONV_ID, transcriptPath: fx.transcriptPath }), {
        env: {},
        connectionsDir: fx.connDir,
        legacyPath: path.join(fx.home, 'legacy.json'),
        call: async () => ({ ok: true }),
      })
      recordTurnWake(CONN_ID, noticeEntry(NOTICE_A), fx.connDir)
      assert.equal(currentTurnNoticeIds(CONN_ID, { dir: fx.connDir }), null)
      assert.equal(prePost(fx, { message: 'README tidied.' }).local_turn, true, 'the typed turn answer keeps its flags')
      const reply = prePost(fx, { message: 'About that notice.', system_notice_ids: [NOTICE_A] })
      for (const key of TURN_ONLY) assert.equal(reply[key], undefined, key)
    } finally {
      fx.cleanup()
    }
  })
})

describe('normalizeNoticeIds changes shape only', () => {
  it('reads the string forms a stale host schema produces and leaves anything else for the server to refuse', () => {
    assert.deepEqual(normalizeNoticeIds(`["${NOTICE_A}","${NOTICE_B}"]`), [NOTICE_A, NOTICE_B])
    assert.deepEqual(normalizeNoticeIds(NOTICE_A), [NOTICE_A])
    assert.deepEqual(normalizeNoticeIds(`${NOTICE_A}, ${NOTICE_B}`), [NOTICE_A, NOTICE_B])
    assert.equal(normalizeNoticeIds('the last one'), 'the last one')
    assert.deepEqual(normalizeNoticeIds([NOTICE_A]), [NOTICE_A])
    assert.equal(normalizeNoticeIds(7), 7)
  })
})

// Item a868f41f: DevSpec labels every notice (system notice version 3), and the label,
// never this plugin, decides whether anything reaches the room.
function labelled(audience, ...ids) {
  const entry = noticeEntry(...ids)
  entry.ingress.system_notices = entry.ingress.system_notices.map((notice) => ({ ...notice, audience }))
  return entry
}

function mixedEntry(needsId, recordId) {
  const entry = noticeEntry(needsId, recordId)
  const [needs, record] = entry.ingress.system_notices
  entry.ingress.system_notices = [{ ...needs, audience: 'needs_person' }, { ...record, audience: 'for_the_record' }]
  return entry
}

/** What Stop says in the room. Its live Activity update (phase trail) carries steps, not speech. */
async function stopCalls(fx, hookInput = {}) {
  const calls = []
  await handleMirrorTurn('stop', JSON.stringify({ conversationId: CONV_ID, transcriptPath: fx.transcriptPath, ...hookInput }), {
    env: {},
    connectionsDir: fx.connDir,
    legacyPath: path.join(fx.home, 'legacy.json'),
    call: async (c) => {
      calls.push(c)
      return { ok: true }
    },
  })
  return calls.filter((c) => c.name === 'post_session_message' && c.arguments?.phase !== 'trail')
}

function lastWords(fx, content) {
  fs.appendFileSync(
    fx.transcriptPath,
    `${JSON.stringify({ step_index: 4, type: 'PLANNER_RESPONSE', created_at: new Date(Date.now() + 2000).toISOString(), content })}\n`,
  )
}

const TELL_PERSON_RESULT = {
  content: [
    { type: 'text', text: JSON.stringify({ outcome: 'committed', task: { id: NOTICE_B } }) },
    {
      type: 'text',
      text: JSON.stringify({
        tell_person: {
          why: 'changed_someone_elses_record',
          record: { type: 'task', id: NOTICE_B },
          owner: 'someone_else',
          instruction: 'This changed a record that is not the requester\'s own, so tell the person you are working for what you changed.',
        },
      }),
    },
  ],
}

async function postTool(fx, toolName, args, toolResponse) {
  await runPostToolDispatch(
    JSON.stringify({
      conversationId: CONV_ID,
      tool_name: 'call_mcp_tool',
      tool_input: { ServerName: '"devspec"', ToolName: `"${toolName}"`, Arguments: JSON.stringify(args) },
      tool_response: toolResponse,
    }),
    { env: {}, home: fx.home, call: async () => ({ ok: true }) },
  )
}

describe('DevSpec labels each notice, and only one that needs a person is answered (item a868f41f)', () => {
  it('hands the model the reply call only under a notice that needs a person', () => {
    const record = buildWakeDeliveryMessage(labelled('for_the_record', NOTICE_A), { connectionId: CONN_ID })
    assert.doesNotMatch(record, /post_session_message\(/)
    assert.match(record, /labels this notice for the record \(semantics\.notice_audience in devspec:\/\/product\/remote-ingress-contract\)/)
    assert.match(record, /This plugin posts no reply to it/)

    const needs = buildWakeDeliveryMessage(labelled('needs_person', NOTICE_A), { connectionId: CONN_ID })
    assert.ok(needs.includes(`system_notice_ids: ["${NOTICE_A}"]`))

    // A batch's one reply names only the notices that need a person.
    const mixed = buildWakeDeliveryMessage(mixedEntry(NOTICE_A, NOTICE_B), { connectionId: CONN_ID })
    assert.doesNotMatch(mixed, new RegExp(`post_session_message\\(\\{ message, system_notice_ids: \\[[^\\]]*${NOTICE_B}`), 'no reply call names the for-the-record notice')
    assert.ok(mixed.includes(`system_notice_ids: ["${NOTICE_A}"]`))

    // The wait script carries the label on each notice event, which PreInvocation reads.
    const [event] = buildCanonicalSystemNoticeEvents(labelled('for_the_record', NOTICE_A), { inboxFile: 'inbox' })
    assert.equal(event.audience, 'for_the_record')
    assert.doesNotMatch(event.content, /post_session_message\(/)
  })

  it('reads the label from the wake step itself at PreInvocation', async () => {
    const fx = fixture()
    try {
      const wake = buildWakeDeliveryMessage(mixedEntry(NOTICE_A, NOTICE_B), { connectionId: CONN_ID })
      fs.appendFileSync(
        fx.transcriptPath,
        `${JSON.stringify({ step_index: 3, type: 'SYSTEM_MESSAGE', created_at: new Date().toISOString(), content: `<SYSTEM_MESSAGE>\n${wake}\n</SYSTEM_MESSAGE>` })}\n`,
      )
      await handleMirrorTurn('user_prompt', JSON.stringify({ conversationId: CONV_ID, transcriptPath: fx.transcriptPath }), {
        env: {},
        connectionsDir: fx.connDir,
        legacyPath: path.join(fx.home, 'legacy.json'),
        call: async () => ({ ok: true }),
      })
      const marker = readTurnMarker(CONN_ID, fx.connDir)
      assert.deepEqual(marker.noticeIds, [NOTICE_A])
      assert.deepEqual(marker.recordNoticeIds, [NOTICE_B])
    } finally {
      fx.cleanup()
    }
  })

  it('ends a turn woken only by for-the-record notices with nothing said in the room, its steps going to Activity', async () => {
    const fx = fixture()
    try {
      recordTurnWake(CONN_ID, labelled('for_the_record', NOTICE_A, NOTICE_B), fx.connDir)
      assert.deepEqual(currentTurnNoticeIds(CONN_ID, { dir: fx.connDir }), [NOTICE_A, NOTICE_B])
      fs.appendFileSync(
        fx.transcriptPath,
        `${JSON.stringify({
          step_index: 5,
          type: 'PLANNER_RESPONSE',
          created_at: new Date(Date.now() + 1000).toISOString(),
          thinking: 'Linking the commit silently.',
          tool_calls: [{ name: 'run_command', args: { CommandLine: 'git log -1' } }],
        })}\n`,
      )
      const state = JSON.parse(fs.readFileSync(path.join(fx.connDir, `${CONN_ID}.json`), 'utf8'))
      const trailCalls = []
      const trail = await streamTurnTrailIfChanged(state, {
        connectionsDir: fx.connDir,
        home: fx.home,
        call: async (c) => {
          trailCalls.push(c)
          return { ok: true }
        },
      })
      assert.equal(trail.streamed, true)
      assert.equal(trailCalls.length, 1)
      assert.equal(trailCalls[0].arguments.phase, 'trail')
      assert.equal('message' in trailCalls[0].arguments, false)

      lastWords(fx, 'Linked the commit to the task.')
      assert.deepEqual(await stopCalls(fx), [], 'no reply, no answer')
    } finally {
      fx.cleanup()
    }
  })

  it('posts no error message for a routine turn that died on an error', async () => {
    const fx = fixture()
    try {
      recordTurnWake(CONN_ID, labelled('for_the_record', NOTICE_A), fx.connDir)
      assert.deepEqual(await stopCalls(fx, { terminationReason: 'ERROR', error: 'request failed: Forbidden' }), [])
      recordTurnWake(CONN_ID, { type: 'check_job', connection_id: CONN_ID }, fx.connDir)
      assert.deepEqual(await stopCalls(fx, { terminationReason: 'ERROR', error: 'request failed: Forbidden' }), [])
    } finally {
      fx.cleanup()
    }
  })

  it('stamps only the notices that need a person on an explicit post in a mixed batch, and stays quiet at Stop when the model does not post', async () => {
    const fx = fixture()
    try {
      recordTurnWake(CONN_ID, mixedEntry(NOTICE_A, NOTICE_B), fx.connDir)
      lastWords(fx, 'Settled the reversal in place; finishing quietly.')
      assert.deepEqual(await stopCalls(fx), [], 'Stop posts nothing when the model stayed quiet')

      recordTurnWake(CONN_ID, mixedEntry(NOTICE_A, NOTICE_B), fx.connDir)
      const sent = prePost(fx, { message: 'Your change clashes with the retry decision: keep it or change the decision?' })
      assert.deepEqual(sent.system_notice_ids, [NOTICE_A])
      for (const key of TURN_ONLY) assert.equal(sent[key], undefined, key)
      assert.deepEqual(await stopCalls(fx), [])
    } finally {
      fx.cleanup()
    }
  })

  it('stamps a stray post in a for-the-record turn so DevSpec refuses it, and treats the refusal as quiet', async () => {
    const fx = fixture()
    try {
      recordTurnWake(CONN_ID, labelled('for_the_record', NOTICE_A), fx.connDir)
      const sent = prePost(fx, { message: 'Noted the commit review.' })
      assert.deepEqual(sent.system_notice_ids, [NOTICE_A])
      // DevSpec refuses it (delivery.reason for_the_record): not the turn's reply, not
      // an error to surface, and nothing at Stop posts it another way.
      await postTool(fx, 'post_session_message', sent, {
        content: [{ type: 'text', text: JSON.stringify({ delivery: { status: 'rejected', reason: 'for_the_record', retryable: false }, error: 'Nothing was posted, and nothing needs to be.' }) }],
        isError: true,
      })
      assert.equal(fs.existsSync(explicitReplyMarkerPath(CONN_ID, fx.connDir)), false)
      lastWords(fx, 'Noted the commit review.')
      assert.deepEqual(await stopCalls(fx), [])
    } finally {
      fx.cleanup()
    }
  })

  it('tells the person when a write in a routine or notice turn changed someone else\'s record (tell_person)', async () => {
    const fx = fixture()
    try {
      // The post goes on DevSpec's speech lane, which needs the connection's capability
      // (tell-person.mjs, item e086163c).
      const statePath = path.join(fx.connDir, `${CONN_ID}.json`)
      writeStateFile({ ...JSON.parse(fs.readFileSync(statePath, 'utf8')), connection_capability: 'dvsc_notice_reply_test' }, fx.connDir)
      recordTurnWake(CONN_ID, labelled('for_the_record', NOTICE_A), fx.connDir)
      await postTool(fx, 'update_task', { task_id: NOTICE_B, lifecycle: 'dismissed' }, TELL_PERSON_RESULT)
      assert.equal(readTurnMarker(CONN_ID, fx.connDir).tellPerson, true)
      // The model did not post: Stop posts its last words, as an ordinary message.
      lastWords(fx, 'I closed Brandon\'s duplicate task, which repeated mine.')
      const [post, ...rest] = await stopCalls(fx)
      assert.equal(rest.length, 0)
      assert.equal(post.arguments.message, 'I closed Brandon\'s duplicate task, which repeated mine.')
      assert.equal(post.arguments.connection_id, CONN_ID)
      assert.equal(post.arguments.ingest_version, 2)
      assert.equal(typeof post.arguments.assistant_source_id, 'string')
      assert.equal(post.connectionCapability, 'dvsc_notice_reply_test')
      for (const key of [...TURN_ONLY, 'system_notice_ids', 'complete_turn']) assert.equal(post.arguments[key], undefined, key)

      // Same when the turn woke on a needs_person notice and a write carried tell_person.
      recordTurnWake(CONN_ID, labelled('needs_person', NOTICE_A), fx.connDir)
      await postTool(fx, 'update_task', { task_id: NOTICE_B, lifecycle: 'dismissed' }, TELL_PERSON_RESULT)
      const [noticePost, ...noticeRest] = await stopCalls(fx)
      assert.equal(noticeRest.length, 0)
      assert.equal(noticePost.arguments.message, 'I closed Brandon\'s duplicate task, which repeated mine.')
      for (const key of [...TURN_ONLY, 'system_notice_ids', 'complete_turn']) assert.equal(noticePost.arguments[key], undefined, key)
    } finally {
      fx.cleanup()
    }
  })

  it('leaves the model\'s own post to the person unstamped after tell_person, and adds nothing at Stop', async () => {
    const fx = fixture()
    try {
      recordTurnWake(CONN_ID, labelled('for_the_record', NOTICE_A), fx.connDir)
      await postTool(fx, 'update_task', { task_id: NOTICE_B, lifecycle: 'dismissed' }, TELL_PERSON_RESULT)
      const sent = prePost(fx, { message: 'I closed your duplicate task.' })
      assert.equal(sent.system_notice_ids, undefined, 'the ordinary message DevSpec asks for')
      await postTool(fx, 'post_session_message', sent, { content: [{ type: 'text', text: '{"delivery":{"status":"stored"}}' }] })
      lastWords(fx, 'I closed your duplicate task.')
      assert.deepEqual(await stopCalls(fx), [], 'told once, by the model')
    } finally {
      fx.cleanup()
    }
  })

  it('does not take a mention of tell_person in record text for the mark', async () => {
    const fx = fixture()
    try {
      recordTurnWake(CONN_ID, labelled('for_the_record', NOTICE_A), fx.connDir)
      await postTool(fx, 'get_task', { task_id: NOTICE_B }, {
        content: [{ type: 'text', text: JSON.stringify({ description: 'A write result may carry a "tell_person" block.' }) }],
      })
      assert.equal(readTurnMarker(CONN_ID, fx.connDir).tellPerson, undefined)
    } finally {
      fx.cleanup()
    }
  })

  it('reads a notice persisted before labels as needing a person, stamping an explicit post and staying quiet at Stop when the model does not post', async () => {
    const fx = fixture()
    try {
      recordTurnWake(CONN_ID, noticeEntry(NOTICE_A), fx.connDir)
      lastWords(fx, 'Merged.')
      assert.deepEqual(await stopCalls(fx), [])

      recordTurnWake(CONN_ID, noticeEntry(NOTICE_A), fx.connDir)
      const sent = prePost(fx, { message: 'Merged.' })
      assert.deepEqual(sent.system_notice_ids, [NOTICE_A])
      assert.deepEqual(await stopCalls(fx), [])
    } finally {
      fx.cleanup()
    }
  })
})
