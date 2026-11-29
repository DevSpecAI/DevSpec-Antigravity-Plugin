/**
 * Reading one turn's part of an Antigravity conversation transcript (item 69b72464).
 *
 * Antigravity appends each step of a conversation to `transcript.jsonl` as one JSON line,
 * in step order, each stamped with `created_at`. A step whose tool calls were too large for
 * that file is marked `truncated_fields: ['tool_calls']` there and kept whole in
 * `transcript_full.jsonl` beside it. A turn's Activity needs only the steps since the turn
 * began, so these helpers find where the turn starts by walking back from the end of the
 * file, read from there to the end, and look a truncated step up by reading the full
 * transcript back from its end only as far as that step. An earlier turn is never parsed:
 * the walk back stops at the first step older than the turn, and the full-transcript
 * lookup stops at the first step older than the steps it was asked for.
 */

import fs from 'node:fs'

/**
 * How much of a transcript is read at a time when walking back from its end. It decides
 * how many reads a walk takes, never which lines it finds: a line split across two reads
 * is joined before it is looked at, however long it is. 256 KiB holds a typical turn's
 * steps in one read; one step line can be longer (a long tool output), and is joined
 * across as many reads as it needs.
 */
export const TRANSCRIPT_BACKWARD_READ_BYTES = 256 * 1024

/**
 * How many bytes at the start of a turn's part of the transcript are kept to confirm, on
 * the next read, that the file still has the same line there (it was appended to, not
 * rewritten). A comparison, not a cut: when it differs, the turn's start is found again
 * by walking back, so nothing is skipped. 64 bytes covers the opening of a step line
 * (`{"step_index":…,"type":…`), which differs from step to step.
 */
export const TURN_REGION_HEAD_BYTES = 64

const NEWLINE = 0x0a

/**
 * Visit the complete lines of `fd` that end at or before `end`, newest first, with the
 * byte offset each starts at. `visit` returns `true` to stop. The text after the last
 * newline (a line still being written) is visited first, like any other line.
 */
function walkLinesBackward(fd, end, visit, chunkBytes = TRANSCRIPT_BACKWARD_READ_BYTES) {
  let pos = end
  // The bytes from the start of the line being assembled to the end of what is unvisited.
  let pending = Buffer.alloc(0)
  while (pos > 0) {
    const readSize = Math.min(chunkBytes, pos)
    pos -= readSize
    const buf = Buffer.alloc(readSize)
    fs.readSync(fd, buf, 0, readSize, pos)
    const data = pending.length > 0 ? Buffer.concat([buf, pending]) : buf
    let lineEnd = data.length
    for (let i = data.length - 1; i >= 0; i--) {
      if (data[i] !== NEWLINE) continue
      if (lineEnd > i + 1) {
        if (visit(data.subarray(i + 1, lineEnd).toString('utf8'), pos + i + 1) === true) return true
      }
      lineEnd = i
    }
    pending = data.subarray(0, lineEnd)
  }
  if (pending.length > 0) return visit(pending.toString('utf8'), 0) === true
  return false
}

function parseLine(line) {
  const trimmed = line.trim()
  if (!trimmed) return null
  try {
    const step = JSON.parse(trimmed)
    return step && typeof step === 'object' ? step : null
  } catch {
    return null
  }
}

function createdAtMs(step) {
  if (typeof step?.created_at !== 'string') return NaN
  return Date.parse(step.created_at)
}

/**
 * The byte offset in `filePath` where the turn that began at `sinceMs` starts: the line
 * after the newest step created before `sinceMs`, found by walking back from the end. A
 * line with no readable `created_at` (or one still being written) never ends the walk. With
 * no older step in the file the turn starts at 0; with no `sinceMs` the whole file is the
 * turn. The one step of an earlier turn read is that newest older step, the line that says
 * where the turn begins; `readTurnRegion` remembers the answer for the rest of the turn.
 */
