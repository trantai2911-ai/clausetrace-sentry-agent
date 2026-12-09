/**
 * Sentry AI Agent Monitoring Bridge (OpenTelemetry gen_ai.* semantic conventions)
 *
 * Implements Sentry's official nested agent span hierarchy:
 *   - gen_ai.invoke_agent  (agent orchestration container)
 *   - gen_ai.chat          (LLM / policy model inference call with token usage)
 *   - gen_ai.execute_tool  (tool execution with call IDs, success flag & exception capture)
 *   - gen_ai.handoff       (explicit agent-to-agent delegation & payload byte/token tracking)
 *
 * Dual-mode architecture:
 *   1. Live Sentry Cloud Mode: When SENTRY_DSN is configured (via environment or local .env),
 *      initializes @sentry/node v11+ with tracesSampleRate=1.0 and emits real OpenTelemetry
 *      spans + linked Sentry.captureException() events directly to the Sentry AI Agents Dashboard.
 *   2. Deterministic Local Waterfall Mode ($0): Always mirrors the exact same span tree,
 *      primitive-safe attributes, conversation ID, and token accounting to JSON for offline
 *      regression testing and the zero-dependency interactive waterfall viewer.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

let sentryMod = null;
let sentryInitialized = false;

/**
 * Lightweight zero-dependency .env loader (only sets keys not already in process.env).
 */
export function loadLocalEnv(envPath = '.env') {
  const full = path.resolve(envPath);
  if (!fs.existsSync(full)) return;
  const lines = fs.readFileSync(full, 'utf8').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (key && !(key in process.env)) {
      process.env[key] = val;
    }
  }
}

/**
 * Sentry / OpenTelemetry span attributes only accept primitive values (string, number, boolean).
 * Complex objects/arrays are safely serialized with JSON.stringify().
 */
export function sanitizeAttributes(attrs = {}) {
  const clean = {};
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null) continue;
    const t = typeof v;
    if (t === 'string' || t === 'number' || t === 'boolean') {
      clean[k] = v;
    } else {
      clean[k] = JSON.stringify(v);
    }
  }
  return clean;
}

export function inferOperationName(op) {
  if (!op) return 'unknown';
  return op.startsWith('gen_ai.') ? op.slice('gen_ai.'.length) : op;
}

export async function initAgentTracing({
  serviceName = 'clausetrace-agents',
  tracesSampleRate = 1.0,
  conversationId = null,
  scenario = 'default',
  envPath = '.env',
} = {}) {
  loadLocalEnv(envPath);
  const dsn = (process.env.SENTRY_DSN || '').trim();
  if (dsn && !sentryInitialized) {
    try {
      sentryMod = await import('@sentry/node');
      sentryMod.init({
        dsn,
        tracesSampleRate,
        sendDefaultPii: false,
        environment: process.env.SENTRY_ENVIRONMENT || 'dev-challenge',
        release: `${serviceName}@2.0.0`,
      });
      sentryInitialized = true;
    } catch {
      sentryMod = null;
    }
  }
  return new TraceSession({
    serviceName,
    liveSentry: sentryInitialized,
    conversationId: conversationId || `conv_${crypto.randomBytes(6).toString('hex')}`,
    scenario,
  });
}

export class TraceSession {
  constructor({ serviceName, liveSentry = false, conversationId, scenario = 'default' }) {
    this.traceId = crypto.randomBytes(16).toString('hex');
    this.conversationId = conversationId || `conv_${crypto.randomBytes(6).toString('hex')}`;
    this.serviceName = serviceName;
    this.scenario = scenario;
    this.liveSentry = liveSentry;
    this.startedAt = performance.now();
    this.createdAtIso = new Date().toISOString();
    this.spans = [];
    this.errors = [];
    this.stack = [];
  }

