#!/usr/bin/env node
/**
 * Unit tests for conversation-scoped, CONNECTION-NATIVE remote-control turn mirroring.
 * Run: node --test hooks/scripts/mirror-turn.test.mjs
 *
 * These encode the cross-session-bleed regression: a machine-newer connection that
 * belongs to a DIFFERENT conversation must never be selected for mirroring.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  resolveHookConversationId,
  selectBoundState,
  stripRemoteControlBanner,
  isOperationalChrome,
  prepareAgentMirrorText,
  explicitReplyMarkerPath,
  writeExplicitReplyMarker,
  consumeExplicitReplyMarker,
  parseTranscriptPath,
  normalizeTranscriptPath,
  syncStateTranscriptPath,
  extractUserRequestText,
  extractLatestTranscriptStep,
  launchedAntigravityBackgroundWork,
  handleMirrorTurn,
  recordOwnedLaunch,
  recordTurnWake,
  writeTurnMarker,
  readTurnMarker,
  extractAntigravityTrailFromTranscript,
  streamTurnTrailIfChanged,
} from './mirror-turn.mjs'
import { runPostToolDispatch } from './post-tool-dispatch.mjs'

/**
 * Moves the live Activity stream's last attempt back a minute, as if the next tool call
 * came later than TRAIL_UPDATE_MIN_INTERVAL_MS, which it does in real use but not here.
 */
function letTrailIntervalPass(connectionId, dir) {
  const file = path.join(dir, `${connectionId}.trail-state.json`)
  const record = JSON.parse(fs.readFileSync(file, 'utf8'))
  fs.writeFileSync(file, JSON.stringify({ ...record, lastAttemptAt: record.lastAttemptAt - 60_000 }))
}

describe('resolveHookConversationId', () => {
  it('prefers CLAUDE_CODE_SESSION_ID env (the value write stamps)', () => {
    assert.equal(
      resolveHookConversationId('{"session_id":"stdin-conv"}', {
        CLAUDE_CODE_SESSION_ID: 'env-conv',
      }),
      'env-conv',
    )
  })

  it('falls back to CLAUDE_SESSION_ID', () => {
    assert.equal(resolveHookConversationId('{}', { CLAUDE_SESSION_ID: 'alt-conv' }), 'alt-conv')
  })

  it('resolves a non-Claude tool env id via the shared detectLocalId', () => {
    assert.equal(resolveHookConversationId('{}', { GROK_SESSION_ID: 'grok-conv' }), 'grok-conv')
    assert.equal(resolveHookConversationId('{}', { CODEX_THREAD_ID: 'codex-conv' }), 'codex-conv')
  })

  it('falls back to hook stdin session_id when no env id', () => {
    assert.equal(resolveHookConversationId('{"session_id":"stdin-conv"}', {}), 'stdin-conv')
  })

  it('reaches the stdin session_id even when the host shell exports a shell id', () => {
    // THE Working-stuck regression (Grok a6b3f881, Claude 87117120). SHELL_SESSION_ID
    // is set in real Claude Code environments. While detectLocalId still probed it,
    // it won the env leg and this fallback never ran, so Stop resolved a bond that
    // matched no connection — and with 2+ live connections of the same agent
    // selectBoundState fails closed, leaving the turn marker (and Working) forever.
    assert.equal(
      resolveHookConversationId('{"session_id":"stdin-conv"}', {
        SHELL_SESSION_ID: 'w0t0p0:AAAA-BBBB',
        TERM_SESSION_ID: 'term-1',
      }),
      'stdin-conv',
    )
  })

  it('returns null when nothing identifies the conversation (fail closed)', () => {
    assert.equal(resolveHookConversationId('{}', {}), null)
    assert.equal(resolveHookConversationId('not json', {}), null)
    assert.equal(resolveHookConversationId('', {}), null)
  })
})

describe('selectBoundState (connection-native)', () => {
  const conv = 'conv-A'
  const mk = (raw, mtime) => ({ raw, mtime })
  const own = {
    enabled: true,
    connection_id: 'conn-A',
    session_id: 'sess-A',
    local_id: 'conv-A',
    agent_name: 'Claude Code',
  }
  const foreignNewer = {
    enabled: true,
    connection_id: 'conn-B',
    session_id: 'sess-B',
    local_id: 'conv-B',
    agent_name: 'Grok Build',
  }

  it('returns null when no conversation id (fail closed)', () => {
    assert.equal(selectBoundState([mk(own, 1)], null), null)
  })

  it('binds to THIS conversation, never the machine-newest foreign connection', () => {
    const r = selectBoundState([mk(own, 1), mk(foreignNewer, 9999)], conv)
    assert.equal(r?.connection_id, 'conn-A')
  })

  it('returns null when only a foreign conversation has state (fail closed)', () => {
    assert.equal(selectBoundState([mk(foreignNewer, 9999)], conv), null)
  })

  it('ignores disabled state for this conversation', () => {
    assert.equal(selectBoundState([mk({ ...own, enabled: false }, 1)], conv), null)
  })

  it('ignores state missing a connection_id', () => {
    assert.equal(selectBoundState([mk({ ...own, connection_id: null }, 1)], conv), null)
  })

  it('binds a SESSIONLESS connection (session_id null) — the connection is the unit', () => {
    const sessionless = { ...own, session_id: null }
    const r = selectBoundState([mk(sessionless, 1)], conv)
    assert.equal(r?.connection_id, 'conn-A')
    assert.equal(r?.session_id, null)
  })

  it("prefers the newest among THIS conversation's own states", () => {
    const older = { ...own, connection_id: 'conn-A-old' }
    const newer = { ...own, connection_id: 'conn-A-new' }
    const r = selectBoundState([mk(older, 1), mk(newer, 2)], conv)
    assert.equal(r?.connection_id, 'conn-A-new')
  })

  it('tolerates null/garbage candidates', () => {
    const r = selectBoundState([null, undefined, mk(own, 5)], conv)
    assert.equal(r?.connection_id, 'conn-A')
  })

  // Fallback for tools that expose NO per-conversation id to hooks (Cursor,
  // Antigravity): the single enabled connection for THIS agent is unambiguous.
  it('falls back to the single enabled connection for THIS agent when no conversation id', () => {
    const cur = { enabled: true, connection_id: 'conn-C', session_id: null, local_id: null, agent_name: 'Cursor' }
    assert.equal(selectBoundState([mk(cur, 1)], null, 'Cursor')?.connection_id, 'conn-C')
  })

  it('fails closed with two concurrent connections of the same agent (cannot disambiguate)', () => {
    const a = { enabled: true, connection_id: 'conn-1', local_id: null, agent_name: 'Cursor' }
    const b = { enabled: true, connection_id: 'conn-2', local_id: null, agent_name: 'Cursor' }
    assert.equal(selectBoundState([mk(a, 1), mk(b, 2)], null, 'Cursor'), null)
  })

  it('the single-agent fallback ignores other agents; a precise bond still wins', () => {
    const cur = { enabled: true, connection_id: 'conn-CU', session_id: null, local_id: null, agent_name: 'Cursor' }
    assert.equal(selectBoundState([mk(own, 5), mk(cur, 1)], null, 'Cursor')?.connection_id, 'conn-CU')
    assert.equal(
      selectBoundState([mk(own, 5), mk(cur, 1)], 'conv-A', 'Claude Code')?.connection_id,
      'conn-A',
    )
  })
})

const BANNER = `━━━ DevSpec Remote Control ━━━
Agent:      Claude Code · Climbing Toucan
Connection: 7b3a74ae…
Session:    46ef72c0… | attached
Status:     registered + attached
Open:       Agents page
Stop with:  /devspec.remote-stop
─────────────────────────────`

describe('operational chrome filtering', () => {
  it('strips the remote-control status banner', () => {
    const out = stripRemoteControlBanner(`${BANNER}\n\n2`)
    assert.equal(out, '2')
  })

  it('treats banner-only Stop text as chrome', () => {
    assert.equal(isOperationalChrome(BANNER), true)
    assert.equal(prepareAgentMirrorText(BANNER), null)
  })

  it('treats banner + waiting spiel as chrome', () => {
    const t = `${BANNER}\nConnected and waiting for your next command from the session — I already replied to your "Hi" there.`
    assert.equal(isOperationalChrome(t), true)
    assert.equal(prepareAgentMirrorText(t), null)
  })

  it('skips connect / disconnect one-liners', () => {
    assert.equal(
      isOperationalChrome("You're connected to Brandon's Cursor agent on their local machine."),
      true,
    )
    assert.equal(isOperationalChrome('🔌 **Local agent disconnected**.'), true)
    assert.equal(prepareAgentMirrorText('🔌 **Local agent disconnected**.'), null)
  })

  it('keeps a real reply (fail open)', () => {
    const reply = '1 + 1 is 2.'
    assert.equal(isOperationalChrome(reply), false)
    assert.equal(prepareAgentMirrorText(reply), reply)
  })

  it('keeps a real reply after stripping a leading banner', () => {
    const mixed = `${BANNER}\n\nQueue same-tab Dev sends while streaming — done on staging.`
    assert.equal(isOperationalChrome(mixed), false)
    assert.equal(
      prepareAgentMirrorText(mixed),
      'Queue same-tab Dev sends while streaming — done on staging.',
    )
  })
})

describe('explicit-reply marker (double-post guard, item b9fb49a9)', () => {
  // Use a non-UUID test id so this can never collide with a real connection's
  // marker file under the shared ~/.devspec state dir.
  const testConnectionId = 'test-conn-explicit-reply-marker'

  function cleanup() {
    try {
      fs.rmSync(explicitReplyMarkerPath(testConnectionId), { force: true })
    } catch {
      /* ignore */
    }
  }

  it('reports absent when no marker was written', () => {
    cleanup()
    try {
      assert.equal(consumeExplicitReplyMarker(testConnectionId), false)
    } finally {
      cleanup()
    }
  })

  it('reports present once, then absent (single-consume — cannot leak into a later turn)', () => {
    cleanup()
    try {
      fs.mkdirSync(path.dirname(explicitReplyMarkerPath(testConnectionId)), { recursive: true })
      fs.writeFileSync(explicitReplyMarkerPath(testConnectionId), `${Date.now()}\n`)
      assert.equal(fs.existsSync(explicitReplyMarkerPath(testConnectionId)), true)
      assert.equal(consumeExplicitReplyMarker(testConnectionId), true)
      // Consumed — gone, and a second read never re-reports it.
      assert.equal(fs.existsSync(explicitReplyMarkerPath(testConnectionId)), false)
      assert.equal(consumeExplicitReplyMarker(testConnectionId), false)
    } finally {
      cleanup()
    }
  })

  it('returns false for a missing/empty connection id rather than throwing', () => {
    assert.equal(consumeExplicitReplyMarker(null), false)
    assert.equal(consumeExplicitReplyMarker(undefined), false)
    assert.equal(consumeExplicitReplyMarker(''), false)
  })

  it('marker path is scoped under the shared connections dir, keyed by connection id', () => {
    const p = explicitReplyMarkerPath(testConnectionId)
    assert.equal(path.basename(p), `${testConnectionId}.explicit-reply`)
    assert.equal(path.dirname(p), path.join(os.homedir(), '.devspec', 'remote-control', 'connections'))
  })
})