export function findTurnStartOffset(filePath, sinceMs, { end = null } = {}) {
  if (typeof sinceMs !== 'number' || !Number.isFinite(sinceMs)) return 0
  const fd = fs.openSync(filePath, 'r')
  try {
    const fileEnd = typeof end === 'number' ? end : fs.fstatSync(fd).size
    let start = fileEnd
    const foundOlder = walkLinesBackward(fd, fileEnd, (line, offset) => {
      const ms = createdAtMs(parseLine(line))
      if (Number.isFinite(ms) && ms < sinceMs) return true
      start = offset
      return false
    })
    return foundOlder ? start : 0
  } finally {
    fs.closeSync(fd)
  }
}

function readBytes(fd, start, length) {
  if (length <= 0) return Buffer.alloc(0)
  const buf = Buffer.alloc(length)
  const read = fs.readSync(fd, buf, 0, length, start)
  return buf.subarray(0, read)
}

/**
 * Read the turn's part of a transcript: from where the turn starts to the end of the file
 * as it is now.
 *
 * `cached` is the previous result for the same turn and file (`{ start, head }`): when the
 * file still has the same bytes at `start` (it was appended to, not rewritten), the start is
 * reused without walking back again. Returns `{ text, start, head, size, mtimeMs }`; a step
 * still being written at the end reads as an unfinished line, and is read whole next time
 * (the file has grown by then).
 */
export function readTurnRegion(filePath, sinceMs, { cached = null } = {}) {
  const stat = fs.statSync(filePath)
  const size = stat.size
  let start = cached ? confirmedRegionStart(filePath, cached, size) : null
  if (start === null) start = findTurnStartOffset(filePath, sinceMs, { end: size })
  const fd = fs.openSync(filePath, 'r')
  try {
    const body = readBytes(fd, start, size - start)
    return {
      text: body.toString('utf8'),
      start,
      head: body.subarray(0, TURN_REGION_HEAD_BYTES).toString('base64'),
      size,
      mtimeMs: stat.mtimeMs,
    }
  } finally {
    fs.closeSync(fd)
  }
}

/** `cached.start` when the file still holds the same line there, else null. */
function confirmedRegionStart(filePath, cached, size) {
  if (!Number.isInteger(cached.start) || cached.start < 0 || cached.start > size) return null
  if (typeof cached.head !== 'string') return null
  const fd = fs.openSync(filePath, 'r')
  try {
    if (cached.start > 0 && readBytes(fd, cached.start - 1, 1)[0] !== NEWLINE) return null
    const headLength = Buffer.from(cached.head, 'base64').length
    const head = readBytes(fd, cached.start, headLength).toString('base64')
    return head === cached.head ? cached.start : null
  } finally {
    fs.closeSync(fd)
  }
}

/** `transcript_full.jsonl` beside a `transcript.jsonl`, or null for any other path. */
export function fullTranscriptPathFor(transcriptPath) {
  if (typeof transcriptPath !== 'string' || !/transcript\.jsonl$/.test(transcriptPath)) return null
  return transcriptPath.replace(/transcript\.jsonl$/, 'transcript_full.jsonl')
}

/**
 * The whole steps for `neededStepIndices` from `transcript_full.jsonl`, read back from its
 * end and no further than the oldest step asked for, so a truncated step in this turn costs
 * reading this turn's part of the full transcript and nothing before it. Returns a Map of
 * step_index → step; a step not found is simply absent (its truncated copy is used).
 */
export function loadFullStepsFromEnd(fullTranscriptPath, neededStepIndices) {
  const found = new Map()
  if (!neededStepIndices || neededStepIndices.size === 0 || !fullTranscriptPath) return found
  const numeric = [...neededStepIndices].filter((i) => typeof i === 'number' && Number.isFinite(i))
  const oldest = numeric.length === neededStepIndices.size ? Math.min(...numeric) : null
  let fd
  try {
    fd = fs.openSync(fullTranscriptPath, 'r')
  } catch {
    return found
  }
  try {
    const end = fs.fstatSync(fd).size
    walkLinesBackward(fd, end, (line) => {
      const step = parseLine(line)
      if (!step) return false
      if (neededStepIndices.has(step.step_index)) {
        found.set(step.step_index, step)
        if (found.size === neededStepIndices.size) return true
      }
      return (
        oldest !== null &&
        typeof step.step_index === 'number' &&
        step.step_index < oldest
      )
    })
  } catch {
    /* an unreadable full transcript leaves the truncated copies in use */
  } finally {
    fs.closeSync(fd)
  }
  return found
}