  async startSpan({ op, name, attributes = {} }, fn) {
    const spanId = crypto.randomBytes(8).toString('hex');
    const parentSpanId = this.stack.length > 0 ? this.stack[this.stack.length - 1] : null;
    const t0 = performance.now();

    const baseAttributes = sanitizeAttributes({
      'gen_ai.operation.name': inferOperationName(op),
      'gen_ai.conversation.id': this.conversationId,
      ...attributes,
    });

    const record = {
      trace_id: this.traceId,
      span_id: spanId,
      parent_span_id: parentSpanId,
      op,
      name,
      attributes: baseAttributes,
      status: 'ok',
      start_offset_ms: Number((t0 - this.startedAt).toFixed(3)),
      duration_ms: 0,
      error: null,
    };

    this.spans.push(record);
    this.stack.push(spanId);

    const runBody = async (sentrySpan) => {
      const ctx = {
        spanId,
        setAttribute: (k, v) => {
          const sanitized = sanitizeAttributes({ [k]: v });
          if (k in sanitized) {
            record.attributes[k] = sanitized[k];
            if (sentrySpan?.setAttribute) sentrySpan.setAttribute(k, sanitized[k]);
          }
        },
        setAttributes: (obj) => {
          const sanitized = sanitizeAttributes(obj);
          for (const [k, v] of Object.entries(sanitized)) {
            record.attributes[k] = v;
            if (sentrySpan?.setAttribute) sentrySpan.setAttribute(k, v);
          }
        },
      };
      try {
        return await fn(ctx);
      } catch (err) {
        record.status = 'internal_error';
        record.error = {
          name: err.name || 'Error',
          code: err.code || undefined,
          message: err.message || String(err),
        };
        if (op === 'gen_ai.execute_tool') {
          ctx.setAttribute('gen_ai.tool.success', false);
        }
        this.errors.push({
          trace_id: this.traceId,
          span_id: spanId,
          op,
          name,
          code: err.code || 'INTERNAL_ERROR',
          message: record.error.message,
        });
        if (sentrySpan?.setStatus) {
          sentrySpan.setStatus({ code: 2, message: record.error.message });
        }
        if (sentryMod?.captureException) {
          sentryMod.captureException(err, {
            tags: {
              agent_op: op,
              span_name: name,
              conversation_id: this.conversationId,
              scenario: this.scenario,
            },
            extra: {
              trace_id: this.traceId,
              span_id: spanId,
              attributes: record.attributes,
            },
          });
        }
        throw err;
      } finally {
        record.duration_ms = Number((performance.now() - t0).toFixed(3));
        this.stack.pop();
      }
    };

    if (sentryMod?.startSpan) {
      return await sentryMod.startSpan({ op, name, attributes: baseAttributes }, runBody);
    }
    return await runBody(null);
  }

  summary() {
    // Count tokens from leaf gen_ai.chat spans to avoid double-counting rolled-up invoke_agent totals
    const chatSpans = this.spans.filter((s) => s.op === 'gen_ai.chat');
    const tokenSource = chatSpans.length > 0 ? chatSpans : this.spans;
    const totalTokensIn = tokenSource.reduce(
      (acc, s) => acc + (Number(s.attributes['gen_ai.usage.input_tokens']) || 0),
      0,
    );
    const totalTokensOut = tokenSource.reduce(
      (acc, s) => acc + (Number(s.attributes['gen_ai.usage.output_tokens']) || 0),
      0,
    );
    const totalHandoffBytes = this.spans
      .filter((s) => s.op === 'gen_ai.handoff')
      .reduce((acc, s) => acc + (Number(s.attributes['clausetrace.handoff.payload_bytes']) || 0), 0);

    const totalDurationMs =
      this.spans.length > 0
        ? Number(
            Math.max(...this.spans.map((s) => (s.start_offset_ms || 0) + (s.duration_ms || 0))).toFixed(3),
          )
        : 0;

    // Estimated blended LLM API cost at $2.50 / 1M input + $10.00 / 1M output (USD)
    const estimatedCostUsd = Number(((totalTokensIn * 2.5 + totalTokensOut * 10.0) / 1_000_000).toFixed(6));

    return {
      trace_id: this.traceId,
      conversation_id: this.conversationId,
      service: this.serviceName,
      scenario: this.scenario,
      created_at: this.createdAtIso,
      live_sentry_connected: this.liveSentry,
      total_spans: this.spans.length,
      error_count: this.errors.length,
      total_duration_ms: totalDurationMs,
      total_input_tokens: totalTokensIn,
      total_output_tokens: totalTokensOut,
      total_tokens: totalTokensIn + totalTokensOut,
      total_handoff_bytes: totalHandoffBytes,
      estimated_cost_usd: estimatedCostUsd,
      span_counts_by_op: this.spans.reduce((acc, s) => {
        acc[s.op] = (acc[s.op] || 0) + 1;
        return acc;
      }, {}),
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
