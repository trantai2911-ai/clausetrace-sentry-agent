#!/usr/bin/env node
import { initAgentTracing } from './tracing.mjs';
import { runClauseTracePipeline, SAMPLE_ENTERPRISE_MSA } from './agents.mjs';

const args = new Set(process.argv.slice(2));
const generateAll = args.has('--generate-all');
const injectFault = args.has('--inject-fault');
const bloatedHandoff = args.has('--bloated-handoff');
const fast = args.has('--fast');

async function runScenario({ scenario, injectFault: fault, bloatedHandoff: bloat, outFile }) {
  const tracer = await initAgentTracing({
    serviceName: 'clausetrace-agents',
    scenario,
  });
  const report = await runClauseTracePipeline(tracer, SAMPLE_ENTERPRISE_MSA, {
    injectFault: fault,
    bloatedHandoff: bloat,
    simulateLatency: !fast,
  });
  const trace = await tracer.flushAndSave(outFile);
  return { report, trace };
}

if (generateAll) {
  const healthy = await runScenario({
    scenario: 'healthy-compact',
    injectFault: false,
    bloatedHandoff: false,
    outFile: 'traces/healthy-trace.json',
  });
  const bloated = await runScenario({
    scenario: 'handoff-bloat-before',
    injectFault: false,
    bloatedHandoff: true,
    outFile: 'traces/handoff-bloat-trace.json',
  });
  const fault = await runScenario({
    scenario: 'fault-recovery',
    injectFault: true,
    bloatedHandoff: false,
    outFile: 'traces/fault-recovery-trace.json',
  });
  // Also copy fault-recovery as latest-trace.json for default viewer load
  await (async () => {
    const fs = await import('node:fs');
    fs.copyFileSync('traces/fault-recovery-trace.json', 'traces/latest-trace.json');
  })();

  const tokenSavingsPct = Number(
    (
      ((bloated.trace.total_tokens - healthy.trace.total_tokens) / bloated.trace.total_tokens) *
      100
    ).toFixed(1),
  );
  const byteSavingsPct = Number(
    (
      ((bloated.trace.total_handoff_bytes - healthy.trace.total_handoff_bytes) /
        bloated.trace.total_handoff_bytes) *
      100
    ).toFixed(1),
  );

  console.log('=== CLAUSETRACE AI v2.0 — 3-SCENARIO BENCHMARK ===');
  console.log(
    JSON.stringify(
      {
        live_sentry_connected: fault.trace.live_sentry_connected,
        scenarios: {
          healthy_compact: {
            spans: healthy.trace.total_spans,
            errors: healthy.trace.error_count,
            duration_ms: healthy.trace.total_duration_ms,
            input_tokens: healthy.trace.total_input_tokens,
            output_tokens: healthy.trace.total_output_tokens,
            total_tokens: healthy.trace.total_tokens,
            handoff_bytes: healthy.trace.total_handoff_bytes,
            estimated_cost_usd: healthy.trace.estimated_cost_usd,
          },
          handoff_bloat_before: {
            spans: bloated.trace.total_spans,
            errors: bloated.trace.error_count,
            duration_ms: bloated.trace.total_duration_ms,
            input_tokens: bloated.trace.total_input_tokens,
            output_tokens: bloated.trace.total_output_tokens,
            total_tokens: bloated.trace.total_tokens,
            handoff_bytes: bloated.trace.total_handoff_bytes,
            estimated_cost_usd: bloated.trace.estimated_cost_usd,
          },
          fault_recovery: {
            spans: fault.trace.total_spans,
            errors: fault.trace.error_count,
            recovered: fault.report.recoveredFromFault,
            duration_ms: fault.trace.total_duration_ms,
            total_tokens: fault.trace.total_tokens,
          },
        },
        optimization_impact: {
          token_reduction_pct: tokenSavingsPct,
          handoff_payload_reduction_pct: byteSavingsPct,
          token_multiplier_before_vs_after: Number(
            (bloated.trace.total_tokens / healthy.trace.total_tokens).toFixed(2),
          ),
        },
      },
      null,
      2,
    ),
  );
} else {
  const scenario = injectFault
    ? 'fault-recovery'
    : bloatedHandoff
      ? 'handoff-bloat-before'
      : 'healthy-compact';
  const { report, trace } = await runScenario({
    scenario,
    injectFault,
    bloatedHandoff,
    outFile: 'traces/latest-trace.json',
  });
  console.log('=== CLAUSETRACE AUDIT REPORT ===');
  console.log(JSON.stringify(report, null, 2));
  console.log('\n=== SENTRY AGENT TRACE SUMMARY ===');
  console.log(
    JSON.stringify(
      {
        trace_id: trace.trace_id,
        conversation_id: trace.conversation_id,
        scenario: trace.scenario,
        live_sentry_connected: trace.live_sentry_connected,
        total_spans: trace.total_spans,
        error_count: trace.error_count,
        total_duration_ms: trace.total_duration_ms,
        total_input_tokens: trace.total_input_tokens,
        total_output_tokens: trace.total_output_tokens,
        total_tokens: trace.total_tokens,
        total_handoff_bytes: trace.total_handoff_bytes,
        estimated_cost_usd: trace.estimated_cost_usd,
        span_counts_by_op: trace.span_counts_by_op,
      },
      null,
      2,
    ),
  );
}
