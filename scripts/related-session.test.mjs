import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fixtureEnvelope, FIXTURE_ID } from './remote-ingress-test-fixtures.mjs'
import { normalizeRemoteIngressV1 } from './remote-ingress-v1.mjs'
import { createTranscriptStore, observeSessionActivity, sessionActivityView } from './room-transcript.mjs'

test('a related room is a reference, not a prerequisite for command delivery', () => {
  const envelope = fixtureEnvelope()
  const cmd = envelope.commands[0]
  const ref = { kind: 'session', id: FIXTURE_ID.resource, title: 'Previous room', relation: 'referenced', reason: 'Same question', creator: null }
  Object.assign(envelope, { contract_version: '1.6.0', policy_version: '2026-09-24.1', system_notices: [], room_context: { version: 1, coverage: null, messages: [{ message_id: cmd.message_id, state: 'final', addressee: { kind: 'room' }, attachments: cmd.attachments }] }, session_activity: { version: 1, advisory: true, status: 'available', as_of: new Date().toISOString(), revision: `sha256:${'a'.repeat(64)}`, truncated: false, entries: [{ ...ref, status: null }] } })
  envelope.window.policy_version = envelope.policy_version
  const admit = () => normalizeRemoteIngressV1(envelope, FIXTURE_ID.connection)
  const result = admit()
  assert.equal(result.wake, true, result.error)
  const store = createTranscriptStore(FIXTURE_ID.connection, FIXTURE_ID.resource)
  for (let i = 0; i < 2; i++) observeSessionActivity(store, result.envelope.session_activity)
  assert.deepEqual(sessionActivityView(store).items, [ref])
  envelope.session_activity.entries[0].kind = 'unknown'
  const degraded = admit()
  assert.equal(degraded.wake, true)
  assert.equal(degraded.envelope.session_activity.status, 'unavailable')
  assert.deepEqual(degraded.envelope.session_activity.entries, [])
  assert.equal(normalizeRemoteIngressV1(envelope, FIXTURE_ID.resource).ok, false)
})
