#!/usr/bin/env node
/**
 * Unit tests for Item 2:
 * - Mechanical PreToolUse input stamping (`overwrite` for `connection_id`,
 *   `project_id`, `local_session_id`, `provenance_ref`, `request_ref`,
 *   `agent_name`, `plugin_version`)
 * - Multi-requester ambiguity denial (`decision: 'deny'`) on DevSpec writes
 *   and background launches (`run_command`, `invoke_subagent`, `schedule`)
 *   with instructions to run `devspec-serve-request.mjs`
 * - `devspec-serve-request.mjs` binding (`serveMain`)
 * - `room-unread.mjs` pre-post hold on `PreToolUse` and `injectSteps` awareness
 *   on `PreInvocation` / `PostInvocation`
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { prepareDevspecToolInput, runDevspecToolInput } from './devspec-tool-input.mjs'
import {
  TRAIL_FLUSH_TIMEOUT_MS,
  streamTurnTrailIfChanged,
  trailRefusalPath,
  trailStatePath,
  writeTurnMarker,
} from './mirror-turn.mjs'
import { serveMain } from './devspec-serve-request.mjs'
import { runPostInvocation } from './post-invocation.mjs'
import { runPreInvocation } from './pre-invocation.mjs'
import { writeLocalBond, writeStateFile } from './remote-control-state.mjs'
import { appendRequestEvent } from './requests.mjs'
import { readerOutput, transcriptPaths } from './room-unread.mjs'

const CONN_ID = '11111111-2222-4333-8444-555555555555'
const PROJ_ID = '24c4abaa-2cb9-496a-8492-cf1f1aa1090b'
const SESS_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const CONV_ID = 'ca2d5a24-57ea-4252-90d0-82d4dd2504d1'
const REQ_1 = 'f1111111-1111-4111-8111-111111111111'
const REQ_2 = 'f2222222-2222-4222-8222-222222222222'
const PROV_1 = 'c1111111-1111-4111-8111-111111111111'
const PROV_2 = 'c2222222-2222-4222-8222-222222222222'
const MSG_1 = 'd1111111-1111-4111-8111-111111111111'
const MSG_2 = 'd2222222-2222-4222-8222-222222222222'
const USER_1 = 'a1111111-1111-4111-8111-111111111111'
const USER_2 = 'b2222222-2222-4222-8222-222222222222'

function makeFixture() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'devspec-agy-item2-'))
  const rcDir = path.join(home, '.devspec', 'remote-control')
  const connDir = path.join(rcDir, 'connections')
  fs.mkdirSync(connDir, { recursive: true })
  writeStateFile(
    {
      connection_id: CONN_ID,
      session_id: SESS_ID,
      project_id: PROJ_ID,
      local_id: CONV_ID,
      agent_name: 'Antigravity',
      enabled: true,
    },
    connDir
  )
  writeLocalBond(CONV_ID, { connection_id: CONN_ID }, rcDir)
  return {
    home,
    rcDir,
    connDir,
    cleanup() {
      fs.rmSync(home, { recursive: true, force: true })
    },
  }
}

describe('PreToolUse mechanical input stamping (overwrite)', () => {
  it('stamps connection_id, project_id, local_session_id and request_ref when unambiguous, and the command only where no request can be named', () => {
    const fx = makeFixture()
    try {
      appendRequestEvent(
        CONN_ID,
        {
          op: 'open',
          id: REQ_1,
          kind: 'command',
          message_id: MSG_1,
          provenance_ref: PROV_1,
          requested_by: USER_1,
        },
        { dir: fx.connDir }
      )
      appendRequestEvent(CONN_ID, { op: 'current', ref: REQ_1 }, { dir: fx.connDir })

      const res = prepareDevspecToolInput(
        {
          conversationId: CONV_ID,
          tool_name: 'mcp_devspec_update_task',
          tool_input: {
            task_id: '98788aaf-9ce0-4299-a91c-ef4507bd2df0',
            status: 'in_progress',
          },
        },
        { home: fx.home, env: {} }
      )

      assert.equal(res.decision, 'allow')
      assert.ok(res.overwrite, 'returns overwrite object')
      assert.equal(res.overwrite.connection_id, CONN_ID)
      assert.equal(res.overwrite.project_id, PROJ_ID)
      assert.equal(res.overwrite.local_session_id, CONV_ID)
      assert.equal(res.overwrite.request_ref, REQ_1)
      // The request names who asked; the command is never sent beside it.
      assert.equal(res.overwrite.provenance_ref, undefined)

      // Also stamps connection_id when session_id is passed on create_task / update_task
      // so request_ref never arrives without the connection_id that carries it.
      const createWithSession = prepareDevspecToolInput(
        {
          conversationId: CONV_ID,
          tool_name: 'mcp_devspec_create_task',
          tool_input: {
            title: 'Task from session',
            intent: 'Track session work',
            session_id: SESS_ID,
          },
        },
        { home: fx.home, env: {} }
      )
      assert.equal(createWithSession.decision, 'allow')
      assert.equal(createWithSession.overwrite.connection_id, CONN_ID)
      assert.equal(createWithSession.overwrite.session_id, SESS_ID)
      assert.equal(createWithSession.overwrite.request_ref, REQ_1)
      assert.equal(createWithSession.overwrite.provenance_ref, undefined)

      // Claiming a task takes the command and no request, so it still carries it.
      const claim = prepareDevspecToolInput(
        {
          conversationId: CONV_ID,
          tool_name: 'mcp_devspec_claim_work_item',
          tool_input: { task_id: '98788aaf-9ce0-4299-a91c-ef4507bd2df0' },
        },
        { home: fx.home, env: {} }
      )
      assert.equal(claim.decision, 'allow')
      assert.equal(claim.overwrite.provenance_ref, PROV_1)
      assert.equal(claim.overwrite.request_ref, undefined)
    } finally {
      fx.cleanup()
    }
  })

  it('stamps agent_name="Antigravity" and plugin_version on register_connection and create_task', () => {
    const fx = makeFixture()
    try {
      const reg = prepareDevspecToolInput(
        {
          conversationId: CONV_ID,
          tool_name: 'mcp_devspec_register_connection',
          tool_input: {
            agent_name: 'WrongAgent',
            host_version: 'fake-host',
          },
        },
        { home: fx.home, env: {} }
      )
      assert.equal(reg.decision, 'allow')
      assert.equal(reg.overwrite.agent_name, 'Antigravity')
      assert.equal(reg.overwrite.local_id, CONV_ID)
      assert.equal(reg.overwrite.host_version, undefined)
      assert.ok(typeof reg.overwrite.plugin_version === 'string' && reg.overwrite.plugin_version.length > 0)
    } finally {
      fx.cleanup()
    }
  })

  it('unwraps call_mcp_tool for devspec, writes explicit-reply marker, and sends the reply with no Activity (no trail_events, no work_trail) on post_session_message', () => {
    const fx = makeFixture()
    try {
      const transcriptPath = path.join(fx.home, 'transcript.jsonl')
      fs.writeFileSync(
        path.join(fx.connDir, `${CONN_ID}.telemetry.json`),
        JSON.stringify({
          v: 1,
          conversation_id: CONV_ID,
          report: {
            v: 1,
            model: { provider: 'google', id: 'Gemini 4 Argon (High)' },
            thinkingLevel: 'high',
            supportedThinkingLevels: ['low', 'medium', 'high', 'max'],
            context: { tokens: 29010, window: 1048576, percent: 3.5 },
            turn: { input: 3001, output: 163, cacheRead: 25846, cacheWrite: 0, costUsd: 0, messages: 1 },
            session: { input: 20158, output: 696, cacheRead: 25846, cacheWrite: 0, costUsd: 0, turns: 1 },
            at: new Date().toISOString(),
          },
        }) + '\n',
      )
      fs.writeFileSync(
        transcriptPath,
        [
          JSON.stringify({
            step_index: 1,
            type: 'PLANNER_RESPONSE',
            created_at: '2026-10-14T22:00:02.000Z',
            thinking: 'Analyzing the room state before replying.',
            tool_calls: [
              {
                name: 'view_file',
                args: {
                  AbsolutePath: '"/tmp/room.json"',
                  toolAction: '"Reading room state"',
                  toolSummary: '"Read room state"',
                },
              },
            ],
          }),
        ].join('\n') + '\n',
      )

      const res = prepareDevspecToolInput(
        {
          conversationId: CONV_ID,
          transcriptPath,
          tool_name: 'call_mcp_tool',
          tool_input: {
            ServerName: 'devspec',
            ToolName: 'post_session_message',
            Arguments: {
              message: 'Completed the check.',
              model: { providerID: 'google', modelID: 'gemini-3.1-pro-preview' },
            },
          },
        },
        { home: fx.home, env: {} },
      )

      assert.equal(res.decision, 'allow')
      assert.ok(res.overwrite?.Arguments)
      assert.equal(res.overwrite.Arguments.connection_id, CONN_ID)
      assert.equal(res.overwrite.Arguments.agent_name, 'Antigravity')
      assert.deepEqual(res.overwrite.Arguments.model, {
        providerID: 'google',
        modelID: 'Gemini 4 Argon',
      })
      assert.deepEqual(res.overwrite.Arguments.agent_stats?.model, {
        provider: 'google',
        id: 'Gemini 4 Argon',
      })
      assert.equal('work_trail' in res.overwrite.Arguments, false)
      assert.equal('trail_events' in res.overwrite.Arguments, false, 'a reply carries no Activity')
      assert.equal(
        fs.existsSync(path.join(fx.connDir, `${CONN_ID}.explicit-reply`)),
        true,
      )
    } finally {
      fx.cleanup()
    }
  })

  it('strips trail_events and work_trail the model put on an explicit reply itself, and hands the turn to the pre-reply flush instead', () => {
    const fx = makeFixture()
    try {
      writeTurnMarker(CONN_ID, { startedAt: Date.parse('2026-11-28T10:00:00.000Z'), remoteTurn: true }, fx.connDir)
      const handed = []
      const transcriptPath = path.join(fx.home, 'transcript.jsonl')
      fs.writeFileSync(
        transcriptPath,
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          created_at: '2026-11-28T10:00:01.000Z',
          tool_calls: [{ name: 'view_file', args: { AbsolutePath: '/tmp/room.json', toolAction: 'Reading room state' } }],
        }) + '\n',
      )

      const res = prepareDevspecToolInput(
        {
          conversationId: CONV_ID,
          transcriptPath,
          tool_name: 'call_mcp_tool',
          tool_input: {
            ServerName: 'devspec',
            ToolName: 'post_session_message',
            Arguments: {
              message: 'Done.',
              complete_turn: true,
              work_trail: '✓ `read` — `/tmp/room.json` → Reading room state',
              trail_events: [{ seq: 1, kind: 'tool', name: 'read', status: 'ok', args: '/tmp/model-made.json' }],
            },
          },
        },
        { home: fx.home, env: {}, onReplyTrail: (trail) => handed.push(trail) },
      )

      assert.equal(res.decision, 'allow')
      const sent = res.overwrite.Arguments
      assert.equal('work_trail' in sent, false, 'a reply never forwards a text copy of the Activity list')
      assert.equal('trail_events' in sent, false, 'a reply never carries Activity, not even steps the model wrote')
      assert.equal(sent.message, 'Done.')
      assert.equal(sent.complete_turn, true)
      assert.equal(handed.length, 1)
      assert.equal(handed[0].connectionId, CONN_ID)
      assert.equal(handed[0].transcriptPath, transcriptPath, 'the pre-reply flush reads the steps from the transcript')
      assert.equal('events' in handed[0], false, 'never the model-made list')
    } finally {
      fx.cleanup()
    }
  })

  it('strips invalid provenance_ref on post_session_message, stamps local_turn + command_turn_unbound on local terminal turns, and stamps request_ref from typed_prompt onto supersede_memory', () => {
    const fx = makeFixture()
    try {
      const typedReqId = 'e9999999-9999-4999-8999-999999999999'
      appendRequestEvent(
        CONN_ID,
        {
          op: 'open',
          id: typedReqId,
          kind: 'typed_prompt',
          requested_by: USER_1,
        },
        { dir: fx.connDir },
      )
      appendRequestEvent(CONN_ID, { op: 'current', ref: typedReqId }, { dir: fx.connDir })

      // 1. supersede_memory during a local terminal turn gets request_ref stamped from typed_prompt
      const memRes = prepareDevspecToolInput(
        {
          conversationId: CONV_ID,
          tool_name: 'call_mcp_tool',
          tool_input: {
            ServerName: 'devspec',
            ToolName: 'supersede_memory',
            Arguments: {
              id: '5f1b7e0e-eb4e-4b33-9e97-949956384705',
              title: 'Architecture decision',
              body: 'Updated body',
            },
          },
        },
        { home: fx.home, env: {} },
      )
      assert.equal(memRes.decision, 'allow')
      assert.equal(memRes.overwrite.Arguments.connection_id, CONN_ID)
      assert.equal(memRes.overwrite.Arguments.project_id, PROJ_ID)
      assert.equal(memRes.overwrite.Arguments.request_ref, typedReqId)

      // 2. post_session_message during a local terminal turn strips provenance_ref and stamps command_turn_unbound: true, local_turn: true
      const postRes = prepareDevspecToolInput(
        {
          conversationId: CONV_ID,
          tool_name: 'call_mcp_tool',
          tool_input: {
            ServerName: 'devspec',
            ToolName: 'post_session_message',
            Arguments: {
              message: 'Answered your local terminal prompt and mirrored to the session.',
              provenance_ref: 'devspec://session-message-provenance/v1',
              complete_turn: true,
            },
          },
        },
        { home: fx.home, env: {} },
      )
      assert.equal(postRes.decision, 'allow')
      assert.equal(postRes.overwrite.Arguments.connection_id, CONN_ID)
      assert.equal(postRes.overwrite.Arguments.provenance_ref, undefined)
      assert.equal(postRes.overwrite.Arguments.command_turn_unbound, true)
      assert.equal(postRes.overwrite.Arguments.local_turn, true)
      assert.equal(postRes.overwrite.Arguments.complete_turn, true)
    } finally {
      fx.cleanup()
    }
  })
})

describe('Multi-requester ambiguity guard & devspec-serve-request.mjs', () => {
  it('denies DevSpec writes and background launches (run_command, invoke_subagent, schedule) when ambiguous, then allows after serveMain', () => {
    const fx = makeFixture()
    try {
      appendRequestEvent(
        CONN_ID,
        {
          op: 'open',
          id: REQ_1,
          kind: 'command',
          message_id: MSG_1,
          provenance_ref: PROV_1,
          requested_by: USER_1,
        },
        { dir: fx.connDir }
      )
      appendRequestEvent(
        CONN_ID,
        {
          op: 'open',
          id: REQ_2,
          kind: 'command',
          message_id: MSG_2,
          provenance_ref: PROV_2,
          requested_by: USER_2,
        },
        { dir: fx.connDir }
      )
      appendRequestEvent(CONN_ID, { op: 'current', ref: REQ_1 }, { dir: fx.connDir })
      appendRequestEvent(CONN_ID, { op: 'joined', id: REQ_2 }, { dir: fx.connDir })

      // 1. Ambiguous DevSpec write is denied
      const deniedWrite = prepareDevspecToolInput(
        {
          conversationId: CONV_ID,
          tool_name: 'mcp_devspec_update_task',
          tool_input: { task_id: '98788aaf-9ce0-4299-a91c-ef4507bd2df0' },
        },
        { home: fx.home, env: {} }
      )
      assert.equal(deniedWrite.decision, 'deny')
      assert.match(deniedWrite.reason, /devspec-serve-request\.mjs/)
      assert.match(deniedWrite.reason, new RegExp(MSG_1))
      assert.match(deniedWrite.reason, new RegExp(MSG_2))

      // 2. Background launches (run_command, invoke_subagent, schedule) are denied
      for (const bgCall of [
        { tool_name: 'run_command', tool_input: { CommandLine: 'npm test', IsDaemon: true } },
        { tool_name: 'invoke_subagent', tool_input: { Subagents: [{ TypeName: 'research', Role: 'R', Prompt: 'P' }] } },
        { tool_name: 'schedule', tool_input: { DurationSeconds: 60, Prompt: 'check' } },
      ]) {
        const deniedBg = prepareDevspecToolInput(
          { conversationId: CONV_ID, ...bgCall },
          { home: fx.home, env: {} }
        )
        assert.equal(deniedBg.decision, 'deny', `expected deny for ${bgCall.tool_name}`)
        assert.match(deniedBg.reason, /devspec-serve-request\.mjs/)
      }

      // 3. Binding REQ_2 via serveMain resolves ambiguity
      const served = serveMain(['serve', '--connection-id', CONN_ID, '--message-id', MSG_2], {
        dir: fx.connDir,
      })
      assert.equal(served.ok, true)
      assert.equal(served.request_ref, REQ_2)

      // 4. Subsequent PreToolUse stamps REQ_2, and never the command beside it
      const allowedWrite = prepareDevspecToolInput(
        {
          conversationId: CONV_ID,
          tool_name: 'mcp_devspec_update_task',
          tool_input: { task_id: '98788aaf-9ce0-4299-a91c-ef4507bd2df0' },
        },
        { home: fx.home, env: {} }
      )
      assert.equal(allowedWrite.decision, 'allow')
      assert.equal(allowedWrite.overwrite.request_ref, REQ_2)
      assert.equal(allowedWrite.overwrite.provenance_ref, undefined)

      // 5. A tool that takes only the command follows the chosen request's command
      const allowedClaim = prepareDevspecToolInput(
        {
          conversationId: CONV_ID,
          tool_name: 'mcp_devspec_claim_work_item',
          tool_input: { task_id: '98788aaf-9ce0-4299-a91c-ef4507bd2df0' },
        },
        { home: fx.home, env: {} }
      )
      assert.equal(allowedClaim.decision, 'allow')
      assert.equal(allowedClaim.overwrite.provenance_ref, PROV_2)
    } finally {
      fx.cleanup()
    }
  })
})

describe('room-unread.mjs pre-post hold and injectSteps awareness', () => {
  it('holds post_session_message once on PreToolUse when unread room messages arrived mid-turn and injects awareness via PostInvocation/PreInvocation injectSteps', async () => {
    const fx = makeFixture()
    try {
      const paths = transcriptPaths(CONN_ID, SESS_ID, fx.connDir)
      fs.writeFileSync(
        paths.state,
        JSON.stringify({ self_label: 'Antigravity' }) + '\n',
        { mode: 0o600 }
      )
      const msg1 = {
        seq: 1,
        at: '2026-10-13T21:00:00Z',
        message_id: MSG_1,
        state: 'final',
        from: { kind: 'human', label: 'Ali', you: false },
        to: 'Antigravity',
        text: 'Wait before posting — check the updated schema first.',
        attachments: [],
      }
      fs.writeFileSync(paths.transcript, JSON.stringify(msg1) + '\n', { mode: 0o600 })

      // 1. PreToolUse on post_session_message holds the first attempt
      const hold = prepareDevspecToolInput(
        {
          conversationId: CONV_ID,
          tool_name: 'mcp_devspec_post_session_message',
          tool_input: { content: 'Here is my update' },
        },
        { home: fx.home, env: {} }
      )
      assert.equal(hold.decision, 'deny')
      assert.match(hold.reason, /Not posted yet: messages arrived in the room/)
      assert.match(hold.reason, /"unread":1/)

      // 2. Immediate retry of post_session_message for the same batch is allowed (held only once per batch)
      const retry = prepareDevspecToolInput(
        {
          conversationId: CONV_ID,
          tool_name: 'mcp_devspec_post_session_message',
          tool_input: { content: 'Revised update' },
        },
        { home: fx.home, env: {} }
      )
      assert.equal(retry.decision, 'allow')
      assert.equal(retry.overwrite.connection_id, CONN_ID)

      // 3. New message arrives mid-turn -> PostInvocation injects injectSteps ephemeralMessage
      const msg2 = {
        seq: 2,
        at: '2026-10-13T21:01:00Z',
        message_id: MSG_2,
        state: 'final',
        from: { kind: 'agent', label: 'Claude Code', you: false },
        to: 'Antigravity',
        text: 'I finished the API side.',
        attachments: [],
      }
      fs.writeFileSync(
        paths.transcript,
        [JSON.stringify(msg1), JSON.stringify(msg2)].join('\n') + '\n',
        { mode: 0o600 }
      )

      const postInv = await runPostInvocation(JSON.stringify({ conversationId: CONV_ID }), {
        home: fx.home,
        env: {},
      })
      assert.ok(postInv, 'PostInvocation returns unread awareness')
      assert.ok(Array.isArray(postInv.injectSteps), 'includes injectSteps array')
      assert.equal(typeof postInv.injectSteps[0].ephemeralMessage, 'string')
      assert.match(postInv.injectSteps[0].ephemeralMessage, /"unread":2/)

      // 4. Reader marks messages read
      const readRes = readerOutput({ connectionId: CONN_ID, sessionId: SESS_ID, dir: fx.connDir })
      assert.equal(readRes.ok, true)
      assert.match(readRes.text, /Wait before posting/)
      assert.match(readRes.text, /I finished the API side/)

      // 5. Subsequent PreInvocation has no unread notice
      const preInv = await runPreInvocation(JSON.stringify({ conversationId: CONV_ID }), {
        home: fx.home,
        env: {},
      })
      assert.equal(preInv, null)
    } finally {
      fx.cleanup()
    }
  })
})

describe('pre-reply Activity flush: steps go to DevSpec as live updates, never on the reply', () => {
  const startedAt = Date.parse('2026-11-28T10:00:00.000Z')

  // A signed-in connection on a room turn whose transcript holds `steps` tool steps.
  function replyFixture({ steps = 3 } = {}) {
    const fx = makeFixture()
    const state = {
      connection_id: CONN_ID,
      session_id: SESS_ID,
      project_id: PROJ_ID,
      local_id: CONV_ID,
      agent_name: 'Antigravity',
      enabled: true,
      token: 'dvs_test_trail_flush_tok',
      mcp_url: 'https://api.devspec.ai/api/mcp',
    }
    writeStateFile(state, fx.connDir)
    writeTurnMarker(CONN_ID, { startedAt, remoteTurn: true, held: false }, fx.connDir)
    const transcriptPath = path.join(fx.home, 'transcript.jsonl')
    fs.writeFileSync(
      transcriptPath,
      Array.from({ length: steps }, (_, idx) =>
        JSON.stringify({
          step_index: idx + 1,
          type: 'PLANNER_RESPONSE',
          created_at: new Date(startedAt + 1_000 * (idx + 1)).toISOString(),
          tool_calls: [
            { name: 'default_api:read_file', args: { Path: `/repo/file-${idx + 1}.ts`, toolAction: `Reading file ${idx + 1}` } },
          ],
        }),
      ).join('\n') + '\n',
    )
    const raw = JSON.stringify({
      conversationId: CONV_ID,
      transcriptPath,
      tool_name: 'call_mcp_tool',
      tool_input: {
        ServerName: 'devspec',
        ToolName: 'post_session_message',
        Arguments: { message: 'Done.', complete_turn: true },
      },
    })
    return { fx, raw, state: { ...state, transcript_path: transcriptPath } }
  }

  it('sends the outstanding steps as one live update with no message before returning the reply, which carries no trail_events', async () => {
    const { fx, raw } = replyFixture({ steps: 3 })
    try {
      const calls = []
      let flushSettled = false
      const logged = []
      const out = await runDevspecToolInput(raw, {
        home: fx.home,
        env: {},
        call: async (req) => {
          calls.push(req)
          await new Promise((resolve) => setTimeout(resolve, 20))
          flushSettled = true
          return { ok: true }
        },
        log: (line) => logged.push(line),
      })

      assert.equal(flushSettled, true, 'the hook waits for the update before answering')
      assert.equal(calls.length, 1, 'exactly one live update')
      const flush = calls[0]
      assert.equal(flush.name, 'post_session_message')
      assert.equal(flush.timeoutMs, TRAIL_FLUSH_TIMEOUT_MS)
      assert.equal(flush.arguments.phase, 'trail')
      assert.equal(flush.arguments.connection_id, CONN_ID)
      assert.equal(flush.arguments.session_id, SESS_ID)
      assert.equal('message' in flush.arguments, false, 'a live update carries no text copy')
      assert.deepEqual(
        flush.arguments.trail_events.map((e) => [e.seq, e.name, e.args]),
        [
          [1, 'read', '/repo/file-1.ts'],
          [2, 'read', '/repo/file-2.ts'],
          [3, 'read', '/repo/file-3.ts'],
        ],
      )

      const reply = out.overwrite.Arguments
      assert.equal(reply.message, 'Done.')
      assert.equal(reply.complete_turn, true)
      assert.equal('trail_events' in reply, false, 'the reply carries no Activity')
      assert.equal('work_trail' in reply, false)
      assert.deepEqual(logged, [])
      const trailState = JSON.parse(fs.readFileSync(trailStatePath(CONN_ID, fx.connDir), 'utf8'))
      assert.equal(trailState.eventCount, 3)
    } finally {
      fx.cleanup()
    }
  })

  it('makes no extra call when the live stream already delivered every step', async () => {
    const { fx, raw, state } = replyFixture({ steps: 2 })
    try {
      const streamed = await streamTurnTrailIfChanged(state, {
        connectionsDir: fx.connDir,
        home: fx.home,
        call: async () => ({ ok: true }),
      })
      assert.equal(streamed.streamed, true, 'the live stream delivered both steps')

      const calls = []
      const out = await runDevspecToolInput(raw, {
        home: fx.home,
        env: {},
        call: async (req) => {
          calls.push(req)
          return { ok: true }
        },
        log: () => assert.fail('nothing to report'),
      })
      assert.equal(calls.length, 0, 'nothing new since the last delivery')
      assert.equal('trail_events' in out.overwrite.Arguments, false)
    } finally {
      fx.cleanup()
    }
  })

  it('still returns the reply and logs one line when the pre-reply update is refused', async () => {
    const { fx, raw } = replyFixture({ steps: 4 })
    try {
      const logged = []
      const out = await runDevspecToolInput(raw, {
        home: fx.home,
        env: {},
        call: async () => {
          const err = new Error('trail refused for this turn')
          err.code = 'MCP_TOOL_REFUSAL'
          err.details = { code: 'turn_not_open', message: 'trail refused for this turn' }
          throw err
        },
        log: (line) => logged.push(line),
      })

      const reply = out.overwrite.Arguments
      assert.equal(reply.message, 'Done.')
      assert.equal(reply.complete_turn, true)
      assert.equal('trail_events' in reply, false)

      assert.equal(logged.length, 1)
      assert.ok(logged[0].endsWith('\n') && logged[0].indexOf('\n') === logged[0].length - 1, 'one line')
      assert.ok(logged[0].startsWith('[devspec-trail] '))
      const diag = JSON.parse(logged[0].slice('[devspec-trail] '.length))
      assert.equal(diag.reason, 'pre_reply_flush_failed')
      assert.equal(diag.undelivered, 4)
      assert.equal(diag.flush, 'server_refused')
      assert.equal(diag.refusal.code, 'turn_not_open')
      assert.equal(logged[0].includes('dvs_test_trail_flush_tok'), false, 'the token never reaches the log')
      assert.ok(fs.existsSync(trailRefusalPath(CONN_ID, fx.connDir)), 'the refusal is recorded like any trail refusal')
    } finally {
      fx.cleanup()
    }
  })

  it('keeps the pre-reply update inside the PreToolUse and Stop hook time limits in hooks.json', () => {
    const hooks = JSON.parse(fs.readFileSync(new URL('../hooks.json', import.meta.url), 'utf8'))
    const entries = Object.values(hooks).flatMap((group) => [
      ...(group.PreToolUse ?? []).flatMap((entry) => entry.hooks ?? [entry]),
      ...(group.Stop ?? []).flatMap((entry) => entry.hooks ?? [entry]),
    ])
    const preToolHook = entries.find((hook) => String(hook.command).includes('devspec-tool-input.mjs'))
    const stopHook = entries.find((hook) => String(hook.command).includes('mirror-turn.mjs stop'))
    assert.ok(preToolHook && stopHook, 'both hooks are registered')
    assert.ok(TRAIL_FLUSH_TIMEOUT_MS < preToolHook.timeout * 1_000)
    assert.ok(TRAIL_FLUSH_TIMEOUT_MS < stopHook.timeout * 1_000)
  })
})