describe('Antigravity native hook payload & transcript handling', () => {
  it('resolves Antigravity conversationId and transcriptPath from stdin JSON', () => {
    const raw = JSON.stringify({
      conversationId: 'ca2d5a24-57ea-4252-90d0-82d4dd2504d1',
      transcriptPath: '/tmp/brain/ca2d5a24/.system_generated/logs/transcript.jsonl',
    })
    assert.equal(resolveHookConversationId(raw, {}), 'ca2d5a24-57ea-4252-90d0-82d4dd2504d1')
    assert.equal(
      parseTranscriptPath(raw),
      '/tmp/brain/ca2d5a24/.system_generated/logs/transcript.jsonl',
    )
  })

  it('extracts user prompt from <USER_REQUEST> wrapper in Antigravity transcript.jsonl', () => {
    const wrapped = '<USER_REQUEST>\nFix the hook schema\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nfoo\n</ADDITIONAL_METADATA>'
    assert.equal(extractUserRequestText(wrapped), 'Fix the hook schema')
  })

  it('mirrors USER_INPUT on PreInvocation once, skips mid-turn PLANNER_RESPONSE, and holds Stop on subagent launch', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mirror-test-'))
    const connId = '11111111-2222-4333-8444-555555555555'
    const convId = 'ca2d5a24-57ea-4252-90d0-82d4dd2504d1'
    const transcriptFile = path.join(tmpDir, 'transcript.jsonl')
    try {
      fs.writeFileSync(
        path.join(tmpDir, `${connId}.json`),
        JSON.stringify({
          enabled: true,
          connection_id: connId,
          session_id: '22222222-3333-4444-8555-666666666666',
          local_id: convId,
          agent_name: 'Antigravity',
          token: 'dvs_test',
          mcp_url: 'https://fixture.invalid/api/mcp',
        }),
      )
      fs.writeFileSync(
        transcriptFile,
        JSON.stringify({
          step_index: 1,
          type: 'USER_INPUT',
          source: 'USER_EXPLICIT',
          content: '<USER_REQUEST>\nShip parity item 1\n</USER_REQUEST>',
        }) + '\n',
      )

      const calls = []
      const mockCall = async (req) => {
        calls.push(req)
        return { ok: true }
      }

      const hookInput = JSON.stringify({
        conversationId: convId,
        transcriptPath: transcriptFile,
      })

      // 1st PreInvocation: opens terminal working attempt + mirrors local_prompt + sets busy: true with terminal work_subject
      const first = await handleMirrorTurn('user_prompt', hookInput, {
        env: {},
        connectionsDir: tmpDir,
        legacyPath: path.join(tmpDir, 'legacy.json'),
        call: mockCall,
      })
      assert.equal(first.ok, true)
      assert.equal(calls.length, 3)
      assert.equal(calls[0].name, 'report_pickup')
      assert.deepEqual(calls[0].arguments, {
        connection_id: connId,
        work_subject: { kind: 'terminal' },
      })
      assert.equal(calls[1].name, 'post_session_message')
      assert.equal(calls[1].arguments.message, 'Ship parity item 1')
      assert.equal(calls[2].name, 'heartbeat_connection')
      assert.equal(calls[2].arguments.busy, true)
      assert.deepEqual(calls[2].arguments.work_subject, { kind: 'terminal' })
      assert.ok(typeof calls[2].arguments.progress_marker === 'string' && calls[2].arguments.progress_marker.length > 0)

      // Append PLANNER_RESPONSE (mid-turn tool step) -> next PreInvocation is deduplicated
      fs.appendFileSync(
        transcriptFile,
        JSON.stringify({
          step_index: 2,
          type: 'PLANNER_RESPONSE',
          source: 'MODEL',
          content: '',
        }) + '\n',
      )
      const second = await handleMirrorTurn('user_prompt', hookInput, {
        env: {},
        connectionsDir: tmpDir,
        legacyPath: path.join(tmpDir, 'legacy.json'),
        call: mockCall,
      })
      assert.equal(second.skipped, 'mid_turn_pre_invocation')
      assert.equal(calls.length, 3)

      // Launch a subagent in this turn -> Stop holds the turn open
      const launch = launchedAntigravityBackgroundWork(
        'invoke_subagent',
        { Subagents: [{ Role: 'Researcher' }] },
        { output: '{"conversationId":"subagent-uuid-1"}' },
      )
      assert.equal(launch?.id, 'subagent-uuid-1')
      recordOwnedLaunch(connId, launch, { dir: tmpDir })

      const heldStop = await handleMirrorTurn('stop', hookInput, {
        env: {},
        connectionsDir: tmpDir,
        legacyPath: path.join(tmpDir, 'legacy.json'),
        call: mockCall,
      })
      assert.equal(heldStop.held, true)
      assert.equal(readTurnMarker(connId, tmpDir)?.held, true)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('ignores devspec-remote-wait.mjs and devspec-remote-listen.mjs background launches so Stop is not held open', () => {
    const waiter = launchedAntigravityBackgroundWork(
      'default_api:run_command',
      {
        // This plugin's own scripts, by their real path (item 70067119).
        CommandLine: `node "${path.join(path.dirname(fileURLToPath(import.meta.url)), 'devspec-remote-wait.mjs')}" --connection-id "conn-1" --owner-pid "$PPID" --pending`,
        WaitMsBeforeAsync: 500,
      },
      { output: 'Command sent to background with background task ID: task-wait-1' },
    )
    assert.equal(waiter, null)

    const listener = launchedAntigravityBackgroundWork(
      'run_command',
      {
        CommandLine: 'node scripts/devspec-remote-listen.mjs --connection-id conn-1',
        Cwd: path.dirname(path.dirname(fileURLToPath(import.meta.url))),
      },
      { output: 'TaskId: task-listen-1' },
    )
    assert.equal(listener, null)

    const realBg = launchedAntigravityBackgroundWork(
      'default_api:run_command',
      {
        CommandLine: 'npm run build',
        toolSummary: 'Run build in background',
      },
      { output: 'Command sent to background with background task ID: task-build-1' },
    )
    assert.deepEqual(realBg, {
      id: 'task-build-1',
      kind: 'command',
      label: 'Run build in background',
    })
  })

  it('normalizes transcript_full.jsonl to compact transcript.jsonl when sibling exists and avoids rewriting state on PostInvocation', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-transcript-norm-'))
    try {
      const compactPath = path.join(tmpDir, 'transcript.jsonl')
      const fullPath = path.join(tmpDir, 'transcript_full.jsonl')
      fs.writeFileSync(compactPath, '{}\n')
      fs.writeFileSync(fullPath, '{}\n')

      assert.equal(normalizeTranscriptPath(fullPath), compactPath)
      assert.equal(
        parseTranscriptPath(JSON.stringify({ transcriptPath: fullPath })),
        compactPath,
      )

      const connId = '33333333-4444-4555-8666-777777777777'
      const convId = 'ca2d5a24-57ea-4252-90d0-82d4dd2504d1'
      const stateFile = path.join(tmpDir, `${connId}.json`)
      const state = {
        enabled: true,
        connection_id: connId,
        local_id: convId,
        transcript_path: compactPath,
      }
      fs.writeFileSync(stateFile, JSON.stringify(state, null, 2))

      // PreInvocation passes transcript_full.jsonl -> normalizes to compactPath, no rewrite needed
      assert.equal(
        syncStateTranscriptPath(state, fullPath, convId, { connectionsDir: tmpDir, env: {} }),
        false,
      )
      // PostInvocation passes null transcriptPath -> preserves existing compactPath, no rewrite needed
      assert.equal(
        syncStateTranscriptPath(state, null, convId, { connectionsDir: tmpDir, env: {} }),
        false,
      )
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('flushes the turn steps as a live update, then posts a fallback post_session_message with no Activity on Stop when a remote turn ends without an explicit reply, and skips when explicit reply was posted', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-fallback-reply-'))
    try {
      const connId = '44444444-5555-4666-8777-888888888888'
      const convId = 'conv-remote-fallback-1'
      const sessId = 'sess-remote-fallback-1'
      const transcriptPath = path.join(tmpDir, 'transcript.jsonl')

      fs.writeFileSync(
        path.join(tmpDir, `${connId}.json`),
        JSON.stringify({
          enabled: true,
          connection_id: connId,
          session_id: sessId,
          local_id: convId,
          agent_name: 'Antigravity',
          token: 'dvs_test_tok',
          mcp_url: 'https://api.devspec.ai/api/mcp',
          transcript_path: transcriptPath,
        }),
      )

      const startedAt = Date.parse('2026-10-14T22:00:00.000Z')
      fs.writeFileSync(
        transcriptPath,
        [
          JSON.stringify({
            step_index: 1,
            type: 'SYSTEM_MESSAGE',
            created_at: '2026-10-14T22:00:01.000Z',
            content: '{"event":"wake","command_count":1}',
          }),
          JSON.stringify({
            step_index: 2,
            type: 'PLANNER_RESPONSE',
            created_at: '2026-10-14T22:00:03.000Z',
            thinking: 'Checking the status of the repository.',
            tool_calls: [
              {
                name: 'view_file',
                args: {
                  AbsolutePath: '"/tmp/readme.md"',
                  toolAction: '"Viewing readme.md"',
                  toolSummary: '"View readme.md"',
                },
              },
            ],
          }),
          JSON.stringify({
            step_index: 3,
            type: 'PLANNER_RESPONSE',
            created_at: '2026-10-14T22:00:06.000Z',
            content: 'Everything in readme.md looks clean and up to date.',
          }),
        ].join('\n') + '\n',
      )

      writeTurnMarker(connId, { startedAt, remoteTurn: true, held: false }, tmpDir)

      const calls = []
      const stopRes = await handleMirrorTurn(
        'stop',
        JSON.stringify({ conversationId: convId, transcriptPath }),
        {
          env: {},
          connectionsDir: tmpDir,
          legacyPath: path.join(tmpDir, 'legacy.json'),
          call: async (req) => {
            calls.push(req)
            return { ok: true }
          },
        },
      )
      assert.equal(stopRes.ok, true)
      const posts = calls.filter((c) => c.name === 'post_session_message')
      assert.equal(posts.length, 2, 'one live Activity update, then the fallback reply')
      const [flushCall, postCall] = posts
      assert.equal(flushCall.arguments.phase, 'trail', 'the not-yet-delivered steps go first, as a live update')
      assert.equal('message' in flushCall.arguments, false)
      assert.deepEqual(flushCall.arguments.trail_events.map((e) => [e.kind, e.name]), [['tool', 'read']])
      assert.ok(postCall, 'posts fallback reply on Stop when no explicit post_session_message was called')
      assert.equal(postCall.arguments.connection_id, connId)
      assert.equal(postCall.arguments.session_id, sessId)
      assert.equal(
        postCall.arguments.message,
        'Everything in readme.md looks clean and up to date.',
      )
      assert.equal(postCall.arguments.work_trail, undefined, 'retired work_trail is never sent on Stop')
      assert.equal('trail_events' in postCall.arguments, false, 'the fallback reply carries no Activity')
      assert.equal(
        fs.existsSync(path.join(tmpDir, `${connId}.trail-state.json`)),
        false,
        'an ended turn leaves no delivery record behind',
      )

      // Now verify that when writeExplicitReplyMarker was called during the turn, Stop does NOT post a
      // duplicate reply. It still sends the turn's steps DevSpec has not acknowledged (item 69b72464).
      calls.length = 0
      writeTurnMarker(connId, { startedAt, remoteTurn: true, held: false }, tmpDir)
      writeExplicitReplyMarker(connId, tmpDir)
      await handleMirrorTurn(
        'stop',
        JSON.stringify({ conversationId: convId, transcriptPath }),
        {
          env: {},
          connectionsDir: tmpDir,
          legacyPath: path.join(tmpDir, 'legacy.json'),
          call: async (req) => {
            calls.push(req)
            return { ok: true }
          },
        },
      )
      const afterReply = calls.filter((c) => c.name === 'post_session_message')
      assert.deepEqual(
        afterReply.map((c) => c.arguments.phase),
        ['trail'],
        'only the undelivered steps, never a second reply',
      )
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('admits local terminal turns (startLocalTurn + openRequest typed_prompt), posts symmetric fallback reply on Stop with local_turn + command_turn_unbound, and closes the local turn and request', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-local-turn-symmetry-'))
    try {
      const { readRequestState, recordDeliveredBatchRequests } = await import('./requests.mjs')
      const connId = '55555555-6666-4777-8888-999999999999'
      const convId = 'conv-local-symmetry-1'
      const sessId = '66666666-7777-4888-8999-aaaaaaaaaaaa'
      const attachId = '77777777-8888-4999-8aaa-bbbbbbbbbbbb'
      const attachedAt = '2026-10-15T12:00:00.000Z'
      const transcriptPath = path.join(tmpDir, 'transcript.jsonl')

      fs.writeFileSync(
        path.join(tmpDir, `${connId}.json`),
        JSON.stringify({
          enabled: true,
          connection_id: connId,
          session_id: sessId,
          local_id: convId,
          agent_name: 'Antigravity',
          token: 'dvs_test_tok',
          mcp_url: 'https://api.devspec.ai/api/mcp',
          connection_capability: 'cap_secret_v1',
          speech_attachment_id: attachId,
          attached_at: attachedAt,
          transcript_path: transcriptPath,
        }),
      )

      fs.writeFileSync(
        transcriptPath,
        [
          JSON.stringify({
            step_index: 1,
            type: 'USER_INPUT',
            source: 'USER_EXPLICIT',
            created_at: '2026-10-15T12:00:01.000Z',
            content: '<USER_REQUEST>\nUpdate the memory from the terminal\n</USER_REQUEST>',
          }),
        ].join('\n') + '\n',
      )

      let admittedAttemptId = null
      let openedRequestId = null
      const calls = []
      const mockCall = async (req) => {
        calls.push(req)
        if (req.name === 'report_pickup') {
          admittedAttemptId = req.arguments.attempt_id
          return {
            connection_id: connId,
            attempt_id: req.arguments.attempt_id,
            expected_session_id: sessId,
            status: 'working',
          }
        }
        if (req.name === 'report_request') {
          if (req.arguments.action === 'open') {
            openedRequestId = req.arguments.request_id
            return {
              request_id: req.arguments.request_id,
              status: 'open',
              requested_by_user_id: 'a1111111-1111-4111-8111-111111111111',
            }
          }
          if (req.arguments.action === 'close') {
            return { status: 'closed' }
          }
        }
        return { ok: true }
      }

      // 1. PreInvocation on local terminal prompt: admits local turn, opens typed_prompt request, mirrors prompt
      const preRes = await handleMirrorTurn(
        'user_prompt',
        JSON.stringify({ conversationId: convId, transcriptPath }),
        {
          env: {},
          connectionsDir: tmpDir,
          legacyPath: path.join(tmpDir, 'legacy.json'),
          call: mockCall,
        },
      )
      assert.equal(preRes.ok, true)
      const pickupCall = calls.find((c) => c.name === 'report_pickup')
      assert.ok(pickupCall, 'calls report_pickup for local turn admission')
      assert.equal(pickupCall.arguments.local_turn, true)
      assert.equal(pickupCall.arguments.local_activity_version, 1)
      assert.equal(pickupCall.connectionCapability, 'cap_secret_v1')

      const reqCall = calls.find((c) => c.name === 'report_request')
      assert.ok(reqCall, 'calls report_request to open typed_prompt request')
      assert.equal(reqCall.arguments.kind, 'typed_prompt')

      const promptMirrorCall = calls.find(
        (c) => c.name === 'post_session_message' && c.arguments.turn_kind === 'local_prompt',
      )
      assert.ok(promptMirrorCall, 'mirrors local user prompt to session')
      assert.equal(promptMirrorCall.arguments.message, 'Update the memory from the terminal')

      const reqStateDuringTurn = readRequestState(connId, { dir: tmpDir })
      assert.equal(reqStateDuringTurn.current, openedRequestId)
      assert.equal(reqStateDuringTurn.open.get(openedRequestId)?.kind, 'typed_prompt')

      // 2. Append assistant reply in transcript without explicit post_session_message -> Stop mirrors fallback reply symmetrically
      fs.appendFileSync(
        transcriptPath,
        JSON.stringify({
          step_index: 2,
          type: 'PLANNER_RESPONSE',
          source: 'MODEL',
          created_at: new Date(Date.now() + 1000).toISOString(),
          content: 'I updated the memory as requested from the terminal.',
        }) + '\n',
      )

      calls.length = 0
      const stopRes = await handleMirrorTurn(
        'stop',
        JSON.stringify({ conversationId: convId, transcriptPath }),
        {
          env: {},
          connectionsDir: tmpDir,
          legacyPath: path.join(tmpDir, 'legacy.json'),
          call: mockCall,
        },
      )
      assert.equal(stopRes.ok, true)
      const fallbackReply = calls.find((c) => c.name === 'post_session_message')
      assert.ok(fallbackReply, 'posts symmetric fallback reply on Stop for mirrored local terminal turn')
      assert.equal(fallbackReply.arguments.connection_id, connId)
      assert.equal(fallbackReply.arguments.session_id, sessId)
      assert.equal(fallbackReply.arguments.command_turn_unbound, true)
      assert.equal(fallbackReply.arguments.local_turn, true)
      assert.equal(fallbackReply.arguments.complete_turn, true)
      assert.equal(
        fallbackReply.arguments.message,
        'I updated the memory as requested from the terminal.',
      )

      const completeCall = calls.find((c) => c.name === 'report_complete')
      assert.ok(completeCall, 'completes the local turn attempt via report_complete')
      assert.equal(completeCall.arguments.attempt_id, admittedAttemptId)

      const reqStateAfterStop = readRequestState(connId, { dir: tmpDir })
      assert.equal(reqStateAfterStop.open.size, 0, 'closes the typed_prompt request on Stop')

      // 3. Verify recordDeliveredBatchRequests sets op: 'current' when devspec-remote-wait delivers a command batch
      const cmdReqId = '99999999-aaaa-4bbb-8ccc-dddddddddddd'
      const cmdMsgId = 'aaaaaaaa-bbbb-4ccc-8ddd-ffffffffffff'
      const cmdProvRef = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff'
      fs.appendFileSync(
        path.join(tmpDir, `${connId}.requests.jsonl`),
        JSON.stringify({
          op: 'open',
          id: cmdReqId,
          kind: 'command',
          message_id: cmdMsgId,
          provenance_ref: cmdProvRef,
          requested_by: 'a1111111-1111-4111-8111-111111111111',
        }) + '\n',
      )
      recordDeliveredBatchRequests(
        connId,
        [
          {
            type: 'owner_message',
            message: { id: cmdMsgId, provenance_ref: cmdProvRef },
          },
        ],
        { dir: tmpDir },
      )
      const reqStateAfterWake = readRequestState(connId, { dir: tmpDir })
      assert.equal(reqStateAfterWake.current, cmdReqId)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('extracts Pi-style tool/domain/subagent trail events with shell commands summarised, streams mid-turn phase:trail, and finalizes cleanly on Stop', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-pi-trail-'))
    try {
      const connId = '88888888-9999-4aaa-8bbb-cccccccccccc'
      const convId = 'conv-pi-trail-1'
      const sessId = '99999999-aaaa-4bbb-8ccc-dddddddddddd'
      const transcriptPath = path.join(tmpDir, 'transcript.jsonl')

      const state = {
        enabled: true,
        connection_id: connId,
        session_id: sessId,
        local_id: convId,
        agent_name: 'Antigravity',
        token: 'dvs_test_tok',
        mcp_url: 'https://api.devspec.ai/api/mcp',
        transcript_path: transcriptPath,
      }
      fs.writeFileSync(path.join(tmpDir, `${connId}.json`), JSON.stringify(state))

      const startedAt = Date.parse('2026-10-15T20:00:00.000Z')
      fs.writeFileSync(
        transcriptPath,
        [
          JSON.stringify({
            step_index: 1,
            type: 'PLANNER_RESPONSE',
            created_at: '2026-10-15T20:00:02.000Z',
            thinking: 'First paragraph of reasoning.\n\nSecond paragraph checking git status and token dvs_secret123456789.',
            tool_calls: [
              {
                name: 'default_api:run_command',
                args: {
                  CommandLine: 'git status --short && echo dvs_secret123456789',
                  Cwd: '/repo',
                  toolAction: 'Checking git status',
                },
              },
              {
                name: 'default_api:call_mcp_tool',
                args: {
                  ServerName: 'devspec',
                  ToolName: 'claim_work_item',
                  Arguments: {
                    task_id: '4cbd20e0-1417-4c5f-9d99-28f5607bf296',
                    agent_branch: 'agent/4cbd20e0-trail',
                  },
                },
              },
              {
                name: 'default_api:invoke_subagent',
                args: {
                  Subagents: [
                    {
                      Role: 'Test Runner',
                      TypeName: 'self',
                      Model: 'inherit',
                      Prompt: 'Run the test suite and verify exit code.',
                    },
                  ],
                },
              },
            ],
          }),
        ].join('\n') + '\n',
      )

      const extracted = extractAntigravityTrailFromTranscript(
        fs.readFileSync(transcriptPath, 'utf8'),
        { sinceMs: startedAt },
      )
      // 1 bash tool + 1 domain (claim_work_item) + 1 subagent = 3 Activity events (thinking retired, decision 0c496777)
      assert.equal(extracted.events.length, 3)
      assert.equal(extracted.events.some((e) => e.kind === 'thinking'), false)
      assert.equal('markdown' in extracted, false, 'no text copy of the Activity list is built')
      assert.equal(JSON.stringify(extracted.events).includes('First paragraph of reasoning'), false)

      const bashEv = extracted.events[0]
      assert.equal(bashEv.kind, 'tool')
      assert.equal(bashEv.name, 'bash')
      assert.equal(bashEv.status, 'ok')
      // Decision 0c496777: Activity carries the program and safe subcommand, never the raw operands
      assert.equal(bashEv.args, 'git status')
      assert.equal(bashEv.result, 'Checking git status')

      const domainEv = extracted.events[1]
      assert.equal(domainEv.kind, 'domain')
      assert.equal(domainEv.domain, 'task')
      assert.equal(domainEv.action, 'claimed')
      assert.equal(domainEv.name, 'claim_work_item')
      assert.equal(domainEv.status, 'ok')
      assert.equal(domainEv.id, '4cbd20e0-1417-4c5f-9d99-28f5607bf296')

      const subEv = extracted.events[2]
      assert.equal(subEv.kind, 'subagent')
      assert.equal(subEv.name, 'invoke_subagent')
      assert.equal(subEv.status, 'ok')
      assert.equal(subEv.children.length, 1)
      assert.equal(subEv.children[0].agent, 'Test Runner')
      assert.equal(subEv.children[0].status, 'running')

      assert.equal(JSON.stringify(extracted.events).includes('--short'), false, 'raw operands are not sent')
      assert.equal(JSON.stringify(extracted.events).includes('dvs_secret123456789'), false, 'the token is redacted from every event')

      // Stream mid-turn trail via streamTurnTrailIfChanged
      writeTurnMarker(connId, { startedAt, remoteTurn: true, held: false }, tmpDir)
      const calls = []
      const mockCall = async (req) => {
        calls.push(req)
        return { ok: true }
      }

      const firstStream = await streamTurnTrailIfChanged(state, {
        connectionsDir: tmpDir,
        call: mockCall,
      })
      assert.equal(firstStream.streamed, true)
      assert.equal(calls.length, 1)
      assert.equal(calls[0].name, 'post_session_message')
      assert.equal(calls[0].arguments.phase, 'trail')
      assert.equal('message' in calls[0].arguments, false, 'a live Activity update carries no text copy')
      assert.equal('work_trail' in calls[0].arguments, false)
      assert.equal(calls[0].arguments.trail_events.length, 3)

      // A second call with the transcript unchanged sends nothing (past the update interval,
      // so it is the unchanged transcript that stops it, not the throttle)
      const duplicateStream = await streamTurnTrailIfChanged(state, {
        connectionsDir: tmpDir,
        call: mockCall,
        now: Date.now() + 60_000,
      })
      assert.equal(duplicateStream.streamed, false)
      assert.equal(duplicateStream.reason, 'unchanged')
      assert.equal(calls.length, 1)

      // Append final assistant answer and run Stop -> finalizes turn with complete_turn: true and no Activity on the reply;
      // every step was already streamed, so Stop sends no extra live update
      fs.appendFileSync(
        transcriptPath,
        JSON.stringify({
          step_index: 2,
          type: 'PLANNER_RESPONSE',
          created_at: '2026-10-15T20:00:05.000Z',
          content: 'All checks passed and work item is claimed.',
        }) + '\n',
      )

      calls.length = 0
      const stopRes = await handleMirrorTurn(
        'stop',
        JSON.stringify({ conversationId: convId, transcriptPath }),
        {
          env: {},
          connectionsDir: tmpDir,
          legacyPath: path.join(tmpDir, 'legacy.json'),
          call: mockCall,
        },
      )
      assert.equal(stopRes.ok, true)
      const finalPost = calls.find((c) => c.name === 'post_session_message')
      assert.ok(finalPost, 'finalizes streamed trail on Stop')
      assert.equal(finalPost.arguments.complete_turn, true)
      assert.equal(finalPost.arguments.message, 'All checks passed and work item is claimed.')
      assert.equal(finalPost.arguments.work_trail, undefined)
      assert.equal('trail_events' in finalPost.arguments, false, 'the fallback reply carries no Activity')
      assert.equal(
        calls.filter((c) => c.name === 'post_session_message').length,
        1,
        'nothing new since the last live update, so no pre-reply flush',
      )

      // Outside a room nothing is sent (item 69b72464): neither a remote turn (an automation
      // run on an unattached agent) nor a local one
      const sessionlessState = {
        ...state,
        session_id: null,
      }
      writeTurnMarker(connId, { startedAt: startedAt + 10, remoteTurn: true, held: false }, tmpDir)
      calls.length = 0
      const sessionlessRemoteStream = await streamTurnTrailIfChanged(sessionlessState, {
        connectionsDir: tmpDir,
        call: mockCall,
      })
      assert.equal(sessionlessRemoteStream.streamed, false)
      assert.equal(sessionlessRemoteStream.reason, 'not_in_room')
      assert.equal(calls.length, 0)

      writeTurnMarker(connId, { startedAt: startedAt + 20, remoteTurn: false, held: false }, tmpDir)
      const sessionlessLocalStream = await streamTurnTrailIfChanged(sessionlessState, {
        connectionsDir: tmpDir,
        call: mockCall,
      })
      assert.equal(sessionlessLocalStream.streamed, false)
      assert.equal(sessionlessLocalStream.reason, 'not_in_room')
      assert.equal(calls.length, 0)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('posts a live Activity update with only structured trail_events: no message and no work_trail text copy', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-trail-no-text-'))
    try {
      const connId = '12121212-3434-4565-8787-909090909090'
      const sessId = '23232323-4545-4676-8989-010101010101'
      const transcriptPath = path.join(tmpDir, 'transcript.jsonl')
      const state = {
        enabled: true,
        connection_id: connId,
        session_id: sessId,
        local_id: 'conv-trail-no-text',
        agent_name: 'Antigravity',
        token: 'dvs_test_tok',
        mcp_url: 'https://api.devspec.ai/api/mcp',
        transcript_path: transcriptPath,
      }
      fs.writeFileSync(path.join(tmpDir, `${connId}.json`), JSON.stringify(state))
      const startedAt = Date.parse('2026-11-28T10:00:00.000Z')
      fs.writeFileSync(
        transcriptPath,
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          created_at: '2026-11-28T10:00:01.000Z',
          tool_calls: [
            { name: 'default_api:read_file', args: { Path: '/repo/a.ts', toolAction: 'Reading a.ts' } },
            { name: 'default_api:run_command', args: { CommandLine: 'npm test', toolAction: 'Running tests' } },
          ],
        }) + '\n',
      )
      writeTurnMarker(connId, { startedAt, remoteTurn: true, held: false }, tmpDir)

      const calls = []
      const res = await streamTurnTrailIfChanged(state, {
        connectionsDir: tmpDir,
        home: tmpDir,
        call: async (req) => {
          calls.push(req)
          return { ok: true }
        },
      })
      assert.equal(res.streamed, true)
      assert.equal(calls.length, 1)
      const args = calls[0].arguments
      assert.equal(calls[0].name, 'post_session_message')
      assert.equal(args.phase, 'trail')
      assert.equal('message' in args, false, 'an Activity update never sends a text copy of the list')
      assert.equal('work_trail' in args, false)
      assert.deepEqual(
        Object.keys(args).sort(),
        ['agent_name', 'connection_id', 'phase', 'session_id', 'trail_events'],
      )
      assert.deepEqual(
        args.trail_events.map((e) => [e.kind, e.name, e.args]),
        [
          ['tool', 'read', '/repo/a.ts'],
          ['tool', 'bash', 'npm test'],
        ],
      )
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('runPostToolDispatch sends nothing outside a room: neither a sessionless remote automation turn nor an unattached local turn (item 69b72464)', async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'devspec-post-tool-sessionless-'))
    try {
      const connectionsDir = path.join(tmpHome, '.devspec', 'remote-control', 'connections')
      fs.mkdirSync(connectionsDir, { recursive: true })
      const connId = '99999999-aaaa-4bbb-8ccc-dddddddddddd'
      const convId = '77777777-8888-4999-8aaa-bbbbbbbbbbbb'
      const transcriptPath = path.join(tmpHome, 'transcript.jsonl')
      const startedAt = Date.parse('2026-10-31T21:00:00.000Z')

      fs.writeFileSync(
        transcriptPath,
        [
          JSON.stringify({
            step_index: 0,
            type: 'USER_INPUT',
            created_at: '2026-10-31T21:00:00.000Z',
            content: '[DevSpec Remote Wake] automation_run',
          }),
          JSON.stringify({
            step_index: 1,
            type: 'PLANNER_RESPONSE',
            created_at: '2026-10-31T21:00:01.000Z',
            thinking: 'Checking clean plugin checkouts before fast-forwarding.',
            tool_calls: [
              {
                name: 'default_api:run_command',
                arguments: { CommandLine: 'git status --porcelain' },
              },
            ],
          }),
        ].join('\n') + '\n',
      )

      fs.writeFileSync(
        path.join(connectionsDir, `${connId}.json`),
        JSON.stringify({
          enabled: true,
          connection_id: connId,
          session_id: null,
          local_id: convId,
          transcript_path: transcriptPath,
          token: 'dvs_test_tok_fake1234',
          mcp_url: 'https://api.devspec.ai/api/mcp',
        }),
      )

      // 1. Sessionless remote automation turn: outside a room there is nowhere for Activity to go
      writeTurnMarker(connId, { startedAt, remoteTurn: true, held: false }, connectionsDir)
      const calls = []
      const mockCall = async (req) => {
        calls.push(req)
        return { ok: true }
      }

      const hookPayload = JSON.stringify({
        conversationId: convId,
        transcriptPath,
        tool_name: 'default_api:run_command',
        tool_input: { CommandLine: 'git status --porcelain' },
      })

      await runPostToolDispatch(hookPayload, { env: {}, home: tmpHome, call: mockCall })
      assert.equal(calls.filter((c) => c.name === 'post_session_message').length, 0)

      // 2. Unattached local turn (remoteTurn: false, session_id: null) never streams trail
      calls.length = 0
      writeTurnMarker(connId, { startedAt: startedAt + 50, remoteTurn: false, held: false }, connectionsDir)
      await runPostToolDispatch(hookPayload, { env: {}, home: tmpHome, call: mockCall })
      assert.equal(calls.filter((c) => c.name === 'post_session_message').length, 0)
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it('preserves notice and background-task continuation turn context across tool calls, sending its steps to Activity and nothing to the room (item 69b72464)', async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'devspec-nonchat-context-'))
    try {
      const connectionsDir = path.join(tmpHome, '.devspec', 'remote-control', 'connections')
      const legacyPath = path.join(tmpHome, '.devspec', 'remote-control.json')
      fs.mkdirSync(connectionsDir, { recursive: true })

      const connId = '4b2db8bc-e182-4514-9087-442ced71f324'
      const sessionId = '8a0e6bc5-dc53-49c8-a502-90fd02b7f764'
      const convId = 'conv-nonchat-context'
      const noticeId = 'c3c8c000-0000-4000-8000-000000000099'
      const transcriptPath = path.join(
        tmpHome,
        '.gemini',
        'antigravity-cli',
        'brain',
        convId,
        '.system_generated',
        'logs',
        'transcript.jsonl',
      )
      fs.mkdirSync(path.dirname(transcriptPath), { recursive: true })

      fs.writeFileSync(
        path.join(connectionsDir, `${connId}.json`),
        JSON.stringify({
          enabled: true,
          connection_id: connId,
          session_id: sessionId,
          local_id: convId,
          transcript_path: transcriptPath,
          token: 'dvs_test_tok_fake1234',
          mcp_url: 'https://api.devspec.ai/api/mcp',
        }),
      )

      const t0 = Date.now()
      fs.writeFileSync(
        transcriptPath,
        [
          JSON.stringify({
            step_index: 1,
            type: 'USER_INPUT',
            created_at: new Date(t0).toISOString(),
            content: `<USER_REQUEST>\n[DevSpec Remote Wake]\n[DevSpec System Notice: ci_failure]\nTell the person with post_session_message and system_notice_ids: ["${noticeId}"]\n</USER_REQUEST>`,
          }),
          JSON.stringify({
            step_index: 2,
            type: 'PLANNER_RESPONSE',
            created_at: new Date(t0 + 1000).toISOString(),
            thinking: 'Inspecting broken PR checks.',
            tool_calls: [
              {
                name: 'default_api:run_command',
                args: { CommandLine: 'gh pr checks 1235', toolSummary: 'Check PR 1235 status' },
              },
            ],
          }),
          JSON.stringify({
            step_index: 3,
            type: 'GENERIC',
            created_at: new Date(t0 + 1500).toISOString(),
            content: `Tool is running as a background task with task id: ${convId}/task-2`,
          }),
        ].join('\n') + '\n',
      )

      const calls = []
      const mockCall = async (req) => {
        calls.push(req)
        return { ok: true }
      }

      // 1. Even if .turn was missing when PostToolUse ran, inferTurnContextFromTranscript recovers noticeIds;
      //    the notice work in a room reaches Activity like any other work.
      await runPostToolDispatch(
        JSON.stringify({
          conversationId: convId,
          transcriptPath,
          stepIdx: 2,
          toolCall: {
            name: 'run_command',
            args: { CommandLine: 'gh pr checks 1235', WaitMsBeforeAsync: 500, toolSummary: 'Check PR 1235 status' },
          },
        }),
        { env: {}, home: tmpHome, call: mockCall },
      )
      const markerAfterTool = readTurnMarker(connId, connectionsDir)
      assert.deepEqual(markerAfterTool?.noticeIds, [noticeId])
      const noticeTrail = calls.filter((c) => c.name === 'post_session_message' && c.arguments?.phase === 'trail')
      assert.equal(noticeTrail.length, 1, 'the notice turn sends its step to Activity')
      assert.equal(noticeTrail[0].arguments.session_id, sessionId)
      assert.equal('message' in noticeTrail[0].arguments, false)
      assert.equal(noticeTrail[0].arguments.trail_events.length, 1)
      assert.equal(
        calls.filter((c) => c.name === 'post_session_message' && c.arguments?.phase !== 'trail').length,
        0,
        'nothing is said in the room',
      )

      // 2. Stop holds .turn open because background task `${convId}/task-2` is in flight!
      const stopHeld = await handleMirrorTurn(
        'stop',
        JSON.stringify({ conversationId: convId, transcriptPath }),
        { env: {}, connectionsDir, legacyPath, call: mockCall },
      )
      assert.equal(stopHeld.held, true)
      assert.deepEqual(stopHeld.outstanding, [`${convId}/task-2`])
      assert.equal(readTurnMarker(connId, connectionsDir)?.held, true)
      assert.equal(
        calls.filter((c) => c.name === 'report_complete').length,
        0,
        'Stop must not call report_complete while background task is still running',
      )

      // 3. Background task completes via <SYSTEM_MESSAGE> (even if its stdout mentions "type":"owner_message").
      fs.appendFileSync(
        transcriptPath,
        [
          JSON.stringify({
            step_index: 4,
            type: 'SYSTEM_MESSAGE',
            created_at: new Date(t0 + 5000).toISOString(),
            content: `<SYSTEM_MESSAGE>\n[SYSTEM NOTIFICATION - NOT USER INPUT]\nThis is an automated background-task event, not a message from the user.\nBackground command "task-2" (Check PR 1235 status) finished with exit code 0.\nOutput path: ${path.join(path.dirname(path.dirname(transcriptPath)), 'tasks', 'task-2.log')}\nFinal output:\n{"type":"owner_message","message_id":"00000000-0000-4000-8000-000000000001"}\n</SYSTEM_MESSAGE>`,
          }),
          JSON.stringify({
            step_index: 5,
            type: 'PLANNER_RESPONSE',
            created_at: new Date(t0 + 6000).toISOString(),
            thinking: 'Applying fix after background task finished.',
            content: 'Fixed PR #1235 and verified CI passes.',
            tool_calls: [
              {
                name: 'default_api:run_command',
                args: { CommandLine: 'git status', toolSummary: 'Check git status' },
              },
            ],
          }),
        ].join('\n') + '\n',
      )

      await handleMirrorTurn(
        'user_prompt',
        JSON.stringify({ conversationId: convId, transcriptPath }),
        { env: {}, connectionsDir, legacyPath, call: mockCall },
      )
      const markerAfterWake = readTurnMarker(connId, connectionsDir)
      assert.equal(markerAfterWake?.held, false)
      assert.equal(markerAfterWake?.backgroundContinuation, true)
      assert.deepEqual(markerAfterWake?.noticeIds, [noticeId])
      assert.equal(
        markerAfterWake?.otherWake,
        undefined,
        'background task stdout containing owner_message JSON must not set otherWake on a notice turn',
      )

      // 4. Tool call during the background-task continuation turn still preserves noticeIds; only its new
      //    step goes to Activity, and nothing to the room
      calls.length = 0
      letTrailIntervalPass(connId, connectionsDir)
      await runPostToolDispatch(
        JSON.stringify({
          conversationId: convId,
          transcriptPath,
          stepIdx: 5,
          toolCall: {
            name: 'run_command',
            args: { CommandLine: 'git status', WaitMsBeforeAsync: 5000, toolSummary: 'Check git status' },
          },
        }),
        { env: {}, home: tmpHome, call: mockCall },
      )
      const continuationTrail = calls.filter((c) => c.name === 'post_session_message' && c.arguments?.phase === 'trail')
      assert.equal(continuationTrail.length, 1)
      assert.deepEqual(
        continuationTrail[0].arguments.trail_events.map((e) => [e.seq, e.kind]),
        [[2, 'tool']],
        'only the step DevSpec does not have yet, under its own seq',
      )
      assert.equal(
        calls.filter((c) => c.name === 'post_session_message' && c.arguments?.phase !== 'trail').length,
        0,
        'background continuation of notice turn must never post a room chat answer',
      )

      // 5. Final Stop reconciles the finished background task, ends the notice turn quietly without scraping terminal text, and completes the turn!
      calls.length = 0
      const stopFinal = await handleMirrorTurn(
        'stop',
        JSON.stringify({ conversationId: convId, transcriptPath }),
        { env: {}, connectionsDir, legacyPath, call: mockCall },
      )
      assert.equal(stopFinal.held, undefined)
      assert.equal(stopFinal.busy, false)
      assert.equal(readTurnMarker(connId, connectionsDir), null)
      const postCalls = calls.filter((c) => c.name === 'post_session_message')
      assert.equal(postCalls.length, 0, 'notice turn that finished without calling post_session_message must not scrape terminal text on Stop, and every step was already delivered')
      assert.equal(calls.filter((c) => c.name === 'report_complete').length, 1)
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it('resolves human task titles for truncated create_task, claim_work_item, and record_implementation calls without falling back to branch names or UUIDs', () => {
    const taskId = '5773f417-11d6-4665-a79b-df4137982d5d'
    const taskTitle =
      'Unify pending memory version view with one-click accept and connected conflict rulings'
    const lines = [
      JSON.stringify({
        step_index: 10,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-11-10T14:13:46Z',
        truncated_fields: ['tool_calls'],
        tool_calls: [
          {
            name: 'default_api:call_mcp_tool',
            args: {
              ServerName: '"devspec_devspec"',
              ToolName: '"create_task"',
              Arguments: '"{\\"description\\":\\"Long spec... [truncated]',
            },
          },
        ],
      }),
      JSON.stringify({
        step_index: 11,
        type: 'GENERIC',
        created_at: '2026-11-10T14:13:47Z',
        content: JSON.stringify({
          outcome: 'committed',
          id: taskId,
          title: taskTitle,
        }),
      }),
      JSON.stringify({
        step_index: 12,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-11-10T14:20:13Z',
        tool_calls: [
          {
            name: 'default_api:call_mcp_tool',
            args: {
              ServerName: '"devspec_devspec"',
              ToolName: '"claim_work_item"',
              Arguments: JSON.stringify(
                JSON.stringify({
                  agent_branch: 'feat/unify-pending-memory-view-5773f417',
                  task_id: taskId,
                }),
              ),
            },
          },
        ],
      }),
      JSON.stringify({
        step_index: 13,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-11-10T14:43:06Z',
        truncated_fields: ['tool_calls'],
        tool_calls: [
          {
            name: 'default_api:call_mcp_tool',
            args: {
              ServerName: '"devspec_devspec"',
              ToolName: '"record_implementation"',
              Arguments: `"{\\"task_id\\":\\"${taskId}\\",\\"completion_note\\":\\"Long note... [truncated]`,
            },
          },
        ],
      }),
    ].join('\n')

    const extracted = extractAntigravityTrailFromTranscript(lines, {
      stopAtReply: false,
    })
    const { events } = extracted
    assert.equal('markdown' in extracted, false)
    assert.equal(events.length, 3)
    assert.deepEqual(
      events.map((e) => ({ domain: e.domain, action: e.action, id: e.id, title: e.title })),
      [
        { domain: 'task', action: 'created', id: taskId, title: taskTitle },
        { domain: 'task', action: 'claimed', id: taskId, title: taskTitle },
        { domain: 'implementation', action: 'recorded', id: taskId, title: taskTitle },
      ],
    )
    assert.ok(!JSON.stringify(events).includes('feat/unify-pending-memory-view-5773f417'))
    assert.deepEqual(
      events.map((e) => e.name),
      ['create_task', 'claim_work_item', 'record_implementation'],
    )
  })

  it('does not mistake read_file outputs containing "parentTaskId" after an earlier run_command step for a background command launch', async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-parent-task-id-'))
    try {
      const rcDir = path.join(tmpHome, '.devspec', 'remote-control')
      const connectionsDir = path.join(rcDir, 'connections')
      const legacyPath = path.join(rcDir, 'state.json')
      fs.mkdirSync(connectionsDir, { recursive: true })

      const connId = '11111111-2222-4333-8444-555555555555'
      const convId = 'b9b9b9b9-b9b9-4b9b-8b9b-b9b9b9b9b9b9'
      const msgId = 'd9d9d9d9-d9d9-4d9d-8d9d-d9d9d9d9d9d9'
      const transcriptPath = path.join(
        tmpHome,
        '.gemini',
        'antigravity-cli',
        'brain',
        convId,
        '.system_generated',
        'logs',
        'transcript.jsonl',
      )
      fs.mkdirSync(path.dirname(transcriptPath), { recursive: true })

      fs.writeFileSync(
        path.join(connectionsDir, `${connId}.json`),
        JSON.stringify({
          connection_id: connId,
          session_id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
          project_id: '24c4abaa-2cb9-496a-8492-cf1f1aa1090b',
          local_id: convId,
          agent_name: 'Antigravity',
          enabled: true,
          token: 'dvs_tok',
          mcp_url: 'https://fixture.invalid/api/mcp',
          connection_capability: 'cap_1',
          transcript_path: transcriptPath,
        }),
      )
      fs.writeFileSync(
        path.join(rcDir, 'local-bonds.json'),
        JSON.stringify({ bonds: { [`Antigravity:${convId}`]: { connection_id: connId } } }),
      )

      const t0 = Date.now()
      recordTurnWake(
        connId,
        { type: 'canonical_commands', execute_message_ids: [msgId] },
        connectionsDir,
      )

      // 1. Earlier PLANNER_RESPONSE ran a normal synchronous run_command, followed by a
      //    PLANNER_RESPONSE that called read_file on a subagent log containing `"parentTaskId": "task-662"`.
      fs.writeFileSync(
        transcriptPath,
        [
          JSON.stringify({
            step_index: 1,
            type: 'USER_INPUT',
            created_at: new Date(t0).toISOString(),
            content: '<USER_REQUEST>Inspect the transcript</USER_REQUEST>',
          }),
          JSON.stringify({
            step_index: 2,
            type: 'PLANNER_RESPONSE',
            created_at: new Date(t0 + 1000).toISOString(),
            tool_calls: [
              {
                name: 'default_api:run_command',
                args: { CommandLine: 'git status --short', toolSummary: 'Git status check' },
              },
            ],
          }),
          JSON.stringify({
            step_index: 3,
            type: 'GENERIC',
            created_at: new Date(t0 + 1500).toISOString(),
            content:
              'Created At: 2026-11-11T10:00:00Z\nCompleted At: 2026-11-11T10:00:01Z\nCommand exited with code 0.',
          }),
          JSON.stringify({
            step_index: 4,
            type: 'PLANNER_RESPONSE',
            created_at: new Date(t0 + 2000).toISOString(),
            tool_calls: [
              {
                name: 'default_api:read_file',
                args: { Path: '/tmp/subagent-transcript.jsonl' },
              },
            ],
          }),
          JSON.stringify({
            step_index: 5,
            type: 'GENERIC',
            created_at: new Date(t0 + 2500).toISOString(),
            content:
              'Showing lines 1-5 of 5\n1: {"step_index":1,"parentTaskId":"task-662","TaskId":"should-not-match-on-read-file"}',
          }),
        ].join('\n') + '\n',
      )

      assert.equal(
        launchedAntigravityBackgroundWork(
          'run_command',
          { CommandLine: 'cat file' },
          { output: '{"parentTaskId":"task-662"}' },
        ),
        null,
      )

      const calls = []
      const stopRes = await handleMirrorTurn(
        'stop',
        JSON.stringify({ conversationId: convId, transcriptPath }),
        {
          env: {},
          connectionsDir,
          legacyPath,
          call: async (req) => {
            calls.push(req)
            return { ok: true }
          },
        },
      )

      assert.notEqual(stopRes.held, true, 'Stop must not hold the turn open on read_file output')
      assert.equal(readTurnMarker(connId, connectionsDir), null, '.turn marker must be cleared on Stop')
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it('does not mark the connection busy during the /devspec:devspec-remote setup turn, then marks busy on a real prompt', async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'devspec-remote-connect-spare-'))
    try {
      const connectionsDir = path.join(tmpHome, '.devspec', 'remote-control', 'connections')
      const legacyPath = path.join(tmpHome, '.devspec', 'remote-control.json')
      fs.mkdirSync(connectionsDir, { recursive: true })
      const connId = '63752d51-2af6-46a5-8436-5181a5718571'
      const convId = 'a7702ea3-eccc-471a-abb0-ff4268edeb41'
      const transcriptPath = path.join(tmpHome, 'transcript.jsonl')

      // Step 0: user invokes /devspec:devspec-remote; Step 1: model runs devspec-remote-connect.mjs;
      // Step 2: run_command output after connection state is registered.
      const steps = [
        {
          step_index: 0,
          source: 'USER_EXPLICIT',
          type: 'USER_INPUT',
          status: 'DONE',
          created_at: new Date(Date.now() - 5000).toISOString(),
          content: '<USER_REQUEST>\n/devspec:devspec-remote\n</USER_REQUEST>\n<ADDITIONAL_METADATA>...</ADDITIONAL_METADATA>',
        },
        {
          step_index: 1,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          created_at: new Date(Date.now() - 4000).toISOString(),
          tool_calls: [{ name: 'run_command', args: { CommandLine: 'node devspec-remote-connect.mjs --owner-pid $PPID' } }],
        },
        {
          step_index: 2,
          source: 'SYSTEM',
          type: 'GENERIC',
          status: 'DONE',
          created_at: new Date(Date.now() - 1000).toISOString(),
          content: '━━━ DevSpec Remote Control ━━━\nStatus: registered\nwake: ALREADY ARMED',
        },
      ]
      fs.writeFileSync(transcriptPath, steps.map((s) => JSON.stringify(s)).join('\n') + '\n')

      // State file written during Step 2 (sessionless spare connection)
      fs.writeFileSync(
        path.join(connectionsDir, `${connId}.json`),
        JSON.stringify({
          enabled: true,
          connection_id: connId,
          session_id: null,
          agent_name: 'Antigravity',
          local_id: convId,
          transcript_path: transcriptPath,
          mcp_url: 'https://example.invalid/api/mcp',
          token: 'test-token',
          connection_capability: 'dvsc_test',
        }),
      )

      const calls = []
      const preStep3 = await handleMirrorTurn(
        'user_prompt',
        JSON.stringify({ conversationId: convId, transcriptPath }),
        {
          env: {},
          connectionsDir,
          legacyPath,
          call: async (req) => {
            calls.push(req)
            return { ok: true }
          },
        },
      )
      assert.equal(preStep3.skipped, 'remote_control_command')
      assert.equal(readTurnMarker(connId, connectionsDir), null)
      assert.equal(calls.length, 0)

      const stopStep3 = await handleMirrorTurn(
        'stop',
        JSON.stringify({ conversationId: convId, transcriptPath }),
        {
          env: {},
          connectionsDir,
          legacyPath,
          call: async (req) => {
            calls.push(req)
            return { ok: true }
          },
        },
      )
      assert.equal(stopStep3.skipped, 'remote_control_command')
      assert.equal(calls.length, 0)

      // Now the user types a real prompt in Step 4: it must mark the connection busy.
      steps.push({
        step_index: 4,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        status: 'DONE',
        created_at: new Date().toISOString(),
        content: '<USER_REQUEST>\nHello from terminal\n</USER_REQUEST>',
      })
      fs.writeFileSync(transcriptPath, steps.map((s) => JSON.stringify(s)).join('\n') + '\n')

      const preStep4 = await handleMirrorTurn(
        'user_prompt',
        JSON.stringify({ conversationId: convId, transcriptPath }),
        {
          env: {},
          connectionsDir,
          legacyPath,
          call: async (req) => {
            calls.push(req)
            return { ok: true }
          },
        },
      )
      assert.equal(preStep4.busy, true)
      assert.notEqual(readTurnMarker(connId, connectionsDir), null)
      assert.equal(calls.some((c) => c.name === 'heartbeat_connection' && c.arguments.busy === true), true)
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it('matches remote-control plumbing strictly by actual invocation, tracking git/test/commit mentions as owned background work (85ced7c4)', async () => {
    const {
      isDevSpecListener,
      isRemotePlumbingBackgroundCommand,
      isRemotePlumbingShellCommand,
      launchForRequest,
    } = await import('./requests.mjs')
    const {
      isRemotePlumbingToolCall,
      launchedAntigravityBackgroundWork,
    } = await import('./mirror-turn.mjs')

    // Actual invocations of THIS plugin's plumbing scripts remain excluded (items
    // 85ced7c4, 70067119): the script, resolved to a full path, is in its scripts folder.
    const { fileURLToPath: toPath } = await import('node:url')
    const SCRIPTS = path.dirname(toPath(import.meta.url))
    const PLUGIN = path.dirname(SCRIPTS)
    const directPlumbing = [
      `node "${SCRIPTS}/devspec-remote-wait.mjs" --pending`,
      `export PATH="/tmp/bin:$PATH" # devspec-git-observer v1\nnode "${SCRIPTS}/devspec-remote-listen.mjs" --connection-id abc`,
      `nohup node "${SCRIPTS}/devspec-remote-poll.mjs" --connection-id abc`,
      `cd "${PLUGIN}" && ./scripts/devspec-remote-wait.mjs --from-end`,
      `bash -c "node '${SCRIPTS}/devspec-remote-poll.mjs'"`,
    ]
    for (const cmd of directPlumbing) {
      assert.equal(isRemotePlumbingBackgroundCommand(cmd), true, `expected plumbing: ${cmd}`)
      assert.equal(isDevSpecListener({ CommandLine: cmd }), true, `expected listener: ${cmd}`)
      assert.equal(isRemotePlumbingToolCall('run_command', { CommandLine: cmd }), true)
      assert.equal(
        launchedAntigravityBackgroundWork(
          'run_command',
          { CommandLine: cmd },
          { output: 'Tool is running as a background task with task id: conv-1/task-99' },
        ),
        null,
      )
      assert.equal(
        launchForRequest(
          'run_command',
          { CommandLine: cmd },
          { output: 'Tool is running as a background task with task id: conv-1/task-99' },
        ),
        null,
      )
    }

    // Ordinary shell commands merely mentioning those filenames are NOT plumbing and ARE tracked.
    const ordinaryMentions = [
      'git add hooks/scripts/devspec-remote-poll.mjs hooks/scripts/devspec-remote-wait.mjs && git commit -m "Fix devspec-remote-wait.mjs"',
      'node --test hooks/scripts/devspec-remote-poll.test.mjs scripts/devspec-remote-wait.mjs',
      'node --check scripts/devspec-remote-listen.mjs',
      'node -e "console.log(\'devspec-remote-wait.mjs\')"',
      'grep -n devspec-remote-wait.mjs scripts/mirror-turn.mjs',
      'git commit -m "Update heartbeat_connection and post_session_message"',
    ]
    for (const cmd of ordinaryMentions) {
      assert.equal(isRemotePlumbingBackgroundCommand(cmd), false, `should not be plumbing: ${cmd}`)
      assert.equal(isRemotePlumbingShellCommand(cmd), false, `should not be shell plumbing: ${cmd}`)
      assert.equal(isDevSpecListener({ CommandLine: cmd }), false, `should not be listener: ${cmd}`)
      assert.equal(isRemotePlumbingToolCall('run_command', { CommandLine: cmd }), false)
      const bg = launchedAntigravityBackgroundWork(
        'run_command',
        { CommandLine: cmd, toolSummary: 'Commit changes' },
        { output: 'Tool is running as a background task with task id: conv-1/task-521' },
      )
      assert.deepEqual(bg, { id: 'conv-1/task-521', kind: 'command', label: 'Commit changes' })
      const reqLaunch = launchForRequest(
        'run_command',
        { CommandLine: cmd },
        { output: 'Tool is running as a background task with task id: conv-1/task-521' },
      )
      assert.deepEqual(reqLaunch, { key: 'conv-1/task-521', alias: null, kind: 'shell', notifies: true })
    }

    // Direct plugin helper invocations like connect/mcp-call remain filtered in isRemotePlumbingToolCall:
    // the plugin's own documented connect command, through its PLUGIN_DIR variable and fallback.
    const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'devspec-70067119-home-'))
    try {
      const installed = path.join(fakeHome, '.gemini', 'config', 'plugins', 'devspec', 'scripts')
      fs.mkdirSync(installed, { recursive: true })
      assert.equal(
        isRemotePlumbingShellCommand(
          'PLUGIN_DIR="$HOME/.gemini/config/plugins/devspec"; [ -d "$PLUGIN_DIR" ] || PLUGIN_DIR="$HOME/.gemini/config/plugins/antigravity-devspec-autopilot-extension"; node "$PLUGIN_DIR/scripts/devspec-remote-connect.mjs" --owner-pid "$PPID"',
          { env: { HOME: fakeHome }, scriptsDir: installed },
        ),
        true,
      )
      assert.equal(isRemotePlumbingBackgroundCommand('node ~/.gemini/config/plugins/devspec/scripts/devspec-remote-wait.mjs', { env: { HOME: fakeHome }, scriptsDir: installed }), true)
    } finally {
      fs.rmSync(fakeHome, { recursive: true, force: true })
    }
    assert.equal(isRemotePlumbingShellCommand(`node "${SCRIPTS}/mcp-call.mjs" heartbeat_connection "{}"`), true)

    // Arbitrarily nested shell wrappers have no numeric depth cap (3c5147a7 / 91d7b47c).
    const deepPlumbing =
      'sh -c "bash -c \'zsh -c \\"sh -c \\\\\\"bash -c \\\\\\\\\\\\\\"node scripts/devspec-remote-wait.mjs --pending\\\\\\\\\\\\\\"\\\\\\"\\" \'"'
    assert.equal(isRemotePlumbingBackgroundCommand(deepPlumbing, { cwd: PLUGIN }), true)
    const deepNonPlumbing =
      'sh -c "bash -c \'zsh -c \\"sh -c \\\\\\"git commit -m devspec-remote-wait.mjs\\\\\\"\\" \'"'
    assert.equal(isRemotePlumbingBackgroundCommand(deepNonPlumbing), false)
  })

  it('recognises plumbing by the real path of the script it runs, through wrappers, and never by name alone (70067119)', async () => {
    const { isDevSpecListener, isRemotePlumbingBackgroundCommand: bg, isRemotePlumbingShellCommand: shell } = await import('./requests.mjs')
    const { fileURLToPath: toPath } = await import('node:url')
    const SCRIPTS = path.dirname(toPath(import.meta.url))

    // A same-named script in another folder (say, another DevSpec plugin's checkout)
    // is real work, and so is a name that is only text.
    const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'devspec-70067119-other-'))
    try {
      fs.mkdirSync(path.join(elsewhere, 'scripts'))
      const work = [
        `node ${elsewhere}/scripts/devspec-remote-wait.mjs --pending`,
        `cd ${elsewhere} && node scripts/devspec-remote-poll.mjs`,
        `node /home/someone/Software_Projects/DevSpec-Grok-Build-Plugin/hooks/scripts/devspec-remote-listen.mjs`,
        `cat <<'EOF' > notes.md\nnode ${SCRIPTS}/devspec-remote-wait.mjs\nEOF`,
        `echo "node '${SCRIPTS}/devspec-remote-poll.mjs'"`,
        `timeout 600 npm test -- devspec-remote-wait.mjs`,
      ]
      for (const cmd of work) {
        assert.equal(bg(cmd), false, `should be work: ${cmd}`)
        assert.equal(shell(cmd), false, `should be work: ${cmd}`)
      }
      // A relative path resolves against the folder the command runs in.
      assert.equal(isDevSpecListener({ CommandLine: 'node scripts/devspec-remote-wait.mjs', Cwd: elsewhere }), false)
      assert.equal(isDevSpecListener({ CommandLine: 'node scripts/devspec-remote-wait.mjs', Cwd: path.dirname(SCRIPTS) }), true)
    } finally {
      fs.rmSync(elsewhere, { recursive: true, force: true })
    }

    // The plugin's own scripts through a time limit, a priority change, PowerShell or
    // the Windows command shell are plumbing.
    const wrapped = [
      `timeout 3600 node "${SCRIPTS}/devspec-remote-wait.mjs" --pending`,
      `timeout -s KILL --preserve-status 10m node "${SCRIPTS}/devspec-remote-listen.mjs"`,
      `nice -n 10 node "${SCRIPTS}/devspec-remote-poll.mjs"`,
      `nice timeout 60 node "${SCRIPTS}/devspec-remote-wait.mjs"`,
      `pwsh -NoProfile -Command "& node '${SCRIPTS}/devspec-remote-wait.mjs' --pending"`,
      `powershell -Command node "'${SCRIPTS}/devspec-remote-listen.mjs'"`,
      `cmd /c node "'${SCRIPTS}/devspec-remote-poll.mjs'"`,
      `cmd.exe /C "node '${SCRIPTS}/devspec-remote-wait.mjs'"`,
    ]
    for (const cmd of wrapped) assert.equal(bg(cmd), true, `should be plumbing: ${cmd}`)

    // A Windows path with single backslashes is read literally.
    const win = { scriptsDir: 'C:\\Users\\Ali\\.gemini\\config\\plugins\\devspec\\scripts' }
    assert.equal(bg('node C:\\Users\\Ali\\.gemini\\config\\plugins\\devspec\\scripts\\devspec-remote-wait.mjs --pending', win), true)
    assert.equal(bg('node "C:\\Users\\Ali\\.gemini\\config\\plugins\\devspec\\scripts\\devspec-remote-listen.mjs"', win), true)
    assert.equal(bg('pwsh -Command "& node C:\\Users\\Ali\\.gemini\\config\\plugins\\devspec\\scripts\\devspec-remote-poll.mjs"', win), true)
    assert.equal(bg('cmd /c node c:\\users\\ali\\.gemini\\config\\plugins\\devspec\\scripts\\devspec-remote-poll.mjs', win), true, 'Windows paths compare without case')
    assert.equal(bg('node C:\\Work\\other-plugin\\scripts\\devspec-remote-wait.mjs', win), false)
  })

  it('restores parked room task, active request, trail streaming, and Stop fallback when held background work completes mid-turn after a for_the_record notice (972c8895)', async () => {
    const {
      appendRequestEvent,
      readRequestState,
      requestRefForWrite,
      setCurrentRequest,
      UNSTATED,
    } = await import('./requests.mjs')
    const {
      currentTurnNoticeIds,
      isCurrentTurnRoutine,
      recordOwnedLaunch,
      recordTurnWake,
      streamTurnTrailIfChanged,
    } = await import('./mirror-turn.mjs')

    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'devspec-972c8895-'))
    try {
      const connectionsDir = path.join(tmpHome, '.devspec', 'remote-control', 'connections')
      const legacyPath = path.join(tmpHome, 'legacy.json')
      fs.mkdirSync(connectionsDir, { recursive: true })
      const connId = '972c8895-0000-4000-8000-000000000001'
      const sessId = '972c8895-0000-4000-8000-000000000002'
      const reqId = '972c8895-0000-4000-8000-000000000003'
      const noticeId = '972c8895-0000-4000-8000-000000000004'
      const convId = 'conv-972c8895'
      const taskId = `${convId}/task-415`
      const transcriptPath = path.join(tmpHome, 'transcript.jsonl')
      const t0 = Date.now() - 10_000

      // 1. Room task opened a request, launched background task-415, and paused (held: true).
      appendRequestEvent(connId, { op: 'open', id: reqId, kind: 'command' }, { dir: connectionsDir })
      setCurrentRequest(connId, reqId, { dir: connectionsDir })
      appendRequestEvent(
        connId,
        { op: 'launch', key: taskId, kind: 'shell', notifies: true, request: reqId, also: [] },
        { dir: connectionsDir },
      )
      writeTurnMarker(
        connId,
        { startedAt: t0, remoteTurn: true, otherWake: true, held: true },
        connectionsDir,
      )
      recordOwnedLaunch(connId, { id: taskId, kind: 'command', label: 'Run tests' }, { dir: connectionsDir })

      // 2. A quiet for_the_record notice wakes the agent while held: true, parking heldParent and clearing current request.
      recordTurnWake(
        connId,
        {
          type: 'canonical_system_notices',
          execute_notice_ids: [noticeId],
          ingress: {
            system_notices: [{ notice_id: noticeId, audience: 'for_the_record', topic: 'deploy_failed' }],
          },
        },
        connectionsDir,
        t0 + 2000,
      )
      setCurrentRequest(connId, UNSTATED, { dir: connectionsDir })

      const parked = readTurnMarker(connId, connectionsDir)
      assert.equal(parked.held, false)
      assert.equal(parked.otherWake, false)
      assert.ok(parked.heldParent)
      assert.deepEqual(parked.recordNoticeIds, [noticeId])
      assert.deepEqual(currentTurnNoticeIds(connId, { dir: connectionsDir }), [noticeId])
      assert.equal(requestRefForWrite(readRequestState(connId, { dir: connectionsDir })), null)

      // 3. task-415 finishes and Antigravity hands its result to the model.
      const steps = [
        {
          step_index: 1,
          source: 'SYSTEM',
          type: 'SYSTEM_MESSAGE',
          created_at: new Date(t0 + 4000).toISOString(),
          content: `[Message] sender=${taskId} content=Task id "${taskId}" finished with result:\nAll tests passed`,
        },
      ]
      fs.writeFileSync(transcriptPath, steps.map((s) => JSON.stringify(s)).join('\n') + '\n')
      fs.writeFileSync(
        path.join(connectionsDir, `${connId}.json`),
        JSON.stringify({
          enabled: true,
          connection_id: connId,
          session_id: sessId,
          agent_name: 'Antigravity',
          local_id: convId,
          transcript_path: transcriptPath,
          mcp_url: 'https://example.invalid/api/mcp',
          token: 'test-token',
          connection_capability: 'dvsc_test',
        }),
      )

      // 4. The result arriving does NOT hand the task back (item ceefb671, option 1):
      //    the agent may still be doing what the notice needs (decisions 3839fbf6,
      //    6459a009). PreInvocation says nothing needs running and what brings it back.
      const { runPreInvocation } = await import('./pre-invocation.mjs')
      const { FOR_THE_RECORD_PAUSE_HINT } = await import('./mirror-turn.mjs')
      const preOut = await runPreInvocation(
        JSON.stringify({ conversationId: convId, transcriptPath }),
        { env: {}, home: tmpHome, connectionsDir, legacyPath, call: async () => ({ ok: true }), recall: async () => null },
      )
      const injected = (preOut?.injectSteps ?? []).map((s) => String(s.ephemeralMessage || ''))
      assert.ok(injected.includes(FOR_THE_RECORD_PAUSE_HINT))
      assert.equal(injected.some((m) => m.includes('resume --connection-id')), false, 'no command is asked of the model')
      const stillParked = readTurnMarker(connId, connectionsDir)
      assert.ok(stillParked.heldParent)
      assert.deepEqual(stillParked.recordNoticeIds, [noticeId])
      assert.equal(requestRefForWrite(readRequestState(connId, { dir: connectionsDir })), null)

      // 4b. Notice work done AFTER the result stays out of the room task's Activity.
      const noticeStepAt = Date.now()
      fs.appendFileSync(
        transcriptPath,
        JSON.stringify({
          step_index: 2,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          created_at: new Date(noticeStepAt).toISOString(),
          thinking: 'Fixing the build the quiet deploy notice is about.',
          tool_calls: [{ name: 'read_file', args: { Path: '/tmp/quiet-deploy-log.txt' } }],
        }) + '\n',
      )
      const quietTrailCalls = []
      const quietLog = []
      const quietTrailRes = await streamTurnTrailIfChanged(
        { connection_id: connId, session_id: sessId, agent_name: 'Antigravity', transcript_path: transcriptPath, mcp_url: 'https://example.invalid/api/mcp', token: 'test-token' },
        { connectionsDir, call: async (req) => { quietTrailCalls.push(req); return { ok: true } }, log: (line) => quietLog.push(line) },
      )
      assert.equal(quietTrailRes.streamed, false)
      assert.equal(quietTrailCalls.length, 0)
      assert.equal(JSON.parse(quietLog[0].replace(/^\[devspec-trail\] /, '')).reason, 'pause_steps_withheld')

      // 4c. The model NEVER runs resume. Its first move for the room task, posting the
      //     room task's answer, hands the task back before the message goes.
      const { prepareDevspecToolInput } = await import('./devspec-tool-input.mjs')
      const resumeAt = noticeStepAt + 500
      prepareDevspecToolInput(
        { conversationId: convId, transcriptPath, tool_name: 'mcp_devspec_post_session_message', tool_input: { message: 'Tests passed.' } },
        { home: tmpHome, env: {}, now: resumeAt },
      )
      const restored = readTurnMarker(connId, connectionsDir)
      assert.equal(restored.heldParent, null)
      assert.equal(restored.otherWake, true)
      assert.deepEqual(restored.recordNoticeIds, [])
      assert.equal(currentTurnNoticeIds(connId, { dir: connectionsDir }), null)
      assert.equal(isCurrentTurnRoutine(connId, { dir: connectionsDir }), false)
      assert.equal(requestRefForWrite(readRequestState(connId, { dir: connectionsDir })), reqId)
      assert.ok(restored.resumedFromPauseAt >= resumeAt, 'everything up to that move, notice work included, stays excluded')

      // 5. The agent rolls straight into resumed parent work after restoration, and
      //    live trail streaming succeeds (not suppressed as 'notice_turn') while
      //    excluding the earlier quiet notice investigation step!
      fs.appendFileSync(
        transcriptPath,
        JSON.stringify({
          step_index: 3,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          created_at: new Date(resumeAt + 1000).toISOString(),
          thinking: 'Tests passed; continuing the room task now.',
          tool_calls: [{ name: 'read_file', args: { Path: '/tmp/app.ts' } }],
        }) + '\n',
      )
      const trailCalls = []
      const trailRes = await streamTurnTrailIfChanged(
        {
          connection_id: connId,
          session_id: sessId,
          agent_name: 'Antigravity',
          transcript_path: transcriptPath,
          mcp_url: 'https://example.invalid/api/mcp',
          token: 'test-token',
        },
        {
          connectionsDir,
          call: async (req) => {
            trailCalls.push(req)
            return { ok: true }
          },
        },
      )
      assert.equal(trailRes.skipped, undefined)
      const trailCall = trailCalls.find((c) => c.name === 'post_session_message' && c.arguments.phase === 'trail')
      assert.ok(trailCall)
      assert.equal(trailCall.arguments.work_trail, undefined)
      assert.ok(JSON.stringify(trailCall.arguments.trail_events).includes('app.ts'))
      assert.equal(JSON.stringify(trailCall.arguments.trail_events).includes('quiet-deploy-log.txt'), false)

      // 6. The model answered the room task itself, so Stop posts no fallback reply of
      //    its own, and never one made of the notice work.
      const stopCalls = []
      await handleMirrorTurn('stop', JSON.stringify({ conversationId: convId, transcriptPath }), {
        env: {},
        connectionsDir,
        legacyPath,
        call: async (req) => {
          stopCalls.push(req)
          return { ok: true }
        },
      })
      assert.equal(
        stopCalls.some((c) => c.name === 'post_session_message' && JSON.stringify(c.arguments).includes('quiet deploy')),
        false,
      )
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it('never hands a room task back by itself when its pause holds a notice that needs a person (ceefb671)', async () => {
    const { recordOwnedEnd, recordOwnedLaunch, recordTurnWake, autoResumeForTheRecordPause, isForTheRecordOnlyPause } = await import('./mirror-turn.mjs')
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'devspec-ceefb671-'))
    try {
      const connId = 'ceefb671-0000-4000-8000-000000000001'
      const t0 = Date.now() - 10_000
      const pause = (audience, noticeId) => {
        writeTurnMarker(connId, { startedAt: t0, remoteTurn: true, otherWake: true, held: true }, tmpDir)
        recordOwnedLaunch(connId, { id: 'conv-c/task-1', kind: 'command', label: 'Tests' }, { dir: tmpDir, now: t0 + 100 })
        recordTurnWake(
          connId,
          { type: 'canonical_system_notices', execute_notice_ids: [noticeId], ingress: { system_notices: [{ notice_id: noticeId, audience }] } },
          tmpDir,
          t0 + 1000,
        )
        recordOwnedEnd(connId, 'conv-c/task-1', { dir: tmpDir, now: t0 + 2000 })
        return readTurnMarker(connId, tmpDir)
      }

      const personPause = pause('needs_person', 'ceefb671-0000-4000-8000-0000000000aa')
      assert.equal(isForTheRecordOnlyPause(personPause), false)
      assert.equal(autoResumeForTheRecordPause(connId, personPause, { dir: tmpDir, now: t0 + 3000 }).restored, false)
      assert.ok(readTurnMarker(connId, tmpDir).heldParent, 'still parked until the documented resume step')
      fs.rmSync(tmpDir, { recursive: true, force: true })
      fs.mkdirSync(tmpDir, { recursive: true })

      // The same pause with only a for-the-record notice comes back by itself.
      const recordPause = pause('for_the_record', 'ceefb671-0000-4000-8000-0000000000bb')
      assert.equal(isForTheRecordOnlyPause(recordPause), true)
      assert.equal(autoResumeForTheRecordPause(connId, recordPause, { dir: tmpDir, now: t0 + 3000 }).restored, true)
      assert.equal(readTurnMarker(connId, tmpDir).heldParent, null)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('hands the room task back when the agent says a DevSpec change is for its room message (ceefb671)', async () => {
    const { appendRequestEvent, setCurrentRequest, UNSTATED } = await import('./requests.mjs')
    const { recordOwnedEnd, recordOwnedLaunch, recordTurnWake } = await import('./mirror-turn.mjs')
    const { serveAndResumeMain } = await import('./devspec-serve-request.mjs')
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'devspec-ceefb671-serve-'))
    try {
      const connId = 'ceefb671-0000-4000-8000-000000000011'
      const msgAlice = 'ceefb671-0000-4000-8000-0000000000a2'
      const msgBob = 'ceefb671-0000-4000-8000-0000000000b2'
      const reqAlice = 'ceefb671-0000-4000-8000-0000000000a3'
      const reqBob = 'ceefb671-0000-4000-8000-0000000000b3'
      const t0 = Date.now() - 10_000
      appendRequestEvent(connId, { op: 'open', id: reqAlice, kind: 'command', requested_by: 'alice', message_id: msgAlice }, { dir: tmpDir })
      appendRequestEvent(connId, { op: 'open', id: reqBob, kind: 'command', requested_by: 'bob', message_id: msgBob }, { dir: tmpDir })
      setCurrentRequest(connId, reqAlice, { dir: tmpDir })
      appendRequestEvent(connId, { op: 'launch', key: 'conv-s/task-a', kind: 'shell', notifies: true, request: reqAlice, also: [] }, { dir: tmpDir })
      appendRequestEvent(connId, { op: 'launch', key: 'conv-s/task-b', kind: 'shell', notifies: true, request: reqBob, also: [] }, { dir: tmpDir })
      writeTurnMarker(connId, { startedAt: t0, remoteTurn: true, otherWake: true, held: true }, tmpDir)
      recordOwnedLaunch(connId, { id: 'conv-s/task-a', kind: 'command', label: 'A' }, { dir: tmpDir, now: t0 + 100 })
      recordOwnedLaunch(connId, { id: 'conv-s/task-b', kind: 'command', label: 'B' }, { dir: tmpDir, now: t0 + 200 })
      recordTurnWake(
        connId,
        { type: 'canonical_system_notices', execute_notice_ids: ['ceefb671-0000-4000-8000-0000000000cc'], ingress: { system_notices: [{ notice_id: 'ceefb671-0000-4000-8000-0000000000cc', audience: 'for_the_record' }] } },
        tmpDir,
        t0 + 1000,
      )
      setCurrentRequest(connId, UNSTATED, { dir: tmpDir })
      recordOwnedEnd(connId, 'conv-s/task-a', { dir: tmpDir, now: t0 + 2000 })
      recordOwnedEnd(connId, 'conv-s/task-b', { dir: tmpDir, now: t0 + 2100 })

      assert.ok(readTurnMarker(connId, tmpDir).heldParent, 'the work finishing alone does not hand it back')

      // A DevSpec write now is refused until the agent says which request it serves;
      // the refusal offers the room messages to choose from (decision ce71a72b).
      const { parkedParentWriteAmbiguity } = await import('./mirror-turn.mjs')
      assert.ok(parkedParentWriteAmbiguity(connId, readTurnMarker(connId, tmpDir), { dir: tmpDir }))

      // Saying it is for a room message is the agent's first move for the room task.
      const res = serveAndResumeMain(['serve', '--connection-id', connId, '--message-id', msgAlice], { dir: tmpDir })
      assert.equal(res.ok, true, JSON.stringify(res))
      assert.equal(res.resumed, true)
      assert.equal(readTurnMarker(connId, tmpDir).heldParent, null)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('keeps standalone for_the_record notices and check-job turns silent with no heldParent (972c8895)', async () => {
    const {
      currentTurnNoticeIds,
      isCurrentTurnRoutine,
      recordTurnWake,
      restoreHeldParentIfResumed,
    } = await import('./mirror-turn.mjs')
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'devspec-standalone-'))
    try {
      const connA = '972c8895-0000-4000-8000-000000000010'
      const noticeId = '972c8895-0000-4000-8000-000000000011'
      recordTurnWake(
        connA,
        {
          type: 'canonical_system_notices',
          execute_notice_ids: [noticeId],
          ingress: {
            system_notices: [{ notice_id: noticeId, audience: 'for_the_record' }],
          },
        },
        tmpDir,
      )
      const markerA = readTurnMarker(connA, tmpDir)
      const resA = restoreHeldParentIfResumed(connA, markerA, { dir: tmpDir })
      assert.equal(resA.restored, false)
      assert.deepEqual(currentTurnNoticeIds(connA, { dir: tmpDir }), [noticeId])
      assert.equal(isCurrentTurnRoutine(connA, { dir: tmpDir }), true)

      const connB = '972c8895-0000-4000-8000-000000000012'
      recordTurnWake(connB, { type: 'check_job', check_job_id: '972c8895-0000-4000-8000-000000000013' }, tmpDir)
      const markerB = readTurnMarker(connB, tmpDir)
      const resB = restoreHeldParentIfResumed(connB, markerB, { dir: tmpDir })
      assert.equal(resB.restored, false)
      assert.equal(isCurrentTurnRoutine(connB, { dir: tmpDir }), true)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('keeps check-job pause and helper subagent isolated from the command trail and Stop reply (02f4ce2b, a2d9f38f, c1791ffa)', async () => {
    const { appendRequestEvent, setCurrentRequest, UNSTATED } = await import('./requests.mjs')
    const {
      isCurrentTurnCheckJobOnly,
      recordCheckJobRuled,
      recordOwnedEnd,
      recordOwnedLaunch,
      recordTurnWake,
      restoreHeldParentIfResumed,
      streamTurnTrailIfChanged,
    } = await import('./mirror-turn.mjs')

    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'devspec-check-isolation-'))
    try {
      const connectionsDir = path.join(tmpHome, 'connections')
      const legacyPath = path.join(tmpHome, 'legacy.json')
      fs.mkdirSync(connectionsDir, { recursive: true })
      const connId = '972c8895-0000-4000-8000-000000000021'
      const sessId = '972c8895-0000-4000-8000-000000000022'
      const reqId = '972c8895-0000-4000-8000-000000000023'
      const convId = 'conv-check-isolation'
      const parentTaskId = `${convId}/task-10`
      const checkHelperId = 'subagent-check-helper-1'
      const transcriptPath = path.join(tmpHome, 'transcript.jsonl')
      const t0 = Date.now() - 20_000

      appendRequestEvent(connId, { op: 'open', id: reqId, kind: 'command' }, { dir: connectionsDir })
      setCurrentRequest(connId, reqId, { dir: connectionsDir })
      appendRequestEvent(
        connId,
        { op: 'launch', key: parentTaskId, kind: 'shell', notifies: true, request: reqId, also: [] },
        { dir: connectionsDir },
      )
      writeTurnMarker(connId, { startedAt: t0, remoteTurn: true, otherWake: true, held: true }, connectionsDir)
      recordOwnedLaunch(connId, { id: parentTaskId, kind: 'command', label: 'Build app' }, { dir: connectionsDir, now: t0 + 500 })

      // Mid-wait check job arrives at t0 + 2000 and spawns a fresh helper subagent.
      recordTurnWake(
        connId,
        { type: 'check_job', check_job_id: '972c8895-0000-4000-8000-000000000024' },
        connectionsDir,
        t0 + 2000,
      )
      setCurrentRequest(connId, UNSTATED, { dir: connectionsDir })
      recordOwnedLaunch(connId, { id: checkHelperId, kind: 'subagent', label: 'Check Reviewer' }, { dir: connectionsDir, now: t0 + 2500 })

      // Parent task finishes while check helper is still running: MUST NOT restore yet!
      recordOwnedEnd(connId, parentTaskId, { dir: connectionsDir, now: t0 + 4000 })
      const whileHelperRunning = restoreHeldParentIfResumed(connId, readTurnMarker(connId, connectionsDir), {
        dir: connectionsDir,
        now: t0 + 4100,
      })
      assert.equal(whileHelperRunning.restored, false)
      assert.equal(isCurrentTurnCheckJobOnly(connId, { dir: connectionsDir }), true)

      // Helper finishes, but check job has NOT recorded rulings yet: still MUST NOT restore!
      recordOwnedEnd(connId, checkHelperId, { dir: connectionsDir, now: t0 + 4500 })
      const beforeRuling = restoreHeldParentIfResumed(connId, readTurnMarker(connId, connectionsDir), {
        dir: connectionsDir,
        now: t0 + 4600,
      })
      assert.equal(beforeRuling.restored, false)
      assert.equal(isCurrentTurnCheckJobOnly(connId, { dir: connectionsDir }), true)

      // Now check ruling finishes (`recordCheckJobRuled`), and parent task resumes.
      recordCheckJobRuled(connId, connectionsDir, {
        jobId: '972c8895-0000-4000-8000-000000000024',
        now: t0 + 4900,
      })
      const afterRuling = restoreHeldParentIfResumed(connId, readTurnMarker(connId, connectionsDir), {
        dir: connectionsDir,
        now: t0 + 5000,
      })
      assert.equal(afterRuling.restored, true)

      // Transcript has:
      // - pre-pause command step (t0 + 1000)
      // - check-pause helper launch (t0 + 2500)
      // - check-only tool step AFTER parent finished (t0 + 4200, while helper still running!)
      // - routine check-only response AFTER parent & helper finished, before pause ended (t0 + 4700!)
      // - post-resume command step (t0 + 6000)
      const steps = [
        {
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          created_at: new Date(t0 + 1000).toISOString(),
          tool_calls: [{ name: 'read_file', args: { Path: '/tmp/before-pause.ts' } }],
        },
        {
          step_index: 2,
          type: 'PLANNER_RESPONSE',
          created_at: new Date(t0 + 2500).toISOString(),
          tool_calls: [
            {
              name: 'invoke_subagent',
              args: { Subagents: [{ Role: 'Check Reviewer' }], toolSummary: 'Rule check job' },
            },
          ],
        },
        {
          step_index: 3,
          type: 'PLANNER_RESPONSE',
          created_at: new Date(t0 + 4200).toISOString(),
          tool_calls: [{ name: 'read_file', args: { Path: '/tmp/check-only-between-completion-and-pause-end.ts' } }],
        },
        {
          step_index: 4,
          type: 'PLANNER_RESPONSE',
          created_at: new Date(t0 + 4700).toISOString(),
          content: 'Check job ruled cleanly (internal note only).',
        },
        {
          step_index: 5,
          type: 'PLANNER_RESPONSE',
          created_at: new Date(t0 + 6000).toISOString(),
          tool_calls: [{ name: 'read_file', args: { Path: '/tmp/after-resume.ts' } }],
        },
      ]
      fs.writeFileSync(transcriptPath, steps.map((s) => JSON.stringify(s)).join('\n') + '\n')
      fs.writeFileSync(
        path.join(connectionsDir, `${connId}.json`),
        JSON.stringify({
          enabled: true,
          connection_id: connId,
          session_id: sessId,
          agent_name: 'Antigravity',
          local_id: convId,
          transcript_path: transcriptPath,
          mcp_url: 'https://example.invalid/api/mcp',
          token: 'test-token',
          connection_capability: 'dvsc_test',
        }),
      )

      const trailCalls = []
      await streamTurnTrailIfChanged(
        {
          connection_id: connId,
          session_id: sessId,
          agent_name: 'Antigravity',
          transcript_path: transcriptPath,
          mcp_url: 'https://example.invalid/api/mcp',
          token: 'test-token',
        },
        {
          connectionsDir,
          call: async (req) => {
            trailCalls.push(req)
            return { ok: true }
          },
        },
      )
      assert.equal(trailCalls.length, 1)
      assert.equal('message' in trailCalls[0].arguments, false)
      const trailMsg = JSON.stringify(trailCalls[0].arguments.trail_events)
      assert.ok(trailMsg.includes('before-pause.ts'))
      assert.ok(trailMsg.includes('after-resume.ts'))
      assert.equal(trailMsg.includes('Check Reviewer'), false)
      assert.equal(trailMsg.includes('invoke_subagent'), false)
      assert.equal(trailMsg.includes('check-only-between-completion-and-pause-end.ts'), false)

      // Stop without any post-resume assistant reply must NOT scrape the check-pause note from t0 + 3500!
      const stopCalls = []
      await handleMirrorTurn(
        'stop',
        JSON.stringify({ conversationId: convId, transcriptPath }),
        {
          env: {},
          connectionsDir,
          legacyPath,
          call: async (req) => {
            stopCalls.push(req)
            return { ok: true }
          },
        },
      )
      assert.equal(
        stopCalls.some(
          (c) =>
            c.name === 'post_session_message' &&
            String(c.arguments.message || '').includes('Check job ruled cleanly'),
        ),
        false,
      )
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it('keeps a quiet notice silent on Stop when parent background work finished without resumed parent work (02f4ce2b)', async () => {
    const { appendRequestEvent, setCurrentRequest, UNSTATED } = await import('./requests.mjs')
    const { recordOwnedEnd, recordOwnedLaunch, recordTurnWake } = await import('./mirror-turn.mjs')

    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'devspec-quiet-stop-'))
    try {
      const connectionsDir = path.join(tmpHome, 'connections')
      const legacyPath = path.join(tmpHome, 'legacy.json')
      fs.mkdirSync(connectionsDir, { recursive: true })
      const connId = '972c8895-0000-4000-8000-000000000031'
      const sessId = '972c8895-0000-4000-8000-000000000032'
      const reqId = '972c8895-0000-4000-8000-000000000033'
      const noticeId = '972c8895-0000-4000-8000-000000000034'
      const convId = 'conv-quiet-stop'
      const taskId = `${convId}/task-99`
      const transcriptPath = path.join(tmpHome, 'transcript.jsonl')
      const t0 = Date.now() - 10_000

      appendRequestEvent(connId, { op: 'open', id: reqId, kind: 'command' }, { dir: connectionsDir })
      setCurrentRequest(connId, reqId, { dir: connectionsDir })
      writeTurnMarker(connId, { startedAt: t0, remoteTurn: true, otherWake: true, held: true }, connectionsDir)
      recordOwnedLaunch(connId, { id: taskId, kind: 'command', label: 'Tests' }, { dir: connectionsDir, now: t0 + 500 })
      recordTurnWake(
        connId,
        {
          type: 'canonical_system_notices',
          execute_notice_ids: [noticeId],
          ingress: { system_notices: [{ notice_id: noticeId, audience: 'for_the_record' }] },
        },
        connectionsDir,
        t0 + 2000,
      )
      setCurrentRequest(connId, UNSTATED, { dir: connectionsDir })
      recordOwnedEnd(connId, taskId, { dir: connectionsDir, now: t0 + 3000 })

      fs.writeFileSync(
        transcriptPath,
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          created_at: new Date(t0 + 2500).toISOString(),
          content: 'Quiet notice handled locally — do not post in room.',
        }) + '\n',
      )
      fs.writeFileSync(
        path.join(connectionsDir, `${connId}.json`),
        JSON.stringify({
          enabled: true,
          connection_id: connId,
          session_id: sessId,
          agent_name: 'Antigravity',
          local_id: convId,
          transcript_path: transcriptPath,
          mcp_url: 'https://example.invalid/api/mcp',
          token: 'test-token',
          connection_capability: 'dvsc_test',
        }),
      )

      const stopCalls = []
      await handleMirrorTurn('stop', JSON.stringify({ conversationId: convId, transcriptPath }), {
        env: {},
        connectionsDir,
        legacyPath,
        call: async (req) => {
          stopCalls.push(req)
          return { ok: true }
        },
      })
      assert.equal(stopCalls.some((c) => c.name === 'post_session_message'), false)
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it('restores request attribution strictly from the ended launch when a parked turn holds launches for two requesters (ce71a72b)', async () => {
    const {
      appendRequestEvent,
      readRequestState,
      requestRefForWrite,
      setCurrentRequest,
      UNSTATED,
    } = await import('./requests.mjs')
    const {
      recordOwnedEnd,
      recordOwnedLaunch,
      recordTurnWake,
      restoreHeldParentIfResumed,
    } = await import('./mirror-turn.mjs')

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'devspec-multi-req-'))
    try {
      const connId = '972c8895-0000-4000-8000-000000000041'
      const reqAlice = '972c8895-0000-4000-8000-000000000042'
      const reqBob = '972c8895-0000-4000-8000-000000000043'
      const noticeId = '972c8895-0000-4000-8000-000000000044'
      const taskAlice = 'conv-multi/task-alice'
      const taskBob = 'conv-multi/task-bob'
      const t0 = Date.now() - 10_000

      appendRequestEvent(connId, { op: 'open', id: reqAlice, kind: 'command', requested_by: 'alice' }, { dir: tmpDir })
      appendRequestEvent(connId, { op: 'open', id: reqBob, kind: 'command', requested_by: 'bob' }, { dir: tmpDir })
      setCurrentRequest(connId, reqAlice, { dir: tmpDir })
      appendRequestEvent(connId, { op: 'launch', key: taskAlice, kind: 'shell', notifies: true, request: reqAlice, also: [] }, { dir: tmpDir })
      appendRequestEvent(connId, { op: 'launch', key: taskBob, kind: 'shell', notifies: true, request: reqBob, also: [] }, { dir: tmpDir })

      writeTurnMarker(connId, { startedAt: t0, remoteTurn: true, otherWake: true, held: true }, tmpDir)
      recordOwnedLaunch(connId, { id: taskAlice, kind: 'command', label: 'Alice task' }, { dir: tmpDir, now: t0 + 100 })
      recordOwnedLaunch(connId, { id: taskBob, kind: 'command', label: 'Bob task' }, { dir: tmpDir, now: t0 + 200 })

      recordTurnWake(
        connId,
        {
          type: 'canonical_system_notices',
          execute_notice_ids: [noticeId],
          ingress: { system_notices: [{ notice_id: noticeId, audience: 'for_the_record' }] },
        },
        tmpDir,
        t0 + 1000,
      )
      setCurrentRequest(connId, UNSTATED, { dir: tmpDir })

      // Only Bob's task ends (recorded in owned log, with no matching notification text):
      // MUST restore Bob's request on explicit resume, NEVER Alice's still-open launch!
      recordOwnedEnd(connId, taskBob, { dir: tmpDir, now: t0 + 2000 })
      const res = restoreHeldParentIfResumed(connId, readTurnMarker(connId, tmpDir), {
        dir: tmpDir,
        now: t0 + 2500,
        allowQuietNoticeResume: true,
      })
      assert.equal(res.restored, true)
      assert.equal(requestRefForWrite(readRequestState(connId, { dir: tmpDir })), reqBob)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('retains unknown attribution when a completed launch was unstated even if another parked launch has a known requester (ce71a72b)', async () => {
    const {
      appendRequestEvent,
      readRequestState,
      requestRefForWrite,
      setCurrentRequest,
      UNSTATED,
    } = await import('./requests.mjs')
    const {
      recordOwnedEnd,
      recordOwnedLaunch,
      recordTurnWake,
      restoreHeldParentIfResumed,
    } = await import('./mirror-turn.mjs')

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'devspec-unstated-launch-'))
    try {
      const connId = '972c8895-0000-4000-8000-000000000051'
      const reqAlice = '972c8895-0000-4000-8000-000000000052'
      const noticeId = '972c8895-0000-4000-8000-000000000053'
      const taskAlice = 'conv-unstated/task-alice'
      const taskUnstated = 'conv-unstated/task-unknown'
      const t0 = Date.now() - 10_000

      appendRequestEvent(connId, { op: 'open', id: reqAlice, kind: 'command', requested_by: 'alice' }, { dir: tmpDir })
      setCurrentRequest(connId, reqAlice, { dir: tmpDir })
      appendRequestEvent(connId, { op: 'launch', key: taskAlice, kind: 'shell', notifies: true, request: reqAlice, also: [] }, { dir: tmpDir })
      appendRequestEvent(connId, { op: 'launch', key: taskUnstated, kind: 'shell', notifies: true, request: UNSTATED, also: [] }, { dir: tmpDir })

      writeTurnMarker(connId, { startedAt: t0, remoteTurn: true, otherWake: true, held: true }, tmpDir)
      recordOwnedLaunch(connId, { id: taskAlice, kind: 'command', label: 'Alice task' }, { dir: tmpDir, now: t0 + 100 })
      recordOwnedLaunch(connId, { id: taskUnstated, kind: 'command', label: 'Unstated task' }, { dir: tmpDir, now: t0 + 200 })

      recordTurnWake(
        connId,
        {
          type: 'canonical_system_notices',
          execute_notice_ids: [noticeId],
          ingress: { system_notices: [{ notice_id: noticeId, audience: 'for_the_record' }] },
        },
        tmpDir,
        t0 + 1000,
      )
      setCurrentRequest(connId, UNSTATED, { dir: tmpDir })

      // Only the unstated launch finishes while Alice's launch is still running:
      // MUST retain unknown attribution (null), NEVER credit Alice!
      recordOwnedEnd(connId, taskUnstated, { dir: tmpDir, now: t0 + 2000 })
      const res = restoreHeldParentIfResumed(connId, readTurnMarker(connId, tmpDir), {
        dir: tmpDir,
        now: t0 + 2500,
        allowQuietNoticeResume: true,
      })
      assert.equal(res.restored, true)
      assert.equal(requestRefForWrite(readRequestState(connId, { dir: tmpDir })), null)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('does not mark a check-job pause ruled on an intermediate record_check_rulings batch with remaining entries (a2d9f38f)', async () => {
    const { appendRequestEvent, setCurrentRequest, UNSTATED } = await import('./requests.mjs')
    const { runPostToolDispatch } = await import('./post-tool-dispatch.mjs')
    const {
      isCurrentTurnCheckJobOnly,
      recordOwnedEnd,
      recordOwnedLaunch,
      recordTurnWake,
    } = await import('./mirror-turn.mjs')

    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'devspec-mid-batch-'))
    try {
      const connectionsDir = path.join(tmpHome, '.devspec', 'remote-control', 'connections')
      fs.mkdirSync(connectionsDir, { recursive: true })
      const connId = '972c8895-0000-4000-8000-000000000061'
      const sessId = '972c8895-0000-4000-8000-000000000062'
      const reqId = '972c8895-0000-4000-8000-000000000063'
      const jobId = '972c8895-0000-4000-8000-000000000064'
      const convId = 'conv-mid-batch'
      const parentTaskId = `${convId}/task-1`
      const transcriptPath = path.join(tmpHome, 'transcript.jsonl')
      const t0 = Date.now() - 20_000

      fs.writeFileSync(
        path.join(connectionsDir, `${connId}.json`),
        JSON.stringify({
          enabled: true,
          connection_id: connId,
          session_id: sessId,
          agent_name: 'Antigravity',
          local_id: convId,
          transcript_path: transcriptPath,
          mcp_url: 'https://example.invalid/api/mcp',
          token: 'test-token',
          connection_capability: 'dvsc_test',
        }),
      )
      appendRequestEvent(connId, { op: 'open', id: reqId, kind: 'command' }, { dir: connectionsDir })
      setCurrentRequest(connId, reqId, { dir: connectionsDir })
      appendRequestEvent(
        connId,
        { op: 'launch', key: parentTaskId, kind: 'shell', notifies: true, request: reqId, also: [] },
        { dir: connectionsDir },
      )
      writeTurnMarker(connId, { startedAt: t0, remoteTurn: true, otherWake: true, held: true }, connectionsDir)
      recordOwnedLaunch(connId, { id: parentTaskId, kind: 'command', label: 'Build' }, { dir: connectionsDir, now: t0 + 500 })
      recordTurnWake(connId, { type: 'check_job', check_job_id: jobId }, connectionsDir, t0 + 2000)
      setCurrentRequest(connId, UNSTATED, { dir: connectionsDir })
      recordOwnedEnd(connId, parentTaskId, { dir: connectionsDir, now: t0 + 3000 })

      fs.writeFileSync(
        transcriptPath,
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          created_at: new Date(t0 + 1000).toISOString(),
          tool_calls: [{ name: 'read_file', args: { Path: '/tmp/parent-before.ts' } }],
        }) + '\n',
      )

      const calls = []
      const fakeCall = async (req) => {
        calls.push(req)
        return { ok: true }
      }

      // 1. Intermediate batch (settled: false, remaining: 5) MUST NOT mark checkJobRuled!
      await runPostToolDispatch(
        JSON.stringify({
          conversationId: convId,
          transcriptPath,
          tool_name: 'call_mcp_tool',
          tool_input: {
            ServerName: 'devspec_devspec',
            ToolName: 'record_check_rulings',
            Arguments: { check_job_id: jobId, rulings: [] },
          },
          tool_response: {
            content: [{ type: 'text', text: JSON.stringify({ settled: false, remaining: 5 }) }],
          },
        }),
        { home: tmpHome, env: {}, call: fakeCall },
      )
      assert.equal(readTurnMarker(connId, connectionsDir)?.checkJobRuled, false)
      assert.equal(isCurrentTurnCheckJobOnly(connId, { dir: connectionsDir }), true)

      // 2. Subsequent check-only read_file before batch 2 MUST stay in check-job pause: no restore, and
      //    the check's step never reaches the command's Activity (only the command's own earlier step does)
      fs.appendFileSync(
        transcriptPath,
        JSON.stringify({
          step_index: 2,
          type: 'PLANNER_RESPONSE',
          created_at: new Date(Date.now() - 50).toISOString(),
          tool_calls: [{ name: 'read_file', args: { Path: '/tmp/batch2-check-file.ts' } }],
        }) + '\n',
      )
      await runPostToolDispatch(
        JSON.stringify({
          conversationId: convId,
          transcriptPath,
          tool_name: 'read_file',
          tool_input: { Path: '/tmp/batch2-check-file.ts' },
        }),
        { home: tmpHome, env: {}, call: fakeCall },
      )
      assert.equal(isCurrentTurnCheckJobOnly(connId, { dir: connectionsDir }), true)
      const pausePosts = calls.filter((c) => c.name === 'post_session_message')
      assert.equal(pausePosts.length, 1)
      assert.equal(pausePosts[0].arguments.phase, 'trail')
      assert.deepEqual(
        pausePosts[0].arguments.trail_events.map((e) => e.args),
        ['/tmp/parent-before.ts'],
        "only the command's own step; the check's is withheld",
      )
      calls.length = 0
      letTrailIntervalPass(connId, connectionsDir)

      // 3. Final batch (settled: true, remaining: 0) marks checkJobRuled = true;
      //    after explicit resume, the next resumed parent tool streams while excluding batch2-check-file.ts!
      await runPostToolDispatch(
        JSON.stringify({
          conversationId: convId,
          transcriptPath,
          tool_name: 'call_mcp_tool',
          tool_input: {
            ServerName: 'devspec_devspec',
            ToolName: 'record_check_rulings',
            Arguments: { check_job_id: jobId, rulings: [] },
          },
          tool_response: {
            content: [{ type: 'text', text: JSON.stringify({ settled: true, remaining: 0 }) }],
          },
        }),
        { home: tmpHome, env: {}, call: fakeCall },
      )
      assert.equal(readTurnMarker(connId, connectionsDir)?.checkJobRuled, true)

      const { resumeParentMain } = await import('./devspec-serve-request.mjs')
      const resumeAt = Date.now() + 20
      const resumed = resumeParentMain(['resume', '--connection-id', connId], {
        dir: connectionsDir,
        now: resumeAt,
      })
      assert.equal(resumed.ok, true)

      const resumedStepMs = resumeAt + 50
      fs.appendFileSync(
        transcriptPath,
        JSON.stringify({
          step_index: 3,
          type: 'PLANNER_RESPONSE',
          created_at: new Date(resumedStepMs).toISOString(),
          tool_calls: [{ name: 'edit_file', args: { Path: '/tmp/resumed-parent.ts' } }],
        }) + '\n',
      )
      await runPostToolDispatch(
        JSON.stringify({
          conversationId: convId,
          transcriptPath,
          tool_name: 'edit_file',
          tool_input: { Path: '/tmp/resumed-parent.ts' },
        }),
        { home: tmpHome, env: {}, call: fakeCall },
      )
      assert.equal(readTurnMarker(connId, connectionsDir)?.heldParent, null)
      const trailPost = calls.find((c) => c.name === 'post_session_message')
      assert.ok(trailPost, 'expected resumed parent trail to stream')
      assert.equal('message' in trailPost.arguments, false)
      assert.deepEqual(
        trailPost.arguments.trail_events.map((e) => e.args),
        ['/tmp/resumed-parent.ts'],
        'only the new step; the check step stays out',
      )
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it('does not let a notice tool or tell_person write restore the parent turn or leak into command trail/answer (02f4ce2b, a2d9f38f)', async () => {
    const { appendRequestEvent, setCurrentRequest, UNSTATED } = await import('./requests.mjs')
    const { runPostToolDispatch } = await import('./post-tool-dispatch.mjs')
    const {
      currentTurnReplyNoticeIds,
      recordOwnedEnd,
      recordOwnedLaunch,
      recordTurnWake,
    } = await import('./mirror-turn.mjs')

    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'devspec-notice-tool-isolation-'))
    try {
      const connectionsDir = path.join(tmpHome, '.devspec', 'remote-control', 'connections')
      const legacyPath = path.join(tmpHome, '.devspec', 'remote-control.json')
      fs.mkdirSync(connectionsDir, { recursive: true })
      const connId = '972c8895-0000-4000-8000-000000000071'
      const sessId = '972c8895-0000-4000-8000-000000000072'
      const reqId = '972c8895-0000-4000-8000-000000000073'
      const noticeId = '972c8895-0000-4000-8000-000000000074'
      const convId = 'conv-notice-tool-isolation'
      const parentTaskId = `${convId}/task-1`
      const transcriptPath = path.join(tmpHome, 'transcript.jsonl')
      const t0 = Date.now() - 20_000

      fs.writeFileSync(
        path.join(connectionsDir, `${connId}.json`),
        JSON.stringify({
          enabled: true,
          connection_id: connId,
          session_id: sessId,
          agent_name: 'Antigravity',
          local_id: convId,
          transcript_path: transcriptPath,
          mcp_url: 'https://example.invalid/api/mcp',
          token: 'test-token',
          connection_capability: 'dvsc_test',
        }),
      )
      appendRequestEvent(connId, { op: 'open', id: reqId, kind: 'command' }, { dir: connectionsDir })
      setCurrentRequest(connId, reqId, { dir: connectionsDir })
      appendRequestEvent(
        connId,
        { op: 'launch', key: parentTaskId, kind: 'shell', notifies: true, request: reqId, also: [] },
        { dir: connectionsDir },
      )
      writeTurnMarker(connId, { startedAt: t0, remoteTurn: true, otherWake: true, held: true }, connectionsDir)
      recordOwnedLaunch(connId, { id: parentTaskId, kind: 'command', label: 'Build' }, { dir: connectionsDir, now: t0 + 500 })

      // A needs_person notice arrives during the wait, and parent task completes while notice is handled.
      recordTurnWake(
        connId,
        {
          type: 'canonical_system_notices',
          execute_notice_ids: [noticeId],
          ingress: { system_notices: [{ notice_id: noticeId, audience: 'needs_person' }] },
        },
        connectionsDir,
        t0 + 2000,
      )
      setCurrentRequest(connId, UNSTATED, { dir: connectionsDir })
      recordOwnedEnd(connId, parentTaskId, { dir: connectionsDir, now: t0 + 3000 })

      fs.writeFileSync(
        transcriptPath,
        [
          {
            step_index: 1,
            type: 'PLANNER_RESPONSE',
            created_at: new Date(t0 + 3500).toISOString(),
            tool_calls: [{ name: 'update_memory', args: { memory_id: 'm1' } }],
          },
          {
            step_index: 2,
            type: 'PLANNER_RESPONSE',
            created_at: new Date(t0 + 4000).toISOString(),
            content: 'Unresolved conflict still waiting on owner decision.',
          },
        ]
          .map((s) => JSON.stringify(s))
          .join('\n') + '\n',
      )

      const toolCalls = []
      await runPostToolDispatch(
        JSON.stringify({
          conversationId: convId,
          transcriptPath,
          tool_name: 'call_mcp_tool',
          tool_input: {
            ServerName: 'devspec_devspec',
            ToolName: 'update_memory',
            Arguments: { memory_id: 'm1' },
          },
          tool_response: {
            content: [{ type: 'text', text: JSON.stringify({ tell_person: { why: 'changed shared record' } }) }],
          },
        }),
        {
          home: tmpHome,
          env: {},
          call: async (req) => {
            toolCalls.push(req)
            return { ok: true }
          },
        },
      )

      // MUST stay in notice pause: heldParent preserved, noticeIds preserved, tellPerson preserved, ZERO command trail!
      const afterTool = readTurnMarker(connId, connectionsDir)
      assert.ok(afterTool?.heldParent, 'expected heldParent to stay parked during notice handling')
      assert.equal(afterTool?.tellPerson, true)
      assert.deepEqual(currentTurnReplyNoticeIds(connId, { dir: connectionsDir }), [noticeId])
      assert.equal(toolCalls.some((c) => c.name === 'post_session_message'), false)

      // On Stop: must NEVER post the unresolved finding as the command's final answer (complete_turn: true)!
      const stopCalls = []
      await handleMirrorTurn('stop', JSON.stringify({ conversationId: convId, transcriptPath }), {
        env: {},
        connectionsDir,
        legacyPath,
        call: async (req) => {
          stopCalls.push(req)
          return { ok: true }
        },
      })
      assert.equal(
        stopCalls.some((c) => c.name === 'post_session_message' && c.arguments?.complete_turn === true),
        false,
      )
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it('retains unknown attribution when two parked launches finish in the same pause and one is untracked (ce71a72b)', async () => {
    const {
      appendRequestEvent,
      readRequestState,
      requestRefForWrite,
      setCurrentRequest,
      UNSTATED,
    } = await import('./requests.mjs')
    const {
      recordOwnedEnd,
      recordOwnedLaunch,
      recordTurnWake,
      restoreHeldParentIfResumed,
    } = await import('./mirror-turn.mjs')

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'devspec-untracked-mixed-'))
    try {
      const connId = '972c8895-0000-4000-8000-000000000081'
      const reqAlice = '972c8895-0000-4000-8000-000000000082'
      const noticeId = '972c8895-0000-4000-8000-000000000083'
      const taskAlice = 'conv-mixed/task-alice'
      const taskUntracked = 'conv-mixed/task-untracked'
      const t0 = Date.now() - 10_000

      appendRequestEvent(connId, { op: 'open', id: reqAlice, kind: 'command', requested_by: 'alice' }, { dir: tmpDir })
      setCurrentRequest(connId, reqAlice, { dir: tmpDir })
      appendRequestEvent(connId, { op: 'launch', key: taskAlice, kind: 'shell', notifies: true, request: reqAlice, also: [] }, { dir: tmpDir })
      // taskUntracked intentionally has NO launch record in requests.jsonl!

      writeTurnMarker(connId, { startedAt: t0, remoteTurn: true, otherWake: true, held: true }, tmpDir)
      recordOwnedLaunch(connId, { id: taskAlice, kind: 'command', label: 'Alice task' }, { dir: tmpDir, now: t0 + 100 })
      recordOwnedLaunch(connId, { id: taskUntracked, kind: 'command', label: 'Untracked task' }, { dir: tmpDir, now: t0 + 200 })

      recordTurnWake(
        connId,
        {
          type: 'canonical_system_notices',
          execute_notice_ids: [noticeId],
          ingress: { system_notices: [{ notice_id: noticeId, audience: 'for_the_record' }] },
        },
        tmpDir,
        t0 + 1000,
      )
      setCurrentRequest(connId, UNSTATED, { dir: tmpDir })

      // Both finish in the same pause; notification is for the untracked launch:
      // MUST retain unknown attribution (null), NEVER credit Alice!
      recordOwnedEnd(connId, taskAlice, { dir: tmpDir, now: t0 + 1800 })
      recordOwnedEnd(connId, taskUntracked, { dir: tmpDir, now: t0 + 2000 })
      const res = restoreHeldParentIfResumed(connId, readTurnMarker(connId, tmpDir), {
        dir: tmpDir,
        latestStep: {
          type: 'SYSTEM_MESSAGE',
          created_at: new Date(t0 + 2000).toISOString(),
          content: `[Message] Background command "${taskUntracked}" completed with exit code 0`,
        },
        now: t0 + 2500,
        allowQuietNoticeResume: true,
      })
      assert.equal(res.restored, true)
      assert.equal(requestRefForWrite(readRequestState(connId, { dir: tmpDir })), null)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('keeps a mixed check + for_the_record pause out of the room trail after the check settles (02f4ce2b)', async () => {
    const { appendRequestEvent, setCurrentRequest, UNSTATED } = await import('./requests.mjs')
    const { runPostToolDispatch } = await import('./post-tool-dispatch.mjs')
    const {
      isCurrentTurnRoutine,
      recordOwnedEnd,
      recordOwnedLaunch,
      recordTurnWake,
    } = await import('./mirror-turn.mjs')

    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'devspec-mixed-check-notice-'))
    try {
      const connectionsDir = path.join(tmpHome, '.devspec', 'remote-control', 'connections')
      fs.mkdirSync(connectionsDir, { recursive: true })
      const connId = '972c8895-0000-4000-8000-000000000091'
      const sessId = '972c8895-0000-4000-8000-000000000092'
      const reqId = '972c8895-0000-4000-8000-000000000093'
      const jobId = '972c8895-0000-4000-8000-000000000094'
      const noticeId = '972c8895-0000-4000-8000-000000000095'
      const convId = 'conv-mixed-check-notice'
      const parentTaskId = `${convId}/task-1`
      const transcriptPath = path.join(tmpHome, 'transcript.jsonl')
      const t0 = Date.now() - 20_000

      fs.writeFileSync(
        path.join(connectionsDir, `${connId}.json`),
        JSON.stringify({
          enabled: true,
          connection_id: connId,
          session_id: sessId,
          agent_name: 'Antigravity',
          local_id: convId,
          transcript_path: transcriptPath,
          mcp_url: 'https://example.invalid/api/mcp',
          token: 'test-token',
          connection_capability: 'dvsc_test',
        }),
      )
      appendRequestEvent(connId, { op: 'open', id: reqId, kind: 'command' }, { dir: connectionsDir })
      setCurrentRequest(connId, reqId, { dir: connectionsDir })
      appendRequestEvent(connId, { op: 'launch', key: parentTaskId, kind: 'shell', notifies: true, request: reqId, also: [] }, { dir: connectionsDir })
      writeTurnMarker(connId, { startedAt: t0, remoteTurn: true, otherWake: true, held: true }, connectionsDir)
      recordOwnedLaunch(connId, { id: parentTaskId, kind: 'command', label: 'Build' }, { dir: connectionsDir, now: t0 + 500 })

      // Both a check job AND a for_the_record notice arrive in the same pause!
      recordTurnWake(connId, { type: 'check_job', check_job_id: jobId }, connectionsDir, t0 + 2000)
      recordTurnWake(
        connId,
        {
          type: 'canonical_system_notices',
          execute_notice_ids: [noticeId],
          ingress: { system_notices: [{ notice_id: noticeId, audience: 'for_the_record' }] },
        },
        connectionsDir,
        t0 + 2100,
      )
      setCurrentRequest(connId, UNSTATED, { dir: connectionsDir })
      recordOwnedEnd(connId, parentTaskId, { dir: connectionsDir, now: t0 + 3000 })

      fs.writeFileSync(transcriptPath, '')
      const calls = []
      const fakeCall = async (req) => {
        calls.push(req)
        return { ok: true }
      }

      // Check settles, then a routine notice-handling tool runs: MUST NOT restore or stream!
      await runPostToolDispatch(
        JSON.stringify({
          conversationId: convId,
          transcriptPath,
          tool_name: 'call_mcp_tool',
          tool_input: {
            ServerName: 'devspec_devspec',
            ToolName: 'record_check_rulings',
            Arguments: { check_job_id: jobId, rulings: [] },
          },
          tool_response: {
            content: [{ type: 'text', text: JSON.stringify({ settled: true, remaining: 0 }) }],
          },
        }),
        { home: tmpHome, env: {}, call: fakeCall },
      )
      fs.appendFileSync(
        transcriptPath,
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          created_at: new Date(Date.now() + 20).toISOString(),
          tool_calls: [{ name: 'read_file', args: { Path: '/tmp/notice-only-file.ts' } }],
        }) + '\n',
      )
      await runPostToolDispatch(
        JSON.stringify({
          conversationId: convId,
          transcriptPath,
          tool_name: 'read_file',
          tool_input: { Path: '/tmp/notice-only-file.ts' },
        }),
        { home: tmpHome, env: {}, call: fakeCall },
      )
      assert.ok(readTurnMarker(connId, connectionsDir)?.heldParent)
      assert.equal(isCurrentTurnRoutine(connId, { dir: connectionsDir }), true)
      assert.equal(calls.some((c) => c.name === 'post_session_message'), false)
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it('does not make the parent request current in PreInvocation when parent work finishes while a check helper is still running (a2d9f38f)', async () => {
    const { appendRequestEvent, readRequestState, requestRefForWrite, setCurrentRequest, UNSTATED } = await import('./requests.mjs')
    const {
      isCurrentTurnCheckJobOnly,
      recordOwnedLaunch,
      recordTurnWake,
    } = await import('./mirror-turn.mjs')

    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'devspec-pre-check-helper-'))
    try {
      const connectionsDir = path.join(tmpHome, 'connections')
      const legacyPath = path.join(tmpHome, 'legacy.json')
      fs.mkdirSync(connectionsDir, { recursive: true })
      const connId = '972c8895-0000-4000-8000-000000000101'
      const sessId = '972c8895-0000-4000-8000-000000000102'
      const reqId = '972c8895-0000-4000-8000-000000000103'
      const jobId = '972c8895-0000-4000-8000-000000000104'
      const convId = 'conv-pre-check-helper'
      const parentTaskId = `${convId}/task-1`
      const helperId = 'subagent-check-helper-active'
      const transcriptPath = path.join(tmpHome, 'transcript.jsonl')
      const t0 = Date.now() - 10_000

      fs.writeFileSync(
        path.join(connectionsDir, `${connId}.json`),
        JSON.stringify({
          enabled: true,
          connection_id: connId,
          session_id: sessId,
          agent_name: 'Antigravity',
          local_id: convId,
          transcript_path: transcriptPath,
          mcp_url: 'https://example.invalid/api/mcp',
          token: 'test-token',
          connection_capability: 'dvsc_test',
        }),
      )
      appendRequestEvent(connId, { op: 'open', id: reqId, kind: 'command' }, { dir: connectionsDir })
      setCurrentRequest(connId, reqId, { dir: connectionsDir })
      appendRequestEvent(connId, { op: 'launch', key: parentTaskId, kind: 'shell', notifies: true, request: reqId, also: [] }, { dir: connectionsDir })
      writeTurnMarker(connId, { startedAt: t0, remoteTurn: true, otherWake: true, held: true }, connectionsDir)
      recordOwnedLaunch(connId, { id: parentTaskId, kind: 'command', label: 'Build' }, { dir: connectionsDir, now: t0 + 500 })

      // Check job arrives, spawns helper, and Stop holds the check pause open while helper runs.
      recordTurnWake(connId, { type: 'check_job', check_job_id: jobId }, connectionsDir, t0 + 2000)
      setCurrentRequest(connId, UNSTATED, { dir: connectionsDir })
      recordOwnedLaunch(connId, { id: helperId, kind: 'subagent', label: 'Check Helper' }, { dir: connectionsDir, now: t0 + 2200 })
      writeTurnMarker(connId, { held: true, preserveExplicitReply: true }, connectionsDir)

      // Parent background command finishes and triggers PreInvocation while check helper is STILL running!
      fs.writeFileSync(
        transcriptPath,
        JSON.stringify({
          step_index: 1,
          source: 'SYSTEM',
          type: 'SYSTEM_MESSAGE',
          created_at: new Date(t0 + 4000).toISOString(),
          content: `[Message] sender=${parentTaskId} content=Task id "${parentTaskId}" finished with result:\nBuild green`,
        }) + '\n',
      )

      await handleMirrorTurn('user_prompt', JSON.stringify({ conversationId: convId, transcriptPath }), {
        env: {},
        connectionsDir,
        legacyPath,
        call: async () => ({ ok: true }),
      })

      // MUST stay check-job-only with requestRefForWrite === null (NEVER make parent reqId current yet)!
      assert.ok(readTurnMarker(connId, connectionsDir)?.heldParent)
      assert.equal(requestRefForWrite(readRequestState(connId, { dir: connectionsDir })), null)
      assert.equal(isCurrentTurnCheckJobOnly(connId, { dir: connectionsDir }), true)
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it('preserves multi-requester joined ambiguity when two launches for different people finish in one pause and notification names only one (ce71a72b)', async () => {
    const {
      appendRequestEvent,
      readRequestState,
      setCurrentRequest,
      turnAmbiguity,
      UNSTATED,
    } = await import('./requests.mjs')
    const {
      recordOwnedEnd,
      recordOwnedLaunch,
      recordTurnWake,
      restoreHeldParentIfResumed,
    } = await import('./mirror-turn.mjs')

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'devspec-two-people-ended-'))
    try {
      const connId = '972c8895-0000-4000-8000-000000000111'
      const reqAlice = '972c8895-0000-4000-8000-000000000112'
      const reqBob = '972c8895-0000-4000-8000-000000000113'
      const noticeId = '972c8895-0000-4000-8000-000000000114'
      const taskAlice = 'conv-two/task-alice'
      const taskBob = 'conv-two/task-bob'
      const t0 = Date.now() - 10_000

      appendRequestEvent(connId, { op: 'open', id: reqAlice, kind: 'command', requested_by: 'alice' }, { dir: tmpDir })
      appendRequestEvent(connId, { op: 'open', id: reqBob, kind: 'command', requested_by: 'bob' }, { dir: tmpDir })
      setCurrentRequest(connId, reqAlice, { dir: tmpDir })
      appendRequestEvent(connId, { op: 'launch', key: taskAlice, kind: 'shell', notifies: true, request: reqAlice, also: [] }, { dir: tmpDir })
      appendRequestEvent(connId, { op: 'launch', key: taskBob, kind: 'shell', notifies: true, request: reqBob, also: [] }, { dir: tmpDir })

      writeTurnMarker(connId, { startedAt: t0, remoteTurn: true, otherWake: true, held: true }, tmpDir)
      recordOwnedLaunch(connId, { id: taskAlice, kind: 'command', label: 'Alice task' }, { dir: tmpDir, now: t0 + 100 })
      recordOwnedLaunch(connId, { id: taskBob, kind: 'command', label: 'Bob task' }, { dir: tmpDir, now: t0 + 200 })

      recordTurnWake(
        connId,
        {
          type: 'canonical_system_notices',
          execute_notice_ids: [noticeId],
          ingress: { system_notices: [{ notice_id: noticeId, audience: 'for_the_record' }] },
        },
        tmpDir,
        t0 + 1000,
      )
      setCurrentRequest(connId, UNSTATED, { dir: tmpDir })

      // Both Alice's and Bob's launches finish in the same pause; notification text names ONLY Bob's launch!
      recordOwnedEnd(connId, taskAlice, { dir: tmpDir, now: t0 + 1800 })
      recordOwnedEnd(connId, taskBob, { dir: tmpDir, now: t0 + 2000 })
      const res = restoreHeldParentIfResumed(connId, readTurnMarker(connId, tmpDir), {
        dir: tmpDir,
        latestStep: {
          type: 'SYSTEM_MESSAGE',
          created_at: new Date(t0 + 2000).toISOString(),
          content: `[Message] sender=${taskBob} content=Task id "${taskBob}" finished with result:\nDone`,
        },
        now: t0 + 2500,
        allowQuietNoticeResume: true,
      })
      assert.equal(res.restored, true)
      const state = readRequestState(connId, { dir: tmpDir })
      assert.equal(state.current, reqBob)
      assert.equal(state.joined.has(reqAlice), true)
      // Multi-requester turn MUST preserve turnAmbiguity so PreToolUse prompts to choose whose request a write serves!
      const ambiguity = turnAmbiguity(state)
      assert.ok(Array.isArray(ambiguity) && ambiguity.length === 2)
      assert.deepEqual(new Set(ambiguity.map((e) => e.id)), new Set([reqAlice, reqBob]))
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('does not treat a refused reply or a reply to notice 1 as covering an unanswered needs_person notice in the same pause (02f4ce2b)', async () => {
    const { appendRequestEvent, setCurrentRequest, UNSTATED } = await import('./requests.mjs')
    const { runPostToolDispatch } = await import('./post-tool-dispatch.mjs')
    const {
      currentTurnReplyNoticeIds,
      recordNoticeReply,
      recordNoticeReplyAccepted,
      recordOwnedEnd,
      recordOwnedLaunch,
      recordTurnWake,
      restoreHeldParentIfResumed,
    } = await import('./mirror-turn.mjs')

    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'devspec-second-notice-'))
    try {
      const tmpDir = path.join(tmpHome, '.devspec', 'remote-control', 'connections')
      fs.mkdirSync(tmpDir, { recursive: true })
      const connId = '972c8895-0000-4000-8000-000000000121'
      const sessId = '972c8895-0000-4000-8000-000000000120'
      const reqId = '972c8895-0000-4000-8000-000000000122'
      const notice1 = '972c8895-0000-4000-8000-000000000123'
      const notice2 = '972c8895-0000-4000-8000-000000000124'
      const convId = 'conv-second-notice'
      const taskId = `${convId}/task-1`
      const t0 = Date.now() - 10_000

      fs.writeFileSync(
        path.join(tmpDir, `${connId}.json`),
        JSON.stringify({
          enabled: true,
          connection_id: connId,
          session_id: sessId,
          agent_name: 'Antigravity',
          local_id: convId,
          mcp_url: 'https://example.invalid/api/mcp',
          token: 'test-token',
          connection_capability: 'dvsc_test',
        }),
      )
      appendRequestEvent(connId, { op: 'open', id: reqId, kind: 'command' }, { dir: tmpDir })
      setCurrentRequest(connId, reqId, { dir: tmpDir })
      appendRequestEvent(connId, { op: 'launch', key: taskId, kind: 'shell', notifies: true, request: reqId, also: [] }, { dir: tmpDir })
      writeTurnMarker(connId, { startedAt: t0, remoteTurn: true, otherWake: true, held: true }, tmpDir)
      recordOwnedLaunch(connId, { id: taskId, kind: 'command', label: 'Build' }, { dir: tmpDir, now: t0 + 100 })

      // Notice 1 arrives; parent ends; PreToolUse marks noticeReplyAt, then server REFUSES the post!
      recordTurnWake(
        connId,
        {
          type: 'canonical_system_notices',
          execute_notice_ids: [notice1],
          ingress: { system_notices: [{ notice_id: notice1, audience: 'needs_person' }] },
        },
        tmpDir,
        t0 + 1000,
      )
      setCurrentRequest(connId, UNSTATED, { dir: tmpDir })
      recordOwnedEnd(connId, taskId, { dir: tmpDir, now: t0 + 1200 })
      recordNoticeReply(connId, tmpDir, t0 + 1300)
      await runPostToolDispatch(
        JSON.stringify({
          conversationId: convId,
          tool_name: 'call_mcp_tool',
          tool_input: {
            ServerName: 'devspec_devspec',
            ToolName: 'post_session_message',
            Arguments: { message: 'Notice 1 reply', system_notice_ids: [notice1] },
          },
          tool_response: { isError: true, error: 'Refused by server' },
        }),
        { home: tmpHome, env: {}, call: async () => ({ ok: true }) },
      )
      const afterRefused = restoreHeldParentIfResumed(connId, readTurnMarker(connId, tmpDir), {
        dir: tmpDir,
        now: t0 + 1400,
      })
      assert.equal(afterRefused.restored, false)

      // Now server ACCEPTS notice 1's reply via PostToolUse, then notice 2 arrives in the same pause:
      await runPostToolDispatch(
        JSON.stringify({
          conversationId: convId,
          tool_name: 'call_mcp_tool',
          tool_input: {
            ServerName: 'devspec_devspec',
            ToolName: 'post_session_message',
            Arguments: { message: 'Notice 1 reply', system_notice_ids: [notice1] },
          },
          tool_response: { content: [{ type: 'text', text: JSON.stringify({ ok: true, id: 'msg-1' }) }] },
        }),
        { home: tmpHome, env: {}, call: async () => ({ ok: true }) },
      )
      recordTurnWake(
        connId,
        {
          type: 'canonical_system_notices',
          execute_notice_ids: [notice2],
          ingress: { system_notices: [{ notice_id: notice2, audience: 'needs_person' }] },
        },
        tmpDir,
        t0 + 2000,
      )

      const beforeSecondReply = restoreHeldParentIfResumed(connId, readTurnMarker(connId, tmpDir), {
        dir: tmpDir,
        now: t0 + 3000,
      })
      assert.equal(beforeSecondReply.restored, false)
      assert.deepEqual(currentTurnReplyNoticeIds(connId, { dir: tmpDir }), [notice1, notice2])

      // Once notice 2 is also accepted, restoration succeeds!
      recordNoticeReplyAccepted(connId, tmpDir, t0 + 3500, { noticeIds: [notice2] })
      const afterSecondReply = restoreHeldParentIfResumed(connId, readTurnMarker(connId, tmpDir), {
        dir: tmpDir,
        now: t0 + 4000,
      })
      assert.equal(afterSecondReply.restored, true)
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it('merges a second check job arriving while Stop holds a parked pause for a helper instead of replacing checkJobIds (a2d9f38f)', async () => {
    const { appendRequestEvent, setCurrentRequest, UNSTATED } = await import('./requests.mjs')
    const {
      recordCheckJobRuled,
      recordOwnedEnd,
      recordOwnedLaunch,
      recordTurnWake,
      restoreHeldParentIfResumed,
    } = await import('./mirror-turn.mjs')

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'devspec-held-second-check-'))
    try {
      const connId = '972c8895-0000-4000-8000-000000000131'
      const reqId = '972c8895-0000-4000-8000-000000000132'
      const job1 = '972c8895-0000-4000-8000-000000000133'
      const job2 = '972c8895-0000-4000-8000-000000000134'
      const parentTaskId = 'conv-second-check/task-1'
      const helperId = 'subagent-helper-1'
      const t0 = Date.now() - 10_000

      appendRequestEvent(connId, { op: 'open', id: reqId, kind: 'command' }, { dir: tmpDir })
      setCurrentRequest(connId, reqId, { dir: tmpDir })
      appendRequestEvent(connId, { op: 'launch', key: parentTaskId, kind: 'shell', notifies: true, request: reqId, also: [] }, { dir: tmpDir })
      writeTurnMarker(connId, { startedAt: t0, remoteTurn: true, otherWake: true, held: true }, tmpDir)
      recordOwnedLaunch(connId, { id: parentTaskId, kind: 'command', label: 'Build' }, { dir: tmpDir, now: t0 + 100 })

      // Check 1 arrives, spawns helper, and Stop sets held: true while preserving heldParent.
      recordTurnWake(connId, { type: 'check_job', check_job_id: job1 }, tmpDir, t0 + 1000)
      setCurrentRequest(connId, UNSTATED, { dir: tmpDir })
      recordOwnedLaunch(connId, { id: helperId, kind: 'subagent', label: 'Helper' }, { dir: tmpDir, now: t0 + 1200 })
      writeTurnMarker(connId, { held: true, preserveExplicitReply: true }, tmpDir)

      // Check 2 wakes the agent while held: true — MUST merge into [job1, job2]!
      recordTurnWake(connId, { type: 'check_job', check_job_id: job2 }, tmpDir, t0 + 2000)
      assert.deepEqual(readTurnMarker(connId, tmpDir)?.checkJobIds, [job1, job2])

      recordOwnedEnd(connId, parentTaskId, { dir: tmpDir, now: t0 + 2500 })
      recordOwnedEnd(connId, helperId, { dir: tmpDir, now: t0 + 2800 })

      // Settling ONLY job2 MUST NOT restore while job1 is still unresolved!
      recordCheckJobRuled(connId, tmpDir, { jobId: job2, now: t0 + 3000 })
      const afterOnlyJob2 = restoreHeldParentIfResumed(connId, readTurnMarker(connId, tmpDir), {
        dir: tmpDir,
        now: t0 + 3100,
      })
      assert.equal(afterOnlyJob2.restored, false)

      // Once job1 also settles, restoration succeeds!
      recordCheckJobRuled(connId, tmpDir, { jobId: job1, now: t0 + 3500 })
      const afterBoth = restoreHeldParentIfResumed(connId, readTurnMarker(connId, tmpDir), {
        dir: tmpDir,
        now: t0 + 3600,
      })
      assert.equal(afterBoth.restored, true)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('restores the known requester when a single completion notification names both full and short task IDs (ce71a72b)', async () => {
    const {
      appendRequestEvent,
      readRequestState,
      requestRefForWrite,
      setCurrentRequest,
      UNSTATED,
    } = await import('./requests.mjs')
    const {
      recordOwnedEnd,
      recordOwnedLaunch,
      recordTurnWake,
      restoreHeldParentIfResumed,
    } = await import('./mirror-turn.mjs')

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'devspec-short-alias-'))
    try {
      const connId = '972c8895-0000-4000-8000-000000000141'
      const reqId = '972c8895-0000-4000-8000-000000000142'
      const noticeId = '972c8895-0000-4000-8000-000000000143'
      const convUuid = '972c8895-0000-4000-8000-000000000144'
      const fullTaskId = `${convUuid}/task-415`
      const t0 = Date.now() - 10_000

      appendRequestEvent(connId, { op: 'open', id: reqId, kind: 'command' }, { dir: tmpDir })
      setCurrentRequest(connId, reqId, { dir: tmpDir })
      appendRequestEvent(connId, { op: 'launch', key: fullTaskId, kind: 'shell', notifies: true, request: reqId, also: [] }, { dir: tmpDir })
      writeTurnMarker(connId, { startedAt: t0, remoteTurn: true, otherWake: true, held: true }, tmpDir)
      recordOwnedLaunch(connId, { id: fullTaskId, kind: 'command', label: 'Build' }, { dir: tmpDir, now: t0 + 100 })

      recordTurnWake(
        connId,
        {
          type: 'canonical_system_notices',
          execute_notice_ids: [noticeId],
          ingress: { system_notices: [{ notice_id: noticeId, audience: 'for_the_record' }] },
        },
        tmpDir,
        t0 + 1000,
      )
      setCurrentRequest(connId, UNSTATED, { dir: tmpDir })
      recordOwnedEnd(connId, fullTaskId, { dir: tmpDir, now: t0 + 2000 })

      // Notification mentions the log path (which produces BOTH `${convUuid}/task-415` AND short alias `task-415`)!
      const res = restoreHeldParentIfResumed(connId, readTurnMarker(connId, tmpDir), {
        dir: tmpDir,
        latestStep: {
          type: 'SYSTEM_MESSAGE',
          created_at: new Date(t0 + 2000).toISOString(),
          content: `[Message] Background command "task-415" completed. Output saved to /tmp/brain/${convUuid}/.system_generated/tasks/task-415.log`,
        },
        now: t0 + 2500,
        allowQuietNoticeResume: true,
      })
      assert.equal(res.restored, true)
      assert.equal(requestRefForWrite(readRequestState(connId, { dir: tmpDir })), reqId)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('excludes pause steps from the pre-reply Activity flush PreToolUse sends before an explicit post_session_message (02f4ce2b, a2d9f38f)', async () => {
    const { runDevspecToolInput } = await import('./devspec-tool-input.mjs')
    const { writeLocalBond } = await import('./remote-control-state.mjs')
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'devspec-explicit-trail-exclude-'))
    try {
      const rcDir = path.join(tmpHome, '.devspec', 'remote-control')
      const connDir = path.join(rcDir, 'connections')
      fs.mkdirSync(connDir, { recursive: true })
      const connId = '972c8895-0000-4000-8000-000000000151'
      const sessId = '972c8895-0000-4000-8000-000000000152'
      const convId = 'conv-explicit-trail'
      const transcriptPath = path.join(tmpHome, 'transcript.jsonl')
      const t0 = Date.now() - 20_000

      writeLocalBond(convId, { connection_id: connId }, rcDir)
      fs.writeFileSync(
        path.join(connDir, `${connId}.json`),
        JSON.stringify({
          enabled: true,
          connection_id: connId,
          session_id: sessId,
          agent_name: 'Antigravity',
          local_id: convId,
          transcript_path: transcriptPath,
          mcp_url: 'https://example.invalid/api/mcp',
          token: 'test-token',
        }),
      )
      writeTurnMarker(
        connId,
        {
          startedAt: t0,
          remoteTurn: true,
          otherWake: true,
          excludedRanges: [{ startMs: t0 + 2000, endMs: t0 + 5000 }],
        },
        connDir,
      )
      fs.writeFileSync(
        transcriptPath,
        [
          {
            step_index: 1,
            type: 'PLANNER_RESPONSE',
            created_at: new Date(t0 + 1000).toISOString(),
            tool_calls: [{ name: 'read_file', args: { Path: '/tmp/command-before.ts' } }],
          },
          {
            step_index: 2,
            type: 'PLANNER_RESPONSE',
            created_at: new Date(t0 + 3000).toISOString(),
            tool_calls: [{ name: 'read_file', args: { Path: '/tmp/quiet-check-helper.ts' } }],
          },
          {
            step_index: 3,
            type: 'PLANNER_RESPONSE',
            created_at: new Date(t0 + 6000).toISOString(),
            tool_calls: [{ name: 'edit_file', args: { Path: '/tmp/command-after.ts' } }],
          },
        ]
          .map((s) => JSON.stringify(s))
          .join('\n') + '\n',
      )

      const flushCalls = []
      const out = await runDevspecToolInput(
        JSON.stringify({
          conversationId: convId,
          transcriptPath,
          tool_name: 'call_mcp_tool',
          tool_input: {
            ServerName: 'devspec_devspec',
            ToolName: 'post_session_message',
            Arguments: { message: 'All done!', complete_turn: true },
          },
        }),
        {
          home: tmpHome,
          env: {},
          call: async (req) => {
            flushCalls.push(req)
            return { ok: true }
          },
          log: () => {},
        },
      )
      const args = out?.hookSpecificOutput?.updatedInput?.Arguments
      assert.equal(args?.work_trail, undefined, 'explicit reply omits raw work_trail')
      assert.equal(args?.trail_events, undefined, 'explicit reply carries no Activity')
      assert.equal(flushCalls.length, 1, 'the turn steps go as one live update before the reply')
      assert.equal(flushCalls[0].arguments.phase, 'trail')
      const flushed = JSON.stringify(flushCalls[0].arguments.trail_events)
      assert.ok(flushed.includes('command-before.ts'))
      assert.ok(flushed.includes('command-after.ts'))
      assert.equal(flushed.includes('quiet-check-helper.ts'), false)
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it('leaves attribution unknown when the only parked launch completes without a request record (ce71a72b)', async () => {
    const {
      appendRequestEvent,
      readRequestState,
      requestRefForWrite,
      setCurrentRequest,
      UNSTATED,
    } = await import('./requests.mjs')
    const {
      recordOwnedEnd,
      recordOwnedLaunch,
      recordTurnWake,
      restoreHeldParentIfResumed,
    } = await import('./mirror-turn.mjs')

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'devspec-single-untracked-'))
    try {
      const connId = '972c8895-0000-4000-8000-000000000161'
      const reqId = '972c8895-0000-4000-8000-000000000162'
      const noticeId = '972c8895-0000-4000-8000-000000000163'
      const untrackedTask = 'conv-single/task-untracked'
      const t0 = Date.now() - 10_000

      // reqId was open/current when pause began, but untrackedTask has NO launch record!
      appendRequestEvent(connId, { op: 'open', id: reqId, kind: 'command' }, { dir: tmpDir })
      setCurrentRequest(connId, reqId, { dir: tmpDir })
      writeTurnMarker(connId, { startedAt: t0, remoteTurn: true, otherWake: true, held: true }, tmpDir)
      recordOwnedLaunch(connId, { id: untrackedTask, kind: 'command', label: 'Untracked' }, { dir: tmpDir, now: t0 + 100 })

      recordTurnWake(
        connId,
        {
          type: 'canonical_system_notices',
          execute_notice_ids: [noticeId],
          ingress: { system_notices: [{ notice_id: noticeId, audience: 'for_the_record' }] },
        },
        tmpDir,
        t0 + 1000,
      )
      setCurrentRequest(connId, UNSTATED, { dir: tmpDir })
      recordOwnedEnd(connId, untrackedTask, { dir: tmpDir, now: t0 + 2000 })

      const res = restoreHeldParentIfResumed(connId, readTurnMarker(connId, tmpDir), {
        dir: tmpDir,
        now: t0 + 2500,
        allowQuietNoticeResume: true,
      })
      assert.equal(res.restored, true)
      assert.equal(requestRefForWrite(readRequestState(connId, { dir: tmpDir })), null)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('keeps a shared check + for_the_record pause separate when parent completes after the check settles, and refuses resume before the check settles (02f4ce2b, a2d9f38f)', async () => {
    const { appendRequestEvent, readRequestState, requestRefForWrite, setCurrentRequest, UNSTATED } =
      await import('./requests.mjs')
    const { runPostToolDispatch } = await import('./post-tool-dispatch.mjs')
    const { runPreInvocation } = await import('./pre-invocation.mjs')
    const { resumeParentMain } = await import('./devspec-serve-request.mjs')
    const { recordOwnedLaunch, recordTurnWake } = await import('./mirror-turn.mjs')

    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'devspec-shared-check-record-'))
    try {
      const connectionsDir = path.join(tmpHome, '.devspec', 'remote-control', 'connections')
      fs.mkdirSync(connectionsDir, { recursive: true })
      const connId = '972c8895-0000-4000-8000-000000000171'
      const sessId = '972c8895-0000-4000-8000-000000000172'
      const reqId = '972c8895-0000-4000-8000-000000000173'
      const jobId = '972c8895-0000-4000-8000-000000000174'
      const noticeId = '972c8895-0000-4000-8000-000000000175'
      const convId = 'conv-shared-batch'
      const taskId = `${convId}/task-1`
      const transcriptPath = path.join(tmpHome, 'transcript.jsonl')
      const t0 = Date.now() - 20_000

      fs.writeFileSync(
        path.join(connectionsDir, `${connId}.json`),
        JSON.stringify({
          enabled: true,
          connection_id: connId,
          session_id: sessId,
          agent_name: 'Antigravity',
          local_id: convId,
          transcript_path: transcriptPath,
          mcp_url: 'https://example.invalid/api/mcp',
          token: 'test-token',
          connection_capability: 'dvsc_test',
        }),
      )
      appendRequestEvent(connId, { op: 'open', id: reqId, kind: 'command' }, { dir: connectionsDir })
      setCurrentRequest(connId, reqId, { dir: connectionsDir })
      appendRequestEvent(
        connId,
        { op: 'launch', key: taskId, kind: 'shell', notifies: true, request: reqId, also: [] },
        { dir: connectionsDir },
      )
      writeTurnMarker(connId, { startedAt: t0, remoteTurn: true, otherWake: true, held: true }, connectionsDir)
      recordOwnedLaunch(connId, { id: taskId, kind: 'command', label: 'Build' }, { dir: connectionsDir, now: t0 + 200 })

      // Shared check job + for_the_record notice batch arrives while waiting.
      recordTurnWake(connId, { type: 'check_job', check_job_id: jobId }, connectionsDir, t0 + 1000)
      recordTurnWake(
        connId,
        {
          type: 'canonical_system_notices',
          execute_notice_ids: [noticeId],
          ingress: { system_notices: [{ notice_id: noticeId, audience: 'for_the_record' }] },
        },
        connectionsDir,
        t0 + 1100,
      )
      setCurrentRequest(connId, UNSTATED, { dir: connectionsDir })

      // Parent finishes while check job is still unruled: explicit resume MUST be refused.
      fs.writeFileSync(
        transcriptPath,
        JSON.stringify({
          step_index: 1,
          source: 'SYSTEM',
          type: 'SYSTEM_MESSAGE',
          created_at: new Date(t0 + 2000).toISOString(),
          content: `[Message] sender=${taskId} content=Task id "${taskId}" finished with result:\nOK`,
        }) + '\n',
      )
      const prematureResume = resumeParentMain(['resume', '--connection-id', connId], {
        dir: connectionsDir,
        now: t0 + 2200,
      })
      assert.equal(prematureResume.ok, false)

      // Check job settles, THEN PreInvocation fires on the parent completion:
      // remaining for_the_record notice MUST keep the batch parked (never credit command!).
      const calls = []
      await runPostToolDispatch(
        JSON.stringify({
          conversationId: convId,
          transcriptPath,
          tool_name: 'call_mcp_tool',
          tool_input: {
            ServerName: 'devspec_devspec',
            ToolName: 'record_check_rulings',
            Arguments: { check_job_id: jobId, rulings: [] },
          },
          tool_response: {
            content: [{ type: 'text', text: JSON.stringify({ settled: true, remaining: 0 }) }],
          },
        }),
        { home: tmpHome, env: {}, call: async (r) => { calls.push(r); return { ok: true } } },
      )
      const preOut = await runPreInvocation(
        JSON.stringify({ conversationId: convId, transcriptPath }),
        {
          env: {},
          home: tmpHome,
          connectionsDir,
          call: async () => ({ ok: true }),
          recall: async () => null,
        },
      )
      assert.ok(readTurnMarker(connId, connectionsDir).heldParent)
      assert.equal(requestRefForWrite(readRequestState(connId, { dir: connectionsDir })), null)
      assert.ok(preOut?.injectSteps?.some((s) => String(s.ephemeralMessage || '').includes('resume --connection-id')))

      // Remaining notice investigation tool runs: MUST NOT stream into the room trail!
      const noticeWorkAt = Date.now()
      fs.appendFileSync(
        transcriptPath,
        JSON.stringify({
          step_index: 2,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          created_at: new Date(noticeWorkAt).toISOString(),
          tool_calls: [{ name: 'read_file', args: { Path: '/tmp/remaining-notice.log' } }],
        }) + '\n',
      )
      await runPostToolDispatch(
        JSON.stringify({
          conversationId: convId,
          transcriptPath,
          tool_name: 'read_file',
          tool_input: { Path: '/tmp/remaining-notice.log' },
        }),
        { home: tmpHome, env: {}, call: async (r) => { calls.push(r); return { ok: true } } },
      )
      assert.equal(calls.length, 0)
      assert.ok(readTurnMarker(connId, connectionsDir).heldParent)

      // Once the agent finishes the remaining notice and runs `resume`, parent + reqId restore cleanly!
      const resumed = resumeParentMain(['resume', '--connection-id', connId], {
        dir: connectionsDir,
        now: noticeWorkAt + 500,
      })
      assert.equal(resumed.ok, true)
      assert.equal(resumed.request_ref, reqId)
      assert.equal(readTurnMarker(connId, connectionsDir).heldParent, null)
      assert.equal(requestRefForWrite(readRequestState(connId, { dir: connectionsDir })), reqId)
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it('does not auto-stamp parked room requester onto a check follow-up write in PreToolUse; restores parent request only once the agent explicitly resumes (ce71a72b)', async () => {
    const { appendRequestEvent, readRequestState, requestRefForWrite, setCurrentRequest, UNSTATED } =
      await import('./requests.mjs')
    const { prepareDevspecToolInput } = await import('./devspec-tool-input.mjs')
    const { runPostToolDispatch } = await import('./post-tool-dispatch.mjs')
    const { resumeParentMain } = await import('./devspec-serve-request.mjs')
    const { writeLocalBond } = await import('./remote-control-state.mjs')
    const { pendingParentResumeHint, recordOwnedEnd, recordOwnedLaunch, recordTurnWake } =
      await import('./mirror-turn.mjs')

    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'devspec-first-write-attr-'))
    try {
      const rcDir = path.join(tmpHome, '.devspec', 'remote-control')
      const connectionsDir = path.join(rcDir, 'connections')
      fs.mkdirSync(connectionsDir, { recursive: true })
      const connId = '972c8895-0000-4000-8000-000000000181'
      const projId = '972c8895-0000-4000-8000-000000000182'
      const sessId = '972c8895-0000-4000-8000-000000000183'
      const reqId = '972c8895-0000-4000-8000-000000000184'
      const jobId = '972c8895-0000-4000-8000-000000000185'
      const convId = 'conv-first-write'
      const taskId = `${convId}/task-1`
      const transcriptPath = path.join(tmpHome, 'transcript.jsonl')
      const t0 = Date.now() - 20_000

      writeLocalBond(convId, { connection_id: connId }, rcDir)
      fs.writeFileSync(
        path.join(connectionsDir, `${connId}.json`),
        JSON.stringify({
          enabled: true,
          connection_id: connId,
          project_id: projId,
          session_id: sessId,
          agent_name: 'Antigravity',
          local_id: convId,
          transcript_path: transcriptPath,
          mcp_url: 'https://example.invalid/api/mcp',
          token: 'test-token',
          connection_capability: 'dvsc_test',
        }),
      )
      fs.writeFileSync(transcriptPath, '')
      appendRequestEvent(connId, { op: 'open', id: reqId, kind: 'command' }, { dir: connectionsDir })
      setCurrentRequest(connId, reqId, { dir: connectionsDir })
      appendRequestEvent(
        connId,
        { op: 'launch', key: taskId, kind: 'shell', notifies: true, request: reqId, also: [] },
        { dir: connectionsDir },
      )
      writeTurnMarker(connId, { startedAt: t0, remoteTurn: true, otherWake: true, held: true }, connectionsDir)
      recordOwnedLaunch(connId, { id: taskId, kind: 'command', label: 'Build' }, { dir: connectionsDir, now: t0 + 200 })

      // Check job arrives -> parks heldParent and clears current request.
      recordTurnWake(connId, { type: 'check_job', check_job_id: jobId }, connectionsDir, t0 + 1000)
      setCurrentRequest(connId, UNSTATED, { dir: connectionsDir })

      // Parent background job completes BEFORE the check job settles!
      recordOwnedEnd(connId, taskId, { dir: connectionsDir, now: t0 + 2000 })

      // Check job settles via PostToolUse.
      await runPostToolDispatch(
        JSON.stringify({
          conversationId: convId,
          transcriptPath,
          tool_name: 'call_mcp_tool',
          tool_input: {
            ServerName: 'devspec_devspec',
            ToolName: 'record_check_rulings',
            Arguments: { check_job_id: jobId, rulings: [] },
          },
          tool_response: {
            content: [{ type: 'text', text: JSON.stringify({ settled: true, remaining: 0 }) }],
          },
        }),
        { home: tmpHome, env: {}, call: async () => ({ ok: true }) },
      )
      assert.ok(readTurnMarker(connId, connectionsDir).heldParent)

      // A DevSpec write BEFORE explicit resume with only ONE possible human requester parked:
      // per ce71a72b ("when DevSpec can't tell who asked, a change is never refused for it"),
      // PreToolUse MUST NOT deny the write and MUST NOT auto-stamp the parked room requester;
      // it proceeds with unknown requester attribution (`request_ref` omitted) while keeping
      // heldParent parked until explicit resume!
      const followUpWrite = prepareDevspecToolInput(
        {
          conversationId: convId,
          transcriptPath,
          tool_name: 'call_mcp_tool',
          tool_input: {
            ServerName: 'devspec_devspec',
            ToolName: 'update_task',
            Arguments: {
              task_id: '972c8895-0000-4000-8000-000000000189',
              status: 'in_progress',
            },
          },
        },
        { home: tmpHome, env: {}, now: Date.now() + 1000 },
      )
      assert.notEqual(followUpWrite?.decision, 'deny', 'single-requester ambiguity must never refuse an otherwise valid write (ce71a72b)')
      const followUpStamped = followUpWrite?.hookSpecificOutput?.updatedInput?.Arguments
      assert.equal(followUpStamped?.request_ref, undefined, 'check follow-up write must NOT be stamped with parked room requester')
      assert.ok(readTurnMarker(connId, connectionsDir).heldParent, 'heldParent must stay parked until explicit resume')

      // PreInvocation hint points to `devspec-serve-request.mjs resume --connection-id <id>`.
      const hint = pendingParentResumeHint(connId, readTurnMarker(connId, connectionsDir), {
        dir: connectionsDir,
      })
      assert.ok(hint?.ephemeralMessage?.includes(`resume --connection-id ${connId}`))

      // Once the agent explicitly resumes the parked parent task, subsequent writes carry reqId!
      const resumed = resumeParentMain(['resume', '--connection-id', connId], {
        dir: connectionsDir,
        now: Date.now() + 2000,
      })
      assert.equal(resumed.ok, true)
      const preOut = prepareDevspecToolInput(
        {
          conversationId: convId,
          transcriptPath,
          tool_name: 'call_mcp_tool',
          tool_input: {
            ServerName: 'devspec_devspec',
            ToolName: 'update_task',
            Arguments: {
              task_id: '972c8895-0000-4000-8000-000000000189',
              status: 'in_progress',
            },
          },
        },
        { home: tmpHome, env: {}, now: Date.now() + 3000 },
      )
      const stamped = preOut?.hookSpecificOutput?.updatedInput?.Arguments
      assert.equal(stamped?.request_ref, reqId, 'resumed parent write after explicit resume must carry parent request_ref')
      assert.equal(readTurnMarker(connId, connectionsDir).heldParent, null)
      assert.equal(requestRefForWrite(readRequestState(connId, { dir: connectionsDir })), reqId)
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it('does not let an earlier accepted notice reply satisfy a later tell_person obligation (02f4ce2b)', async () => {
    const { appendRequestEvent, setCurrentRequest, UNSTATED } = await import('./requests.mjs')
    const { resumeParentMain } = await import('./devspec-serve-request.mjs')
    const {
      recordNoticeReplyAccepted,
      recordOwnedEnd,
      recordOwnedLaunch,
      recordPersonTold,
      recordTellPerson,
      recordTurnWake,
      restoreHeldParentIfResumed,
    } = await import('./mirror-turn.mjs')

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'devspec-tell-after-reply-'))
    try {
      const connId = '972c8895-0000-4000-8000-000000000191'
      const reqId = '972c8895-0000-4000-8000-000000000192'
      const noticeId = '972c8895-0000-4000-8000-000000000193'
      const taskId = 'conv-tell/task-1'
      const t0 = Date.now() - 10_000

      appendRequestEvent(connId, { op: 'open', id: reqId, kind: 'command' }, { dir: tmpDir })
      setCurrentRequest(connId, reqId, { dir: tmpDir })
      appendRequestEvent(
        connId,
        { op: 'launch', key: taskId, kind: 'shell', notifies: true, request: reqId, also: [] },
        { dir: tmpDir },
      )
      writeTurnMarker(connId, { startedAt: t0, remoteTurn: true, otherWake: true, held: true }, tmpDir)
      recordOwnedLaunch(connId, { id: taskId, kind: 'command', label: 'Build' }, { dir: tmpDir, now: t0 + 100 })

      // Notice 1 arrives -> accepted notice reply at t0 + 1500.
      recordTurnWake(
        connId,
        {
          type: 'canonical_system_notices',
          execute_notice_ids: [noticeId],
          ingress: { system_notices: [{ notice_id: noticeId, audience: 'needs_person' }] },
        },
        tmpDir,
        t0 + 1000,
      )
      setCurrentRequest(connId, UNSTATED, { dir: tmpDir })
      recordNoticeReplyAccepted(connId, tmpDir, t0 + 1500, { noticeIds: [noticeId] })

      // Later (t0 + 2000), a separate write carries tell_person, AND parent finishes!
      recordTellPerson(connId, tmpDir, t0 + 2000)
      recordOwnedEnd(connId, taskId, { dir: tmpDir, now: t0 + 2200 })

      // Neither automatic restore nor explicit resume may clear the later tell_person obligation!
      const autoRes = restoreHeldParentIfResumed(connId, readTurnMarker(connId, tmpDir), {
        dir: tmpDir,
        now: t0 + 2500,
      })
      assert.equal(autoRes.restored, false)
      const explicitRefused = resumeParentMain(['resume', '--connection-id', connId], {
        dir: tmpDir,
        now: t0 + 2500,
      })
      assert.equal(explicitRefused.ok, false)

      // Once the person is actually told AFTER tellPersonAt, restore succeeds cleanly!
      recordPersonTold(connId, tmpDir, t0 + 3000)
      const afterTold = restoreHeldParentIfResumed(connId, readTurnMarker(connId, tmpDir), {
        dir: tmpDir,
        now: t0 + 3200,
      })
      assert.equal(afterTold.restored, true)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('settles a parent check-job pause when a helper subagent calls record_check_rulings from its own conversation with explicit connection_id (a2d9f38f)', async () => {
    const { appendRequestEvent, readRequestState, requestRefForWrite, setCurrentRequest, UNSTATED } =
      await import('./requests.mjs')
    const { runPostToolDispatch } = await import('./post-tool-dispatch.mjs')
    const { recordOwnedEnd, recordOwnedLaunch, recordTurnWake, restoreHeldParentIfResumed } =
      await import('./mirror-turn.mjs')

    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'devspec-helper-conv-ruling-'))
    try {
      const connectionsDir = path.join(tmpHome, '.devspec', 'remote-control', 'connections')
      fs.mkdirSync(connectionsDir, { recursive: true })
      const connId = '972c8895-0000-4000-8000-000000000201'
      const reqId = '972c8895-0000-4000-8000-000000000202'
      const jobId = '972c8895-0000-4000-8000-000000000203'
      const parentConvId = 'conv-parent-ruling'
      const helperConvId = 'conv-helper-unbonded'
      const taskId = `${parentConvId}/task-1`
      const t0 = Date.now() - 10_000

      fs.writeFileSync(
        path.join(connectionsDir, `${connId}.json`),
        JSON.stringify({
          enabled: true,
          connection_id: connId,
          local_id: parentConvId,
          agent_name: 'Antigravity',
        }),
      )
      appendRequestEvent(connId, { op: 'open', id: reqId, kind: 'command' }, { dir: connectionsDir })
      setCurrentRequest(connId, reqId, { dir: connectionsDir })
      appendRequestEvent(
        connId,
        { op: 'launch', key: taskId, kind: 'shell', notifies: true, request: reqId, also: [] },
        { dir: connectionsDir },
      )
      writeTurnMarker(connId, { startedAt: t0, remoteTurn: true, otherWake: true, held: true }, connectionsDir)
      recordOwnedLaunch(connId, { id: taskId, kind: 'command', label: 'Build' }, { dir: connectionsDir, now: t0 + 100 })
      recordTurnWake(connId, { type: 'check_job', check_job_id: jobId }, connectionsDir, t0 + 1000)
      setCurrentRequest(connId, UNSTATED, { dir: connectionsDir })

      // Helper subagent runs in its OWN unbonded conversation and calls record_check_rulings
      // passing the parent's explicit connection_id.
      await runPostToolDispatch(
        JSON.stringify({
          conversationId: helperConvId,
          tool_name: 'call_mcp_tool',
          tool_input: {
            ServerName: 'devspec_devspec',
            ToolName: 'record_check_rulings',
            Arguments: { connection_id: connId, check_job_id: jobId, rulings: [] },
          },
          tool_response: {
            content: [{ type: 'text', text: JSON.stringify({ settled: true, remaining: 0 }) }],
          },
        }),
        { home: tmpHome, env: {}, call: async () => ({ ok: true }) },
      )

      const settledMarker = readTurnMarker(connId, connectionsDir)
      assert.equal(settledMarker.checkJobRuled, true)

      // Parent task finishes -> parent resumes cleanly without staying parked!
      recordOwnedEnd(connId, taskId, { dir: connectionsDir, now: t0 + 2000 })
      const res = restoreHeldParentIfResumed(connId, settledMarker, {
        dir: connectionsDir,
        now: t0 + 2500,
      })
      assert.equal(res.restored, true)
      assert.equal(requestRefForWrite(readRequestState(connId, { dir: connectionsDir })), reqId)
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it('leaves primary requester unknown instead of crediting co-carried requester alone when primary request closed (ce71a72b)', async () => {
    const {
      appendRequestEvent,
      readRequestState,
      requestRefForWrite,
      setCurrentRequest,
      turnAmbiguity,
      UNSTATED,
    } = await import('./requests.mjs')
    const { recordOwnedEnd, recordOwnedLaunch, recordTurnWake, restoreHeldParentIfResumed } =
      await import('./mirror-turn.mjs')

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'devspec-closed-primary-also-'))
    try {
      const connId = '972c8895-0000-4000-8000-000000000211'
      const reqAlice = '972c8895-0000-4000-8000-000000000212'
      const reqBob = '972c8895-0000-4000-8000-000000000213'
      const noticeId = '972c8895-0000-4000-8000-000000000214'
      const taskId = 'conv-closed-primary/task-1'
      const t0 = Date.now() - 10_000

      appendRequestEvent(connId, { op: 'open', id: reqAlice, kind: 'command', requested_by: 'alice' }, { dir: tmpDir })
      appendRequestEvent(connId, { op: 'open', id: reqBob, kind: 'command', requested_by: 'bob' }, { dir: tmpDir })
      setCurrentRequest(connId, reqAlice, { dir: tmpDir })
      appendRequestEvent(
        connId,
        { op: 'launch', key: taskId, kind: 'shell', notifies: true, request: reqAlice, also: [reqBob] },
        { dir: tmpDir },
      )
      // Primary request (Alice) closes while co-carried request (Bob) stays open!
      appendRequestEvent(connId, { op: 'close', id: reqAlice }, { dir: tmpDir })

      writeTurnMarker(connId, { startedAt: t0, remoteTurn: true, otherWake: true, held: true }, tmpDir)
      recordOwnedLaunch(connId, { id: taskId, kind: 'command', label: 'Build' }, { dir: tmpDir, now: t0 + 100 })
      recordTurnWake(
        connId,
        {
          type: 'canonical_system_notices',
          execute_notice_ids: [noticeId],
          ingress: { system_notices: [{ notice_id: noticeId, audience: 'for_the_record' }] },
        },
        tmpDir,
        t0 + 1000,
      )
      setCurrentRequest(connId, UNSTATED, { dir: tmpDir })
      recordOwnedEnd(connId, taskId, { dir: tmpDir, now: t0 + 2000 })

      const res = restoreHeldParentIfResumed(connId, readTurnMarker(connId, tmpDir), {
        dir: tmpDir,
        now: t0 + 2500,
        allowQuietNoticeResume: true,
      })
      assert.equal(res.restored, true)
      const state = readRequestState(connId, { dir: tmpDir })
      // Primary is unknown (null) — NEVER silently credit Bob alone — and Bob stays joined for ambiguity!
      assert.equal(requestRefForWrite(state), null)
      assert.equal(state.joined.has(reqBob), true)
      const ambiguity = turnAmbiguity(state)
      assert.ok(Array.isArray(ambiguity) && ambiguity.length === 2)
      assert.deepEqual(new Set(ambiguity.map((e) => e.id)), new Set([UNSTATED, reqBob]))
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('excludes check-only summary text written between check settlement and explicit resume so Stop never posts it to the room (02f4ce2b, a2d9f38f)', async () => {
    const { appendRequestEvent, setCurrentRequest, UNSTATED } = await import('./requests.mjs')
    const { resumeParentMain } = await import('./devspec-serve-request.mjs')
    const { runPostToolDispatch } = await import('./post-tool-dispatch.mjs')
    const { writeLocalBond } = await import('./remote-control-state.mjs')
    const { recordOwnedEnd, recordOwnedLaunch, recordTurnWake } = await import('./mirror-turn.mjs')

    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'devspec-pretool-exclude-check-text-'))
    try {
      const rcDir = path.join(tmpHome, '.devspec', 'remote-control')
      const connectionsDir = path.join(rcDir, 'connections')
      const legacyPath = path.join(tmpHome, 'legacy.json')
      fs.mkdirSync(connectionsDir, { recursive: true })
      const connId = '972c8895-0000-4000-8000-000000000221'
      const projId = '972c8895-0000-4000-8000-000000000222'
      const sessId = '972c8895-0000-4000-8000-000000000223'
      const reqId = '972c8895-0000-4000-8000-000000000224'
      const jobId = '972c8895-0000-4000-8000-000000000225'
      const convId = 'conv-pretool-check-text'
      const taskId = `${convId}/task-1`
      const transcriptPath = path.join(tmpHome, 'transcript.jsonl')
      const t0 = Date.now() - 20_000

      writeLocalBond(convId, { connection_id: connId }, rcDir)
      fs.writeFileSync(
        path.join(connectionsDir, `${connId}.json`),
        JSON.stringify({
          enabled: true,
          connection_id: connId,
          project_id: projId,
          session_id: sessId,
          agent_name: 'Antigravity',
          local_id: convId,
          transcript_path: transcriptPath,
          mcp_url: 'https://example.invalid/api/mcp',
          token: 'test-token',
          connection_capability: 'dvsc_test',
        }),
      )
      fs.writeFileSync(transcriptPath, '')
      appendRequestEvent(connId, { op: 'open', id: reqId, kind: 'command' }, { dir: connectionsDir })
      setCurrentRequest(connId, reqId, { dir: connectionsDir })
      appendRequestEvent(
        connId,
        { op: 'launch', key: taskId, kind: 'shell', notifies: true, request: reqId, also: [] },
        { dir: connectionsDir },
      )
      writeTurnMarker(connId, { startedAt: t0, remoteTurn: true, otherWake: true, held: true }, connectionsDir)
      recordOwnedLaunch(connId, { id: taskId, kind: 'command', label: 'Build' }, { dir: connectionsDir, now: t0 + 200 })

      // Check job wakes while parked, parent task finishes, check settles.
      recordTurnWake(connId, { type: 'check_job', check_job_id: jobId }, connectionsDir, t0 + 1000)
      setCurrentRequest(connId, UNSTATED, { dir: connectionsDir })
      recordOwnedEnd(connId, taskId, { dir: connectionsDir, now: t0 + 1500 })

      await runPostToolDispatch(
        JSON.stringify({
          conversationId: convId,
          transcriptPath,
          tool_name: 'call_mcp_tool',
          tool_input: {
            ServerName: 'devspec_devspec',
            ToolName: 'record_check_rulings',
            Arguments: { check_job_id: jobId, rulings: [] },
          },
          tool_response: {
            content: [{ type: 'text', text: JSON.stringify({ settled: true, remaining: 0 }) }],
          },
        }),
        { home: tmpHome, env: {}, call: async () => ({ ok: true }) },
      )
      const settledAt = readTurnMarker(connId, connectionsDir).checkJobRuledAt

      // Check-only terminal summary text written AFTER check settlement, BEFORE explicit resume!
      const checkTextAt = settledAt + 500
      const resumedAt = settledAt + 1500
      fs.writeFileSync(
        transcriptPath,
        [
          {
            step_index: 1,
            source: 'MODEL',
            type: 'PLANNER_RESPONSE',
            created_at: new Date(checkTextAt).toISOString(),
            content: 'Ruled check job as no conflict.',
          },
        ]
          .map((s) => JSON.stringify(s))
          .join('\n') + '\n',
      )

      // Agent explicitly resumes parent after check summary: MUST exclude up to resumedAt!
      const resumed = resumeParentMain(['resume', '--connection-id', connId], {
        dir: connectionsDir,
        now: resumedAt,
      })
      assert.equal(resumed.ok, true)
      const restored = readTurnMarker(connId, connectionsDir)
      assert.equal(restored.heldParent, null)
      assert.ok(restored.resumedFromPauseAt >= checkTextAt)

      // Stop fires with no new answer text after resume — EVEN WHEN
      // the Stop hook payload itself supplies the earlier check summary as `last_assistant_message`!
      const stopCalls = []
      await handleMirrorTurn(
        'stop',
        JSON.stringify({
          conversationId: convId,
          transcriptPath,
          last_assistant_message: 'Ruled check job as no conflict.',
        }),
        {
          env: {},
          connectionsDir,
          legacyPath,
          call: async (req) => {
            stopCalls.push(req)
            return { ok: true }
          },
        },
      )
      const roomPosts = stopCalls.filter((c) => c.name === 'post_session_message')
      assert.equal(roomPosts.length, 0, 'Stop must not post routine check-only text supplied in last_assistant_message')
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it('does not treat completion of task-415 as completing still-running task-4 when both are parked for different people (ce71a72b)', async () => {
    const {
      appendRequestEvent,
      readRequestState,
      requestRefForWrite,
      setCurrentRequest,
      turnAmbiguity,
      UNSTATED,
    } = await import('./requests.mjs')
    const { prepareDevspecToolInput } = await import('./devspec-tool-input.mjs')
    const { writeLocalBond } = await import('./remote-control-state.mjs')
    const {
      readOwnedIds,
      reconcileCompletedOwnedWork,
      recordOwnedLaunch,
      recordTurnWake,
      restoreHeldParentIfResumed,
    } = await import('./mirror-turn.mjs')

    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'devspec-task-id-boundary-'))
    try {
      const rcDir = path.join(tmpHome, '.devspec', 'remote-control')
      const connectionsDir = path.join(rcDir, 'connections')
      fs.mkdirSync(connectionsDir, { recursive: true })
      const connId = '972c8895-0000-4000-8000-000000000231'
      const projId = '972c8895-0000-4000-8000-000000000232'
      const reqAlice = '972c8895-0000-4000-8000-000000000233'
      const reqBob = '972c8895-0000-4000-8000-000000000234'
      const noticeId = '972c8895-0000-4000-8000-000000000235'
      const convId = '972c8895-0000-4000-8000-000000000236'
      const taskAlice = `${convId}/task-4`
      const taskBob = `${convId}/task-415`
      const transcriptPath = path.join(tmpHome, 'transcript.jsonl')
      const t0 = Date.now() - 10_000

      writeLocalBond(convId, { connection_id: connId }, rcDir)
      fs.writeFileSync(
        path.join(connectionsDir, `${connId}.json`),
        JSON.stringify({
          enabled: true,
          connection_id: connId,
          project_id: projId,
          local_id: convId,
          transcript_path: transcriptPath,
          agent_name: 'Antigravity',
        }),
      )
      appendRequestEvent(connId, { op: 'open', id: reqAlice, kind: 'command', requested_by: 'alice' }, { dir: connectionsDir })
      appendRequestEvent(connId, { op: 'open', id: reqBob, kind: 'command', requested_by: 'bob' }, { dir: connectionsDir })
      setCurrentRequest(connId, reqAlice, { dir: connectionsDir })
      appendRequestEvent(connId, { op: 'launch', key: taskAlice, kind: 'shell', notifies: true, request: reqAlice, also: [] }, { dir: connectionsDir })
      appendRequestEvent(connId, { op: 'launch', key: taskBob, kind: 'shell', notifies: true, request: reqBob, also: [] }, { dir: connectionsDir })

      writeTurnMarker(connId, { startedAt: t0, remoteTurn: true, otherWake: true, held: true }, connectionsDir)
      recordOwnedLaunch(connId, { id: taskAlice, kind: 'command', label: 'Alice task-4' }, { dir: connectionsDir, now: t0 + 100 })
      recordOwnedLaunch(connId, { id: taskBob, kind: 'command', label: 'Bob task-415' }, { dir: connectionsDir, now: t0 + 200 })

      recordTurnWake(
        connId,
        {
          type: 'canonical_system_notices',
          execute_notice_ids: [noticeId],
          ingress: { system_notices: [{ notice_id: noticeId, audience: 'for_the_record' }] },
        },
        connectionsDir,
        t0 + 1000,
      )
      setCurrentRequest(connId, UNSTATED, { dir: connectionsDir })

      // ONLY task-415 completes — task-4 is STILL running!
      const completionStep = {
        step_index: 1,
        source: 'SYSTEM',
        type: 'SYSTEM_MESSAGE',
        created_at: new Date(t0 + 2000).toISOString(),
        content: `[Message] sender=${taskBob} content=Background command "task-415" completed. Output saved to /tmp/brain/${convId}/.system_generated/tasks/task-415.log`,
      }
      fs.writeFileSync(transcriptPath, JSON.stringify(completionStep) + '\n')

      const marker = readTurnMarker(connId, connectionsDir)
      const reconciled = reconcileCompletedOwnedWork(connId, marker, transcriptPath, connectionsDir)
      assert.deepEqual(reconciled.endedOwnedIds, [taskBob])
      assert.deepEqual(readOwnedIds(connId, marker, connectionsDir), [taskAlice])

      const res = restoreHeldParentIfResumed(connId, readTurnMarker(connId, connectionsDir), {
        dir: connectionsDir,
        reconciled,
        latestStep: completionStep,
        now: t0 + 2500,
        allowQuietNoticeResume: true,
      })
      assert.equal(res.restored, true)

      const state = readRequestState(connId, { dir: connectionsDir })
      assert.equal(requestRefForWrite(state), reqBob)
      assert.equal(turnAmbiguity(state), null, 'still-running task-4 must not inject Alice into Bob resumed turn')

      // Next DevSpec write is ALLOWED and stamped with reqBob without false ambiguity!
      const preOut = prepareDevspecToolInput(
        {
          conversationId: convId,
          transcriptPath,
          tool_name: 'call_mcp_tool',
          tool_input: {
            ServerName: 'devspec_devspec',
            ToolName: 'update_task',
            Arguments: { task_id: '972c8895-0000-4000-8000-000000000239', status: 'in_progress' },
          },
        },
        { home: tmpHome, env: {}, now: t0 + 3000 },
      )
      assert.equal(preOut.decision, 'allow')
      assert.equal(preOut?.hookSpecificOutput?.updatedInput?.Arguments?.request_ref, reqBob)
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it('preserves multi-requester turnAmbiguity when a prompt-bearing PreInvocation resumes after two different people launches completed in the pause (ce71a72b)', async () => {
    const {
      appendRequestEvent,
      readRequestState,
      setCurrentRequest,
      turnAmbiguity,
      UNSTATED,
    } = await import('./requests.mjs')
    const { recordCheckJobRuled, recordOwnedEnd, recordOwnedLaunch, recordTurnWake } =
      await import('./mirror-turn.mjs')

    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'devspec-prompt-resume-ambiguity-'))
    try {
      const connectionsDir = path.join(tmpHome, 'connections')
      const legacyPath = path.join(tmpHome, 'legacy.json')
      fs.mkdirSync(connectionsDir, { recursive: true })
      const connId = '972c8895-0000-4000-8000-000000000241'
      const sessId = '972c8895-0000-4000-8000-000000000242'
      const reqAlice = '972c8895-0000-4000-8000-000000000243'
      const reqBob = '972c8895-0000-4000-8000-000000000244'
      const jobId = '972c8895-0000-4000-8000-000000000245'
      const convId = 'conv-prompt-ambiguity'
      const taskAlice = `${convId}/task-alice`
      const taskBob = `${convId}/task-bob`
      const transcriptPath = path.join(tmpHome, 'transcript.jsonl')
      const t0 = Date.now() - 10_000

      appendRequestEvent(connId, { op: 'open', id: reqAlice, kind: 'command', requested_by: 'alice' }, { dir: connectionsDir })
      appendRequestEvent(connId, { op: 'open', id: reqBob, kind: 'command', requested_by: 'bob' }, { dir: connectionsDir })
      setCurrentRequest(connId, reqAlice, { dir: connectionsDir })
      appendRequestEvent(connId, { op: 'launch', key: taskAlice, kind: 'shell', notifies: true, request: reqAlice, also: [] }, { dir: connectionsDir })
      appendRequestEvent(connId, { op: 'launch', key: taskBob, kind: 'shell', notifies: true, request: reqBob, also: [] }, { dir: connectionsDir })

      writeTurnMarker(connId, { startedAt: t0, remoteTurn: true, otherWake: true, held: true }, connectionsDir)
      recordOwnedLaunch(connId, { id: taskAlice, kind: 'command', label: 'Alice task' }, { dir: connectionsDir, now: t0 + 100 })
      recordOwnedLaunch(connId, { id: taskBob, kind: 'command', label: 'Bob task' }, { dir: connectionsDir, now: t0 + 200 })

      recordTurnWake(connId, { type: 'check_job', check_job_id: jobId }, connectionsDir, t0 + 1000)
      setCurrentRequest(connId, UNSTATED, { dir: connectionsDir })
      recordCheckJobRuled(connId, connectionsDir, { jobId, now: t0 + 1500 })

      // Both Alice's and Bob's launches finish; latest notification names ONLY Bob's launch,
      // AND the hook payload also includes an explicit `prompt` field with Bob's notification!
      recordOwnedEnd(connId, taskAlice, { dir: connectionsDir, now: t0 + 1800 })
      const bobNotif = `[Message] sender=${taskBob} content=Task id "${taskBob}" finished with result:\nDone`
      fs.writeFileSync(
        transcriptPath,
        JSON.stringify({
          step_index: 1,
          source: 'SYSTEM',
          type: 'SYSTEM_MESSAGE',
          created_at: new Date(t0 + 2000).toISOString(),
          content: bobNotif,
        }) + '\n',
      )
      fs.writeFileSync(
        path.join(connectionsDir, `${connId}.json`),
        JSON.stringify({
          enabled: true,
          connection_id: connId,
          session_id: sessId,
          agent_name: 'Antigravity',
          local_id: convId,
          transcript_path: transcriptPath,
          mcp_url: 'https://example.invalid/api/mcp',
          token: 'test-token',
          connection_capability: 'dvsc_test',
        }),
      )

      await handleMirrorTurn(
        'user_prompt',
        JSON.stringify({ conversationId: convId, transcriptPath, prompt: bobNotif }),
        { env: {}, connectionsDir, legacyPath, call: async () => ({ ok: true }) },
      )

      const state = readRequestState(connId, { dir: connectionsDir })
      assert.deepEqual(
        new Set([state.current, ...state.joined]),
        new Set([reqAlice, reqBob]),
        'prompt-bearing resume must preserve BOTH Alice and Bob requests',
      )
      const ambiguity = turnAmbiguity(state)
      assert.ok(Array.isArray(ambiguity) && ambiguity.length === 2)
      assert.deepEqual(new Set(ambiguity.map((e) => e.id)), new Set([reqAlice, reqBob]))
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it('never posts hook last_assistant_message on Stop after a quiet-notice resume when the transcript is unavailable (02f4ce2b)', async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'devspec-stop-no-transcript-notice-'))
    const connectionsDir = path.join(tmpHome, '.devspec', 'remote-control', 'connections')
    const legacyPath = path.join(tmpHome, '.devspec', 'remote-control.json')
    fs.mkdirSync(connectionsDir, { recursive: true })
    const {
      handleMirrorTurn,
      recordOwnedEnd,
      recordOwnedLaunch,
      recordTurnWake,
      writeTurnMarker,
    } = await import('./mirror-turn.mjs')
    const { resumeParentMain } = await import('./devspec-serve-request.mjs')
    const { appendRequestEvent, setCurrentRequest, UNSTATED } = await import('./requests.mjs')
    const { writeLocalBond } = await import('./remote-control-state.mjs')

    try {
      const connId = '11111111-1111-4111-8111-111111111961'
      const sessId = '22222222-2222-4222-8222-222222222961'
      const convId = '33333333-3333-4333-8333-333333333961'
      const reqId = '44444444-4444-4444-8444-444444444961'
      const noticeId = '55555555-5555-4555-8555-555555555961'
      const taskId = `${convId}/task-17`
      const missingTranscript = path.join(tmpHome, 'does-not-exist-transcript.jsonl')
      const t0 = Date.now() - 10_000

      writeLocalBond(convId, connId, { dir: connectionsDir })
      fs.writeFileSync(
        path.join(connectionsDir, `${connId}.json`),
        JSON.stringify({
          enabled: true,
          connection_id: connId,
          session_id: sessId,
          agent_name: 'Antigravity',
          local_id: convId,
          transcript_path: missingTranscript,
          mcp_url: 'https://example.invalid/api/mcp',
          token: 'test-token',
          connection_capability: 'dvsc_test',
        }),
      )

      appendRequestEvent(connId, { op: 'open', id: reqId, kind: 'command', requested_by: 'u-alice' }, { dir: connectionsDir })
      appendRequestEvent(connId, { op: 'current', ref: reqId }, { dir: connectionsDir })
      appendRequestEvent(connId, { op: 'launch', key: taskId, kind: 'shell', notifies: true, request: reqId, also: [] }, { dir: connectionsDir })

      writeTurnMarker(connId, { startedAt: t0, remoteTurn: true, otherWake: true, held: true }, connectionsDir)
      recordOwnedLaunch(connId, { id: taskId, kind: 'command', label: 'Build' }, { dir: connectionsDir, now: t0 + 100 })
      recordTurnWake(
        connId,
        {
          type: 'canonical_system_notices',
          execute_notice_ids: [noticeId],
          ingress: {
            system_notices: [{ notice_id: noticeId, audience: 'for_the_record', topic: 'deploy_failed' }],
          },
        },
        connectionsDir,
        t0 + 1000,
      )
      setCurrentRequest(connId, UNSTATED, { dir: connectionsDir })
      recordOwnedEnd(connId, taskId, { dir: connectionsDir, now: t0 + 1500 })

      // Agent finishes quiet notice and explicitly resumes parent, with no transcript file on disk.
      const resumed = resumeParentMain(['--connection-id', connId], { dir: connectionsDir, now: t0 + 2000 })
      assert.equal(resumed.ok, true)

      const calls = []
      await handleMirrorTurn(
        'stop',
        JSON.stringify({
          conversationId: convId,
          transcriptPath: missingTranscript,
          last_assistant_message: 'Quiet notice handled — no reply needed.',
        }),
        {
          env: {},
          connectionsDir,
          legacyPath,
          call: async (req) => {
            calls.push(req)
            return { ok: true }
          },
        },
      )

      const posts = calls.filter((c) => c.name === 'post_session_message')
      assert.equal(posts.length, 0, 'Stop must never post unverified hook last_assistant_message after a notice pause when transcript is unavailable')
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it('never posts check last_assistant_message on Stop after explicit resume when the transcript is unavailable (a2d9f38f)', async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'devspec-stop-no-transcript-check-'))
    const connectionsDir = path.join(tmpHome, '.devspec', 'remote-control', 'connections')
    const legacyPath = path.join(tmpHome, '.devspec', 'remote-control.json')
    fs.mkdirSync(connectionsDir, { recursive: true })
    const {
      handleMirrorTurn,
      recordCheckJobRuled,
      recordOwnedEnd,
      recordOwnedLaunch,
      recordTurnWake,
      writeTurnMarker,
    } = await import('./mirror-turn.mjs')
    const { resumeParentMain } = await import('./devspec-serve-request.mjs')
    const { appendRequestEvent, setCurrentRequest, UNSTATED } = await import('./requests.mjs')
    const { writeLocalBond } = await import('./remote-control-state.mjs')

    try {
      const connId = '11111111-1111-4111-8111-111111111962'
      const sessId = '22222222-2222-4222-8222-222222222962'
      const convId = '33333333-3333-4333-8333-333333333962'
      const reqId = '44444444-4444-4444-8444-444444444962'
      const jobId = '55555555-5555-4555-8555-555555555962'
      const taskId = `${convId}/task-17`
      const missingTranscript = path.join(tmpHome, 'missing-check-transcript.jsonl')
      const t0 = Date.now() - 10_000

      writeLocalBond(convId, connId, { dir: connectionsDir })
      fs.writeFileSync(
        path.join(connectionsDir, `${connId}.json`),
        JSON.stringify({
          enabled: true,
          connection_id: connId,
          session_id: sessId,
          agent_name: 'Antigravity',
          local_id: convId,
          transcript_path: missingTranscript,
          mcp_url: 'https://example.invalid/api/mcp',
          token: 'test-token',
          connection_capability: 'dvsc_test',
        }),
      )

      appendRequestEvent(connId, { op: 'open', id: reqId, kind: 'command', requested_by: 'u-alice' }, { dir: connectionsDir })
      appendRequestEvent(connId, { op: 'current', ref: reqId }, { dir: connectionsDir })
      appendRequestEvent(connId, { op: 'launch', key: taskId, kind: 'shell', notifies: true, request: reqId, also: [] }, { dir: connectionsDir })

      writeTurnMarker(connId, { startedAt: t0, remoteTurn: true, otherWake: true, held: true }, connectionsDir)
      recordOwnedLaunch(connId, { id: taskId, kind: 'command', label: 'Build' }, { dir: connectionsDir, now: t0 + 100 })
      recordTurnWake(connId, { type: 'check_job', check_job_id: jobId }, connectionsDir, t0 + 1000)
      setCurrentRequest(connId, UNSTATED, { dir: connectionsDir })
      recordOwnedEnd(connId, taskId, { dir: connectionsDir, now: t0 + 1400 })
      recordCheckJobRuled(connId, connectionsDir, { jobId, now: t0 + 1600 })

      // Settled check pause resumes explicitly with no transcript available on disk.
      const resumed = resumeParentMain(['resume', '--connection-id', connId], {
        dir: connectionsDir,
        now: t0 + 2000,
      })
      assert.equal(resumed.ok, true)

      const calls = []
      await handleMirrorTurn(
        'stop',
        JSON.stringify({
          conversationId: convId,
          transcriptPath: missingTranscript,
          last_assistant_message: 'Ruled check job cleanly — no conflict.',
        }),
        {
          env: {},
          connectionsDir,
          legacyPath,
          call: async (req) => {
            calls.push(req)
            return { ok: true }
          },
        },
      )

      const posts = calls.filter((c) => c.name === 'post_session_message')
      assert.equal(posts.length, 0, 'Stop must never post check closing words as completing the parent command when transcript is unavailable')
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it('rejects another conversation completion of task-17 so it never marks this conversation parent task-17 finished or restores its request (ce71a72b)', async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'devspec-cross-conv-task-id-'))
    const connectionsDir = path.join(tmpHome, '.devspec', 'remote-control', 'connections')
    fs.mkdirSync(connectionsDir, { recursive: true })
    const {
      readOwnedIds,
      readTurnMarker,
      reconcileCompletedOwnedWork,
      recordCheckJobRuled,
      recordOwnedLaunch,
      recordTurnWake,
      restoreHeldParentIfResumed,
      stepMatchesOwnedId,
      writeTurnMarker,
    } = await import('./mirror-turn.mjs')
    const { appendRequestEvent, readRequestState, setCurrentRequest, UNSTATED } = await import('./requests.mjs')

    try {
      const connId = '11111111-1111-4111-8111-111111111963'
      const convA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
      const convB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
      const reqAlice = '44444444-4444-4444-8444-444444444963'
      const jobId = '55555555-5555-4555-8555-555555555963'
      const taskA = `${convA}/task-17`
      const transcriptDir = path.join(tmpHome, 'brain', convA, '.system_generated', 'logs')
      fs.mkdirSync(transcriptDir, { recursive: true })
      const transcriptPath = path.join(transcriptDir, 'transcript.jsonl')
      const t0 = Date.now() - 10_000

      // Direct matcher checks across formats naming another conversation.
      const otherLogNotif = `[Message] Background command "task-17" completed. Output saved to /brain/${convB}/.system_generated/tasks/task-17.log`
      const otherSenderNotif = `[Message] sender=${convB}/task-17 content=Task id "task-17" finished`
      const otherConvFieldNotif = `[Message] conversation_id=${convB} content=Background command "task-17" completed.`
      const ownLogNotif = `[Message] Background command "task-17" completed. Output saved to /brain/${convA}/.system_generated/tasks/task-17.log`
      assert.equal(stepMatchesOwnedId(otherLogNotif, taskA, { conversationId: convA }), false)
      assert.equal(stepMatchesOwnedId(otherSenderNotif, taskA, { conversationId: convA }), false)
      assert.equal(stepMatchesOwnedId(otherConvFieldNotif, taskA, { conversationId: convA }), false)
      assert.equal(stepMatchesOwnedId(otherLogNotif, 'task-17', { conversationId: convA }), false)
      assert.equal(stepMatchesOwnedId(otherSenderNotif, 'task-17', { conversationId: convA }), false)
      assert.equal(stepMatchesOwnedId(ownLogNotif, taskA, { conversationId: convA }), true)
      assert.equal(stepMatchesOwnedId(ownLogNotif, 'task-17', { conversationId: convA }), true)

      fs.writeFileSync(
        path.join(connectionsDir, `${connId}.json`),
        JSON.stringify({
          enabled: true,
          connection_id: connId,
          local_id: convA,
          transcript_path: transcriptPath,
        }),
      )

      appendRequestEvent(connId, { op: 'open', id: reqAlice, kind: 'command', requested_by: 'u-alice' }, { dir: connectionsDir })
      appendRequestEvent(connId, { op: 'current', ref: reqAlice }, { dir: connectionsDir })
      appendRequestEvent(connId, { op: 'launch', key: taskA, kind: 'shell', notifies: true, request: reqAlice, also: [] }, { dir: connectionsDir })

      writeTurnMarker(connId, { startedAt: t0, remoteTurn: true, otherWake: true, held: true }, connectionsDir)
      recordOwnedLaunch(connId, { id: taskA, kind: 'command', label: 'Alice task-17' }, { dir: connectionsDir, now: t0 + 100 })
      recordTurnWake(connId, { type: 'check_job', check_job_id: jobId }, connectionsDir, t0 + 1000)
      setCurrentRequest(connId, UNSTATED, { dir: connectionsDir })
      recordCheckJobRuled(connId, connectionsDir, { jobId, now: t0 + 1500 })

      // Another conversation (convB) finishes its own task-17!
      const foreignStep = {
        step_index: 1,
        source: 'SYSTEM',
        type: 'SYSTEM_MESSAGE',
        created_at: new Date(t0 + 2000).toISOString(),
        content: otherLogNotif,
      }
      fs.writeFileSync(transcriptPath, `${JSON.stringify(foreignStep)}\n`)

      const marker = readTurnMarker(connId, connectionsDir)
      const reconciled = reconcileCompletedOwnedWork(connId, marker, transcriptPath, connectionsDir, {
        conversationId: convA,
      })
      assert.deepEqual(reconciled.endedOwnedIds, [], 'foreign conversation task-17 must not mark convA task-17 ended')
      assert.deepEqual(readOwnedIds(connId, marker, connectionsDir), [taskA], 'convA task-17 must remain running')

      const res = restoreHeldParentIfResumed(connId, marker, {
        dir: connectionsDir,
        reconciled,
        latestStep: foreignStep,
        conversationId: convA,
        now: t0 + 2100,
      })
      assert.equal(res.restored, false, 'foreign conversation task-17 must never restore convA parked parent')
      const state = readRequestState(connId, { dir: connectionsDir })
      assert.equal(state.current, null, 'unrelated parent request must remain unstated when foreign task-17 completes')
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it('refuses plain resume on an unanswered needs_person notice but allows explicit --settled-quietly resume when settled with no reply needed (02f4ce2b, a2d9f38f)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'devspec-unanswered-needs-person-resume-'))
    const {
      pendingParentResumeHint,
      recordNoticeReply,
      recordNoticeReplyAccepted,
      recordOwnedEnd,
      recordOwnedLaunch,
      recordTurnWake,
      restoreHeldParentIfResumed,
      writeTurnMarker,
    } = await import('./mirror-turn.mjs')
    const { resumeParentMain } = await import('./devspec-serve-request.mjs')
    const { appendRequestEvent, requestRefForWrite, readRequestState, setCurrentRequest, UNSTATED } = await import('./requests.mjs')

    try {
      const connId = '11111111-1111-4111-8111-111111111971'
      const reqId = '44444444-4444-4444-8444-444444444971'
      const noticeId = '55555555-5555-4555-8555-555555555971'
      const taskId = 'conv-np/task-1'
      const t0 = Date.now() - 10_000

      appendRequestEvent(connId, { op: 'open', id: reqId, kind: 'command' }, { dir: tmpDir })
      setCurrentRequest(connId, reqId, { dir: tmpDir })
      appendRequestEvent(connId, { op: 'launch', key: taskId, kind: 'shell', notifies: true, request: reqId, also: [] }, { dir: tmpDir })

      writeTurnMarker(connId, { startedAt: t0, remoteTurn: true, otherWake: true, held: true }, tmpDir)
      recordOwnedLaunch(connId, { id: taskId, kind: 'command', label: 'Build' }, { dir: tmpDir, now: t0 + 100 })
      recordTurnWake(
        connId,
        {
          type: 'canonical_system_notices',
          execute_notice_ids: [noticeId],
          ingress: { system_notices: [{ notice_id: noticeId, audience: 'needs_person' }] },
        },
        tmpDir,
        t0 + 1000,
      )
      setCurrentRequest(connId, UNSTATED, { dir: tmpDir })
      recordOwnedEnd(connId, taskId, { dir: tmpDir, now: t0 + 1500 })

      // While needs_person notice has no accepted reply:
      // - plain resume & plain restoreHeldParentIfResumed({ allowQuietNoticeResume: true }) STILL refuse (02f4ce2b)
      // - PreInvocation hint surfaces BOTH reply-then-resume AND `--settled-quietly` (a2d9f38f)
      const markerBefore = readTurnMarker(connId, tmpDir)
      const hintQuiet = pendingParentResumeHint(connId, markerBefore, { dir: tmpDir })
      assert.ok(hintQuiet?.ephemeralMessage?.includes(`resume --connection-id ${connId} --settled-quietly`))
      const refusedResume = resumeParentMain(['resume', '--connection-id', connId], { dir: tmpDir, now: t0 + 2000 })
      assert.equal(refusedResume.ok, false)
      assert.ok(refusedResume.error?.includes('--settled-quietly'))
      const refusedRestore = restoreHeldParentIfResumed(connId, markerBefore, {
        dir: tmpDir,
        now: t0 + 2000,
        allowQuietNoticeResume: true,
      })
      assert.equal(refusedRestore.restored, false)
      assert.ok(readTurnMarker(connId, tmpDir).heldParent)

      // If a notice reply WAS attempted and refused (unaccepted), EVEN --settled-quietly MUST refuse!
      recordNoticeReply(connId, tmpDir, t0 + 2100)
      assert.equal(pendingParentResumeHint(connId, readTurnMarker(connId, tmpDir), { dir: tmpDir }), null)
      const refusedAfterUnaccepted = resumeParentMain(
        ['resume', '--connection-id', connId, '--settled-quietly'],
        { dir: tmpDir, now: t0 + 2200 },
      )
      assert.equal(refusedAfterUnaccepted.ok, false)

      // Once an accepted notice reply lands, plain resume succeeds!
      recordNoticeReplyAccepted(connId, tmpDir, t0 + 2500, { noticeIds: [noticeId] })
      const hintAfter = pendingParentResumeHint(connId, readTurnMarker(connId, tmpDir), { dir: tmpDir })
      assert.ok(hintAfter?.ephemeralMessage?.includes(`resume --connection-id ${connId}`))
      const resumed = resumeParentMain(['resume', '--connection-id', connId], { dir: tmpDir, now: t0 + 3000 })
      assert.equal(resumed.ok, true)
      assert.equal(readTurnMarker(connId, tmpDir).heldParent, null)

      // Separate connection: agent settles a needs_person notice quietly (no reply attempted)
      // and explicitly confirms with `resume --settled-quietly` — MUST restore parent & request mid-turn!
      const connId2 = '11111111-1111-4111-8111-111111111975'
      const reqId2 = '44444444-4444-4444-8444-444444444975'
      const taskId2 = 'conv-np2/task-2'
      appendRequestEvent(connId2, { op: 'open', id: reqId2, kind: 'command' }, { dir: tmpDir })
      setCurrentRequest(connId2, reqId2, { dir: tmpDir })
      appendRequestEvent(connId2, { op: 'launch', key: taskId2, kind: 'shell', notifies: true, request: reqId2, also: [] }, { dir: tmpDir })
      writeTurnMarker(connId2, { startedAt: t0, remoteTurn: true, otherWake: true, held: true }, tmpDir)
      recordOwnedLaunch(connId2, { id: taskId2, kind: 'command', label: 'Build 2' }, { dir: tmpDir, now: t0 + 100 })
      recordTurnWake(
        connId2,
        {
          type: 'canonical_system_notices',
          execute_notice_ids: [noticeId],
          ingress: { system_notices: [{ notice_id: noticeId, audience: 'needs_person' }] },
        },
        tmpDir,
        t0 + 1000,
      )
      setCurrentRequest(connId2, UNSTATED, { dir: tmpDir })
      recordOwnedEnd(connId2, taskId2, { dir: tmpDir, now: t0 + 1500 })

      const quietResumed = resumeParentMain(
        ['resume', '--connection-id', connId2, '--settled-quietly'],
        { dir: tmpDir, now: t0 + 2000 },
      )
      assert.equal(quietResumed.ok, true)
      assert.equal(readTurnMarker(connId2, tmpDir).heldParent, null)
      assert.equal(requestRefForWrite(readRequestState(connId2, { dir: tmpDir })), reqId2)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('keeps parked check state intact on Stop while parent task is still waiting and a batched check job still has remaining entries (a2d9f38f)', async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'devspec-stop-keeps-unsettled-check-'))
    const connectionsDir = path.join(tmpHome, '.devspec', 'remote-control', 'connections')
    const legacyPath = path.join(tmpHome, '.devspec', 'remote-control.json')
    fs.mkdirSync(connectionsDir, { recursive: true })
    const {
      handleMirrorTurn,
      readTurnMarker,
      recordCheckJobRuled,
      recordOwnedLaunch,
      recordTurnWake,
      writeTurnMarker,
    } = await import('./mirror-turn.mjs')
    const { writeLocalBond } = await import('./remote-control-state.mjs')

    try {
      const connId = '11111111-1111-4111-8111-111111111972'
      const sessId = '22222222-2222-4222-8222-222222222972'
      const convId = '33333333-3333-4333-8333-333333333972'
      const job1 = '55555555-5555-4555-8555-555555555972'
      const job2 = '55555555-5555-4555-8555-555555555973'
      const taskId = `${convId}/task-1`
      const t0 = Date.now() - 10_000

      writeLocalBond(convId, connId, { dir: connectionsDir })
      fs.writeFileSync(
        path.join(connectionsDir, `${connId}.json`),
        JSON.stringify({
          enabled: true,
          connection_id: connId,
          session_id: sessId,
          agent_name: 'Antigravity',
          local_id: convId,
          mcp_url: 'https://example.invalid/api/mcp',
          token: 'test-token',
          connection_capability: 'dvsc_test',
        }),
      )

      // Parent task is still running; batched check jobs job1 & job2 wake while paused.
      writeTurnMarker(connId, { startedAt: t0, remoteTurn: true, otherWake: true, held: true }, connectionsDir)
      recordOwnedLaunch(connId, { id: taskId, kind: 'command', label: 'Build' }, { dir: connectionsDir, now: t0 + 100 })
      recordTurnWake(connId, { type: 'check_job', check_job_id: job1 }, connectionsDir, t0 + 1000)
      recordTurnWake(connId, { type: 'check_job', check_job_id: job2 }, connectionsDir, t0 + 1100)

      // Only job1 settles — job2 is still unsettled (and no pause helper is running).
      recordCheckJobRuled(connId, connectionsDir, { jobId: job1, now: t0 + 1500 })
      assert.equal(readTurnMarker(connId, connectionsDir).checkJobRuled, false)

      // Stop fires while parent task is still waiting: MUST keep heldParent + checkJobWake + checkJobIds intact!
      const stopRes = await handleMirrorTurn(
        'stop',
        JSON.stringify({ conversationId: convId }),
        { env: {}, connectionsDir, legacyPath, call: async () => ({ ok: true }) },
      )
      assert.equal(stopRes.held, true)
      const afterStop = readTurnMarker(connId, connectionsDir)
      assert.ok(afterStop.heldParent, 'heldParent must stay parked while batched check job still has remaining entries')
      assert.equal(afterStop.checkJobWake, true, 'checkJobWake must NOT be cleared on Stop while unsettled')
      assert.deepEqual(afterStop.checkJobIds, [job1, job2])

      // Also verify a single-job batched ruling with `remaining > 0` stays parked on Stop!
      const connId2 = '11111111-1111-4111-8111-111111111979'
      const convId2 = '33333333-3333-4333-8333-333333333979'
      const singleJob = '55555555-5555-4555-8555-555555555979'
      const taskId2 = `${convId2}/task-2`
      writeLocalBond(convId2, connId2, { dir: connectionsDir })
      fs.writeFileSync(
        path.join(connectionsDir, `${connId2}.json`),
        JSON.stringify({
          enabled: true,
          connection_id: connId2,
          session_id: sessId,
          agent_name: 'Antigravity',
          local_id: convId2,
          mcp_url: 'https://example.invalid/api/mcp',
          token: 'test-token',
          connection_capability: 'dvsc_test',
        }),
      )
      writeTurnMarker(connId2, { startedAt: t0, remoteTurn: true, otherWake: true, held: true }, connectionsDir)
      recordOwnedLaunch(connId2, { id: taskId2, kind: 'command', label: 'Build 2' }, { dir: connectionsDir, now: t0 + 100 })
      recordTurnWake(connId2, { type: 'check_job', check_job_id: singleJob }, connectionsDir, t0 + 1000)

      const { runPostToolDispatch } = await import('./post-tool-dispatch.mjs')
      await runPostToolDispatch(
        JSON.stringify({
          conversationId: convId2,
          tool_name: 'call_mcp_tool',
          tool_input: {
            ServerName: 'devspec_devspec',
            ToolName: 'record_check_rulings',
            Arguments: { check_job_id: singleJob, rulings: [] },
          },
          tool_response: {
            content: [{ type: 'text', text: JSON.stringify({ settled: false, remaining: 2 }) }],
          },
        }),
        { home: tmpHome, env: {}, call: async () => ({ ok: true }) },
      )
      const stopSingleRes = await handleMirrorTurn(
        'stop',
        JSON.stringify({ conversationId: convId2 }),
        { env: {}, connectionsDir, legacyPath, call: async () => ({ ok: true }) },
      )
      assert.equal(stopSingleRes.held, true)
      const afterSingleStop = readTurnMarker(connId2, connectionsDir)
      assert.ok(afterSingleStop.heldParent, 'heldParent must stay parked when single batched ruling still has remaining entries')
      assert.equal(afterSingleStop.checkJobWake, true)
      assert.equal(afterSingleStop.checkJobRemainingEntries, true)

      // Even if the parent's LAST launch finishes first (`outstandingIds` is empty!),
      // Stop MUST still preserve the pause marker while batched check entries remain!
      const { recordOwnedEnd } = await import('./mirror-turn.mjs')
      recordOwnedEnd(connId2, taskId2, { dir: connectionsDir, now: t0 + 1800 })
      const stopAfterParentFinished = await handleMirrorTurn(
        'stop',
        JSON.stringify({ conversationId: convId2 }),
        { env: {}, connectionsDir, legacyPath, call: async () => ({ ok: true }) },
      )
      assert.equal(stopAfterParentFinished.held, true)
      const markerStillHeld = readTurnMarker(connId2, connectionsDir)
      assert.ok(markerStillHeld?.heldParent, 'Stop must preserve pause marker even when parent last launch finished first')
      assert.equal(markerStillHeld.checkJobWake, true)
      assert.equal(markerStillHeld.checkJobRemainingEntries, true)
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it('allows a DevSpec write with unknown requester attribution when only one human requester is parked during a quiet notice, and still denies when two distinct requesters are in play (ce71a72b)', async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'devspec-quiet-notice-write-attrib-'))
    const rcDir = path.join(tmpHome, '.devspec', 'remote-control')
    const connectionsDir = path.join(rcDir, 'connections')
    fs.mkdirSync(connectionsDir, { recursive: true })
    const { recordOwnedEnd, recordOwnedLaunch, recordTurnWake, writeTurnMarker } =
      await import('./mirror-turn.mjs')
    const { prepareDevspecToolInput } = await import('./devspec-tool-input.mjs')
    const { resumeParentMain } = await import('./devspec-serve-request.mjs')
    const { appendRequestEvent, setCurrentRequest, UNSTATED } = await import('./requests.mjs')
    const { writeLocalBond } = await import('./remote-control-state.mjs')

    try {
      const connId = '11111111-1111-4111-8111-111111111981'
      const projId = '22222222-2222-4222-8222-222222222981'
      const reqAlice = '44444444-4444-4444-8444-444444444981'
      const noticeId = '55555555-5555-4555-8555-555555555981'
      const convId = 'conv-quiet-notice-single'
      const taskId = `${convId}/task-9`
      const t0 = Date.now() - 10_000

      writeLocalBond(convId, { connection_id: connId }, rcDir)
      fs.writeFileSync(
        path.join(connectionsDir, `${connId}.json`),
        JSON.stringify({
          enabled: true,
          connection_id: connId,
          project_id: projId,
          local_id: convId,
          agent_name: 'Antigravity',
        }),
      )

      appendRequestEvent(connId, { op: 'open', id: reqAlice, kind: 'command', requested_by: 'u-alice' }, { dir: connectionsDir })
      setCurrentRequest(connId, reqAlice, { dir: connectionsDir })
      appendRequestEvent(connId, { op: 'launch', key: taskId, kind: 'shell', notifies: true, request: reqAlice, also: [] }, { dir: connectionsDir })
      writeTurnMarker(connId, { startedAt: t0, remoteTurn: true, otherWake: true, held: true }, connectionsDir)
      recordOwnedLaunch(connId, { id: taskId, kind: 'command', label: 'Build' }, { dir: connectionsDir, now: t0 + 100 })
      recordTurnWake(
        connId,
        {
          type: 'canonical_system_notices',
          execute_notice_ids: [noticeId],
          ingress: { system_notices: [{ notice_id: noticeId, audience: 'for_the_record', topic: 'deploy_failed' }] },
        },
        connectionsDir,
        t0 + 1000,
      )
      setCurrentRequest(connId, UNSTATED, { dir: connectionsDir })
      recordOwnedEnd(connId, taskId, { dir: connectionsDir, now: t0 + 1500 })

      // With only ONE possible human requester (notice follow-up vs Alice), PreToolUse
      // MUST NOT deny the write: it proceeds with unknown requester attribution (ce71a72b).
      const allowedUnstated = prepareDevspecToolInput(
        {
          conversationId: convId,
          tool_name: 'call_mcp_tool',
          tool_input: {
            ServerName: 'devspec_devspec',
            ToolName: 'create_task',
            Arguments: { title: 'Follow-up', intent: 'test', description: 'test', idempotency_key: 'k1' },
          },
        },
        { home: tmpHome, env: {}, now: t0 + 2000 },
      )
      assert.notEqual(allowedUnstated?.decision, 'deny')
      assert.equal(allowedUnstated?.hookSpecificOutput?.updatedInput?.Arguments?.request_ref, undefined)

      // Once resumed, the exact same write carries Alice's known parent request_ref!
      const resumed = resumeParentMain(['resume', '--connection-id', connId], { dir: connectionsDir, now: t0 + 2100 })
      assert.equal(resumed.ok, true)
      const allowedResumed = prepareDevspecToolInput(
        {
          conversationId: convId,
          tool_name: 'call_mcp_tool',
          tool_input: {
            ServerName: 'devspec_devspec',
            ToolName: 'create_task',
            Arguments: { title: 'Follow-up', intent: 'test', description: 'test', idempotency_key: 'k2' },
          },
        },
        { home: tmpHome, env: {}, now: t0 + 2200 },
      )
      assert.notEqual(allowedResumed?.decision, 'deny')
      assert.equal(allowedResumed?.hookSpecificOutput?.updatedInput?.Arguments?.request_ref, reqAlice)

      // When TWO distinct human requesters (Alice + Bob) completed in the parked parent,
      // PreToolUse MUST still deny and ask which person's request the write serves!
      const connId2 = '11111111-1111-4111-8111-111111111982'
      const reqBob = '44444444-4444-4444-8444-444444444982'
      const convId2 = 'conv-quiet-notice-multi'
      const taskA = `${convId2}/task-a`
      const taskB = `${convId2}/task-b`
      writeLocalBond(convId2, { connection_id: connId2 }, rcDir)
      fs.writeFileSync(
        path.join(connectionsDir, `${connId2}.json`),
        JSON.stringify({
          enabled: true,
          connection_id: connId2,
          project_id: projId,
          local_id: convId2,
          agent_name: 'Antigravity',
        }),
      )
      appendRequestEvent(connId2, { op: 'open', id: reqAlice, kind: 'command', requested_by: 'u-alice' }, { dir: connectionsDir })
      appendRequestEvent(connId2, { op: 'open', id: reqBob, kind: 'command', requested_by: 'u-bob' }, { dir: connectionsDir })
      appendRequestEvent(connId2, { op: 'launch', key: taskA, kind: 'shell', notifies: true, request: reqAlice, also: [] }, { dir: connectionsDir })
      appendRequestEvent(connId2, { op: 'launch', key: taskB, kind: 'shell', notifies: true, request: reqBob, also: [] }, { dir: connectionsDir })
      writeTurnMarker(connId2, { startedAt: t0, remoteTurn: true, otherWake: true, held: true }, connectionsDir)
      recordOwnedLaunch(connId2, { id: taskA, kind: 'command', label: 'Build A' }, { dir: connectionsDir, now: t0 + 100 })
      recordOwnedLaunch(connId2, { id: taskB, kind: 'command', label: 'Build B' }, { dir: connectionsDir, now: t0 + 150 })
      recordTurnWake(
        connId2,
        {
          type: 'canonical_system_notices',
          execute_notice_ids: [noticeId],
          ingress: { system_notices: [{ notice_id: noticeId, audience: 'for_the_record', topic: 'deploy_failed' }] },
        },
        connectionsDir,
        t0 + 1000,
      )
      setCurrentRequest(connId2, UNSTATED, { dir: connectionsDir })
      recordOwnedEnd(connId2, taskA, { dir: connectionsDir, now: t0 + 1500 })
      recordOwnedEnd(connId2, taskB, { dir: connectionsDir, now: t0 + 1600 })

      const deniedMulti = prepareDevspecToolInput(
        {
          conversationId: convId2,
          tool_name: 'call_mcp_tool',
          tool_input: {
            ServerName: 'devspec_devspec',
            ToolName: 'create_task',
            Arguments: { title: 'Multi', intent: 'test', description: 'test', idempotency_key: 'k3' },
          },
        },
        { home: tmpHome, env: {}, now: t0 + 2000 },
      )
      assert.equal(deniedMulti?.decision, 'deny')
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })
})

