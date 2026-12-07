#!/usr/bin/env node
import { initAgentTracing } from './tracing.mjs';
import { runClauseTracePipeline } from './agents.mjs';

const SAMPLE_CONTRACT =
  'Vendor accepts unlimited liability and irrevocably assigns all intellectual property upon signature. ' +
  'Client may terminate at any time without notice, automatically renew for successive years, and settle invoices on net 90 terms.';

const injectFault = process.argv.includes('--inject-fault');
const tracer = await initAgentTracing({ serviceName: 'clausetrace-agents' });
const report = await runClauseTracePipeline(tracer, SAMPLE_CONTRACT, { injectFault });
const trace = await tracer.flushAndSave('traces/latest-trace.json');

console.log('=== CLAUSETRACE AUDIT REPORT ===');
console.log(JSON.stringify(report, null, 2));
console.log('\n=== SENTRY AGENT TRACE SUMMARY ===');
console.log(JSON.stringify({
  trace_id: trace.trace_id,
  live_sentry_connected: trace.live_sentry_connected,
  total_spans: trace.total_spans,
  error_count: trace.error_count,
  total_input_tokens: trace.total_input_tokens,
  total_output_tokens: trace.total_output_tokens,
}, null, 2));
