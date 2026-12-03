import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SerialLogEntry } from '../src/components/SerialMonitor.tsx';
import {
  filterSerialLogs, isPrinterConnected, mergeSerialLogs, serialLogKey, serializeSerialLogs,
} from '../src/utils/serialMonitor.ts';
import { connectPrinter, SERIAL_BAUDRATES } from '../src/api/appSettings.ts';

function entry(seq: number, values: Partial<SerialLogEntry> = {}): SerialLogEntry {
  return {
    seq, timestamp: 1000 + seq, wall_time: '12:00:00', session_sec: seq / 10,
    job_sec: null, direction: 'RX', level: 'info', message: 'ok', line_number: null,
    gcode: null, response_time_ms: null, error_code: null, ...values,
  };
}

test('overlapping REST snapshots and websocket deltas merge chronologically without duplicates', () => {
  const logs = mergeSerialLogs([entry(2), entry(3)], [entry(1), entry(2)]);
  assert.deepEqual(logs.map((item) => item.seq), [1, 2, 3]);
  assert.equal(mergeSerialLogs(logs, []).length, 3);
});

test('a reset sequence after reconnect retains both sessions and replaces only the same event', () => {
  const old = entry(1, { timestamp: 100 });
  const fresh = entry(1, { timestamp: 200, message: 'Reconnected' });
  const logs = mergeSerialLogs([old], [fresh]);
  assert.equal(logs.length, 2);
  assert.notEqual(serialLogKey(old), serialLogKey(fresh));
  assert.equal(mergeSerialLogs(logs, [{ ...fresh, message: 'Updated' }])[1].message, 'Updated');
});

test('explicit replacement clears history and retention keeps the newest complete entries', () => {
  assert.deepEqual(mergeSerialLogs([entry(1)], [], { replace: true }), []);
  assert.deepEqual(mergeSerialLogs([entry(1)], [entry(2), entry(3)], { limit: 2 }).map((e) => e.seq), [2, 3]);
  assert.deepEqual(mergeSerialLogs([entry(1)], [entry(2)], { limit: 0 }), []);
});

test('temperature noise hiding never suppresses M105 warnings, errors, or error codes', () => {
  const entries = [
    entry(1, { message: 'N1 M105*38', gcode: 'M105', direction: 'TX' }),
    entry(2, { message: 'ok T:200.1 /210.0 B:59.0 /60.0' }),
    entry(3, { message: 'M105 timeout', gcode: 'M105', direction: 'WARN', level: 'warning' }),
    entry(4, { message: 'M105 failed', gcode: 'M105', direction: 'ERR', level: 'error' }),
    entry(5, { message: 'M105 unavailable', gcode: 'M105', error_code: 'READ_ERROR' }),
    entry(6, { message: 'busy: processing', gcode: 'G28' }),
  ];
  assert.deepEqual(filterSerialLogs(entries, { hideM105: true }).map((e) => e.seq), [3, 4, 5, 6]);
});

test('direction and error filters combine with case-insensitive line/code search', () => {
  const entries = [
    entry(1, { direction: 'TX', gcode: 'G1 X3', line_number: 12 }),
    entry(2, { direction: 'RX', level: 'error', message: 'Error: checksum', error_code: 'CHECKSUM' }),
    entry(3, { direction: 'WARN', level: 'warning', message: 'Resend: 12' }),
  ];
  assert.deepEqual(filterSerialLogs(entries, { filter: 'TX', query: 'n12' }).map((e) => e.seq), [1]);
  assert.deepEqual(filterSerialLogs(entries, { filter: 'ERR', query: 'checkSUM' }).map((e) => e.seq), [2]);
  assert.deepEqual(filterSerialLogs(entries, { filter: 'SYS' }).map((e) => e.seq), [3]);
});

test('export preserves command/error context, timestamps, latency and job time', () => {
  const text = serializeSerialLogs([entry(7, {
    message: 'Error: checksum mismatch', direction: 'ERR', level: 'error', line_number: 42,
    gcode: 'G1 X20', error_code: 'CHECKSUM', job_sec: 2.5, response_time_ms: 15.25,
  })]);
  for (const value of ['12:00:00', '@0.700s', 'Job @2.500s', '[ERR]', 'N42', 'CHECKSUM', 'G1 X20', '15.25 ms']) {
    assert.ok(text.includes(value), `Missing ${value} in export`);
  }
});

test('only usable printer states count as connected', () => {
  for (const state of ['OPERATIONAL', 'PRINTING', 'PAUSED', 'CANCELLING']) assert.equal(isPrinterConnected(state), true);
  for (const state of ['CLOSED', 'DISCONNECTED', 'CONNECTING', 'ERROR', '', 'UNKNOWN']) assert.equal(isPrinterConnected(state), false);
});

test('baud choices include every rate accepted by backend app settings', () => {
  assert.deepEqual([...SERIAL_BAUDRATES].sort((a, b) => a - b), [9600, 19200, 38400, 57600, 115200, 230400, 250000, 500000, 1000000]);
});

test('connection cannot fabricate success from empty, malformed, or unready HTTP 200 replies', async () => {
  const originalFetch = globalThis.fetch;
  try {
    for (const body of ['', '<html>Error</html>', 'null', '[]', '{}', '{"success":true}', '{"success":true,"state":"CONNECTING"}']) {
      globalThis.fetch = async () => new Response(body, { status: 200 });
      const result = await connectPrinter({ port: 'COM_TEST', baudrate: 250000, simulator: false });
      assert.equal(result.success, false, body);
      assert.ok(result.error);
    }
  } finally { globalThis.fetch = originalFetch; }
});

test('connection preserves real firmware failure and never falls back to simulation', async () => {
  const originalFetch = globalThis.fetch;
  try {
    let request: RequestInit | undefined;
    globalThis.fetch = async (_input, init) => {
      request = init;
      return Response.json({ state: 'ERROR', error: 'No firmware response on COM_TEST at 250000 baud' }, { status: 503 });
    };
    const result = await connectPrinter({ port: 'COM_TEST', baudrate: 250000, simulator: false });
    assert.equal(result.success, false);
    assert.equal(result.simulator, false);
    assert.equal(result.port, 'COM_TEST');
    assert.match(result.error || '', /No firmware response/);
    assert.equal(JSON.parse(String(request?.body)).simulator, false);
  } finally { globalThis.fetch = originalFetch; }
});

test('explicit ready connection returns firmware-selected port and baud truthfully', async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => Response.json({ success: true, state: 'OPERATIONAL', port: 'COM_TEST', baudrate: 115200, simulator: false });
    const result = await connectPrinter({ port: 'COM_TEST', baudrate: 115200, simulator: false });
    assert.equal(result.success, true);
    assert.equal(result.state, 'OPERATIONAL');
    assert.equal(result.baudrate, 115200);
  } finally { globalThis.fetch = originalFetch; }
});

test('a USB request rejects even an explicitly successful simulator response', async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => Response.json({ success: true, state: 'OPERATIONAL', simulator: true });
    const result = await connectPrinter({ port: 'COM_TEST', simulator: false });
    assert.equal(result.success, false);
    assert.match(result.error || '', /simulator/);
  } finally { globalThis.fetch = originalFetch; }
});
