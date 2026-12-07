import test from 'node:test';
import assert from 'node:assert/strict';
import { initAgentTracing } from '../src/tracing.mjs';
import { runClauseTracePipeline } from '../src/agents.mjs';

const HIGH_RISK =
  'Vendor accepts unlimited liability and irrevocably assigns all intellectual property. ' +
  'Client may terminate at any time without notice and pay net 90.';

test('captures full 3-agent OpenTelemetry gen_ai.* span hierarchy and token metrics', async () => {
  const tracer = await initAgentTracing({ serviceName: 'clausetrace-test' });
  const report = await runClauseTracePipeline(tracer, HIGH_RISK, { injectFault: false });
  const summary = tracer.summary();

  assert.equal(report.riskGrade, 'CRITICAL');
  assert.equal(report.findings.length, 4);
  assert.equal(summary.error_count, 0);

  const ops = summary.spans.map((s) => s.op);
  assert.ok(ops.includes('gen_ai.invoke_agent'));
  assert.ok(ops.includes('gen_ai.execute_tool'));
  assert.ok(ops.includes('gen_ai.handoff'));
  assert.ok(summary.total_input_tokens > 0);
  assert.ok(summary.total_output_tokens > 0);
});

test('traces tool timeout error, records Sentry error event, and recovers cleanly on retry', async () => {
  const tracer = await initAgentTracing({ serviceName: 'clausetrace-fault-test' });
  const report = await runClauseTracePipeline(tracer, HIGH_RISK, { injectFault: true });
  const summary = tracer.summary();

  assert.equal(report.recoveredFromFault, true);
  assert.equal(report.findings.length, 4);
  assert.equal(summary.error_count, 1);
  assert.match(summary.errors[0].message, /ETIMEDOUT/);

  const scanSpans = summary.spans.filter((s) => s.name === 'execute_tool scan_legal_redlines');
  assert.equal(scanSpans.length, 2);
  assert.equal(scanSpans[0].status, 'internal_error');
  assert.equal(scanSpans[1].status, 'ok');
});
