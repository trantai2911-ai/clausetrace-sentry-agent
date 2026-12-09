# ClauseTrace AI v2.0 — Multi-Agent Legal Clause Auditor with Sentry Agent Tracing

> Built for the **DEV.to × Sentry Agent Tracing Challenge** (Dec 9 – Dec 27, 2026).

- **Live Interactive Trace Waterfall Viewer:** https://trantai2911-ai.github.io/clausetrace-sentry-agent/viewer/
- **License:** MIT

## Why ClauseTrace AI?

Traditional HTTP APM sees a multi-agent workflow return `200 OK` in `~280 ms` and reports everything is healthy — while hiding two expensive production failure modes:

1. **Silent Mid-Pipeline Tool Faults & Retries:** `RiskAuditAgent`'s policy-store tool times out (`ETIMEDOUT`) and succeeds on retry, masking upstream instability and tail-latency spikes.
2. **Hidden Multi-Agent Handoff Token Bloat (`4.01×` cost regression):** Passing raw contract transcripts + unpruned policy playbooks across `gen_ai.handoff` silently inflates downstream `gen_ai.chat` prompt tokens by **+301%** without changing audit accuracy.

**ClauseTrace AI** instruments a 3-agent legal contract risk-auditing pipeline end-to-end with **Sentry AI Agent Monitoring (`@sentry/node` v11)** using OpenTelemetry `gen_ai.*` semantic conventions so both problems jump off the waterfall immediately.

## Live Sentry AI Agents Monitoring Evidence

### 1. Live Sentry Trace Waterfall (`ETIMEDOUT` Tool Fault → Automatic Retry Recovery)
![Live Sentry Trace Waterfall](./docs/sentry-live-waterfall.png)

### 2. Live Sentry AI Agents Overview Dashboard (`12` Agent Runs · `9` LLM Calls · `7,296` Tokens · `13` Tool Calls)
![Live Sentry AI Agents Overview Dashboard](./docs/sentry-ai-agents-dashboard.png)

## Architecture & Sentry `gen_ai.*` Span Hierarchy

```text
gen_ai.invoke_agent  ClauseTraceOrchestrator (conv_id, available_tools, total_tokens, final_grade)
├── gen_ai.invoke_agent  IntakeTriageAgent
│   ├── gen_ai.execute_tool  extract_clauses (call_id, success=true, output_count=5)
│   └── gen_ai.chat          clausetrace-triage-v2 (input_tokens, output_tokens)
├── gen_ai.handoff       IntakeTriageAgent -> RiskAuditAgent (mode, payload_bytes)
├── gen_ai.invoke_agent  RiskAuditAgent
│   ├── gen_ai.execute_tool  scan_legal_redlines (attempt=1 -> internal_error ETIMEDOUT + Sentry.captureException)
│   ├── gen_ai.execute_tool  scan_legal_redlines (attempt=2 -> ok, 9/10 rules triggered)
│   ├── gen_ai.execute_tool  hash_clause (SHA-256 audit fingerprint)
│   └── gen_ai.chat          clausetrace-auditor-v2 (input_tokens, output_tokens)
├── gen_ai.handoff       RiskAuditAgent -> RemediationDrafterAgent (mode, payload_bytes, risk_score)
└── gen_ai.invoke_agent  RemediationDrafterAgent
    ├── gen_ai.execute_tool  draft_fallback_clauses (redlines_drafted=9)
    └── gen_ai.chat          clausetrace-drafter-v2 (input_tokens, output_tokens)
```

## Measured Before vs After Optimization Benchmark (`npm run demo:all`)

| Scenario | Spans | Faults | Handoff Payload | Input Tokens | Output Tokens | Total Tokens | Est. Cost / 10k Runs |
|---|---:|---:|---:|---:|---:|---:|---:|
| **Handoff Bloat (BEFORE)** `--bloated-handoff` | 13 | 0 | `15,425 B` | `4,223` | `645` | **`4,868`** | `$170.07` |
| **Compact Handoff (AFTER)** default | 13 | 0 | **`956 B`** (`-93.8%`) | **`569`** | `645` | **`1,214`** (`-75.1%`) | **`$78.72`** (`-53.7%`) |
| **Fault Injection & Retry** `--inject-fault` | 14 | `1` (`ETIMEDOUT` → recovered) | `956 B` | `569` | `645` | `1,214` | `$78.72` |

All three runs produce **100% identical legal audit accuracy** (`9/10` commercial MSA risk findings `CL-01`–`CL-09`, `riskGrade: CRITICAL`, identical SHA-256 digest).

## Quick Start

```bash
npm install
npm test              # 4/4 automated tests (10-rule catalog, OTel primitive safety, ETIMEDOUT recovery, >60% token savings)
npm run demo          # Compact healthy trace -> traces/latest-trace.json
npm run demo:fault    # Injects ETIMEDOUT on attempt 1 + captures exception + traces retry
npm run demo:bloat    # Demonstrates 4.01x handoff token bloat
npm run demo:all      # Generates all 3 scenario traces + prints Before vs After benchmark
```

### Stream Live Traces to Sentry AI Agents Dashboard (Free Tier)

```bash
cp .env.example .env
# Add your Sentry DSN into .env (gitignored — never committed)
npm run demo:all
```

When `SENTRY_DSN` is present in the environment or `.env`, `src/tracing.mjs` initializes `@sentry/node` v11 with `tracesSampleRate: 1.0`, attaches `gen_ai.conversation.id` and `gen_ai.operation.name` to every span, serializes non-primitive attributes safely for OpenTelemetry, and correlates `Sentry.captureException()` directly to the failing `gen_ai.execute_tool` span.

See [devto-article-draft.md](./devto-article-draft.md) for the full DEV.to technical write-up.
