import test from 'node:test';
import assert from 'node:assert/strict';
import { initAgentTracing, sanitizeAttributes } from '../src/tracing.mjs';
import { runClauseTracePipeline, RULES, SAMPLE_ENTERPRISE_MSA } from '../src/agents.mjs';

test('exposes complete 10-rule legal risk catalog and primitive-safe OTel attribute sanitizer', () => {
  assert.equal(RULES.length, 10);
  const clean = sanitizeAttributes({
    str: 'ok',
    num: 42,
    flag: true,
    arr: ['a', 'b'],
    obj: { nested: 1 },
    skipNull: null,
    skipUndef: undefined,
  });
  assert.equal(clean.str, 'ok');
  assert.equal(clean.num, 42);
  assert.equal(clean.flag, true);
  assert.equal(clean.arr, '["a","b"]');
  assert.equal(clean.obj, '{"nested":1}');
  assert.equal('skipNull' in clean, false);
  assert.equal('skipUndef' in clean, false);
});

test('captures all 4 official Sentry gen_ai.* span ops, conversation ID, and leaf token accounting', async () => {
  const tracer = await initAgentTracing({
    serviceName: 'clausetrace-test',
    conversationId: 'conv_test_001',
    scenario: 'healthy-compact',
  });
  const report = await runClauseTracePipeline(tracer, SAMPLE_ENTERPRISE_MSA, {
    injectFault: false,
    bloatedHandoff: false,
    simulateLatency: false,
  });
  const summary = tracer.summary();

  assert.equal(report.riskGrade, 'CRITICAL');
  assert.equal(report.rulesEvaluated, 10);
  assert.equal(report.findings.length, 9);
  assert.equal(summary.error_count, 0);
  assert.equal(summary.conversation_id, 'conv_test_001');

  const ops = new Set(summary.spans.map((s) => s.op));
  assert.ok(ops.has('gen_ai.invoke_agent'));
  assert.ok(ops.has('gen_ai.chat'));
  assert.ok(ops.has('gen_ai.execute_tool'));
  assert.ok(ops.has('gen_ai.handoff'));

  // Every span must carry primitive-only OTel attributes + gen_ai.operation.name + gen_ai.conversation.id
  for (const span of summary.spans) {
    assert.equal(span.attributes['gen_ai.conversation.id'], 'conv_test_001');
    assert.ok(typeof span.attributes['gen_ai.operation.name'] === 'string');
    for (const [k, v] of Object.entries(span.attributes)) {
      assert.ok(
        ['string', 'number', 'boolean'].includes(typeof v),
        `Attribute ${k} on ${span.name} must be primitive, got ${typeof v}`,
      );
    }
  }

  assert.ok(summary.total_input_tokens > 0);
  assert.ok(summary.total_output_tokens > 0);
  assert.equal(summary.total_tokens, summary.total_input_tokens + summary.total_output_tokens);
});

test('traces ETIMEDOUT tool failure, captures Sentry exception, and recovers on retry', async () => {
  const tracer = await initAgentTracing({
    serviceName: 'clausetrace-fault-test',
    scenario: 'fault-recovery',
  });
  const report = await runClauseTracePipeline(tracer, SAMPLE_ENTERPRISE_MSA, {
    injectFault: true,
    bloatedHandoff: false,
    simulateLatency: false,
  });
  const summary = tracer.summary();

  assert.equal(report.recoveredFromFault, true);
  assert.equal(report.findings.length, 9);
  assert.equal(summary.error_count, 1);
  assert.equal(summary.errors[0].code, 'ETIMEDOUT');
  assert.match(summary.errors[0].message, /ETIMEDOUT/);

  const scanSpans = summary.spans.filter((s) => s.name === 'execute_tool scan_legal_redlines');
  assert.equal(scanSpans.length, 2);
  assert.equal(scanSpans[0].status, 'internal_error');
  assert.equal(scanSpans[0].attributes['gen_ai.tool.success'], false);
  assert.equal(scanSpans[1].status, 'ok');
  assert.equal(scanSpans[1].attributes['gen_ai.tool.success'], true);
});

test('proves compact gen_ai.handoff cuts total tokens by >60% vs bloated handoff while keeping identical findings', async () => {
  const bloatedTracer = await initAgentTracing({
    serviceName: 'clausetrace-bloat-test',
    scenario: 'handoff-bloat-before',
  });
  const bloatedReport = await runClauseTracePipeline(bloatedTracer, SAMPLE_ENTERPRISE_MSA, {
    bloatedHandoff: true,
    simulateLatency: false,
  });
  const bloatedSummary = bloatedTracer.summary();

  const compactTracer = await initAgentTracing({
    serviceName: 'clausetrace-compact-test',
    scenario: 'healthy-compact',
  });
  const compactReport = await runClauseTracePipeline(compactTracer, SAMPLE_ENTERPRISE_MSA, {
    bloatedHandoff: false,
    simulateLatency: false,
  });
  const compactSummary = compactTracer.summary();

  // Identical legal audit accuracy
  assert.equal(compactReport.riskScore, bloatedReport.riskScore);
  assert.equal(compactReport.findings.length, bloatedReport.findings.length);
  assert.equal(compactReport.digestSHA256, bloatedReport.digestSHA256);

  // Massive verified token & payload reduction
  const tokenSavingsRatio =
    (bloatedSummary.total_tokens - compactSummary.total_tokens) / bloatedSummary.total_tokens;
  assert.ok(
    tokenSavingsRatio > 0.6,
    `Expected >60% token savings, got ${(tokenSavingsRatio * 100).toFixed(1)}%`,
  );
  assert.ok(compactSummary.total_handoff_bytes < bloatedSummary.total_handoff_bytes * 0.25);
});
