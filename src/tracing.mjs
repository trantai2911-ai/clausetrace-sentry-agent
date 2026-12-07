/**
 * Sentry AI Agent Tracing Bridge (OpenTelemetry gen_ai.* semantic conventions)
 *
 * - When SENTRY_DSN is set and @sentry/node is installed, emits live spans to Sentry
 *   AI Agent Monitoring (`gen_ai.invoke_agent`, `gen_ai.chat`, `gen_ai.execute_tool`, `gen_ai.handoff`).
 * - Always records an identical local span waterfall tree so developers and reviewers
 *   can inspect traces, latencies, token usage, handoffs, and captured faults offline ($0).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

let sentryMod = null;
let sentryInitialized = false;

export async function initAgentTracing({ serviceName = 'clausetrace-agents', tracesSampleRate = 1.0 } = {}) {
  const dsn = (process.env.SENTRY_DSN || '').trim();
  if (dsn && !sentryInitialized) {
    try {
      sentryMod = await import('@sentry/node');
      sentryMod.init({
        dsn,
        tracesSampleRate,
        sendDefaultPii: false,
        environment: process.env.SENTRY_ENVIRONMENT || 'dev-challenge',
        release: `${serviceName}@1.0.0`,
      });
      sentryInitialized = true;
    } catch {
      sentryMod = null;
    }
  }
  return new TraceSession({ serviceName, liveSentry: sentryInitialized });
}

export class TraceSession {
  constructor({ serviceName, liveSentry = false }) {
    this.traceId = crypto.randomBytes(16).toString('hex');
    this.serviceName = serviceName;
    this.liveSentry = liveSentry;
    this.startedAt = Date.now();
    this.spans = [];
    this.errors = [];
    this.stack = [];
  }

  async startSpan({ op, name, attributes = {} }, fn) {
    const spanId = crypto.randomBytes(8).toString('hex');
    const parentSpanId = this.stack.length > 0 ? this.stack[this.stack.length - 1] : null;
    const t0 = performance.now();
    const record = {
      trace_id: this.traceId,
      span_id: spanId,
      parent_span_id: parentSpanId,
      op,
      name,
      attributes: { ...attributes },
      status: 'ok',
      start_offset_ms: Number((Date.now() - this.startedAt).toFixed(2)),
      duration_ms: 0,
      error: null,
    };

    this.spans.push(record);
    this.stack.push(spanId);

    const runBody = async (sentrySpan) => {
      const ctx = {
        setAttribute: (k, v) => {
          record.attributes[k] = v;
          if (sentrySpan?.setAttribute) sentrySpan.setAttribute(k, v);
        },
      };
      try {
        return await fn(ctx);
      } catch (err) {
        record.status = 'internal_error';
        record.error = { name: err.name || 'Error', message: err.message || String(err) };
        this.errors.push({
          trace_id: this.traceId,
          span_id: spanId,
          op,
          name,
          message: record.error.message,
        });
        if (sentryMod?.captureException) {
          sentryMod.captureException(err, { tags: { agent_op: op, span_name: name } });
        }
        throw err;
      } finally {
        record.duration_ms = Number((performance.now() - t0).toFixed(3));
        this.stack.pop();
      }
    };

    if (sentryMod?.startSpan) {
      return await sentryMod.startSpan({ op, name, attributes }, runBody);
    }
    return await runBody(null);
  }

  summary() {
    const totalTokensIn = this.spans.reduce((a, s) => a + (Number(s.attributes['gen_ai.usage.input_tokens']) || 0), 0);
    const totalTokensOut = this.spans.reduce((a, s) => a + (Number(s.attributes['gen_ai.usage.output_tokens']) || 0), 0);
    return {
      trace_id: this.traceId,
      service: this.serviceName,
      live_sentry_connected: this.liveSentry,
      total_spans: this.spans.length,
      error_count: this.errors.length,
      total_input_tokens: totalTokensIn,
      total_output_tokens: totalTokensOut,
      spans: this.spans,
      errors: this.errors,
    };
  }

  async flushAndSave(outFile) {
    if (sentryMod?.flush) {
      await sentryMod.flush(2000).catch(() => {});
    }
    const payload = this.summary();
    if (outFile) {
      fs.mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true });
      fs.writeFileSync(path.resolve(outFile), JSON.stringify(payload, null, 2), 'utf8');
    }
    return payload;
  }
}
