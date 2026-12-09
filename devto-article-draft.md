---
title: "Catching Silent Retries and 4x Handoff Token Bloat in Multi-Agent Pipelines with Sentry Agent Tracing"
published: false
cover_image: https://raw.githubusercontent.com/trantai2911-ai/clausetrace-sentry-agent/main/cover-1000x420.png
description: "How I built ClauseTrace AI v2.0 — a 3-agent legal contract auditor instrumented with @sentry/node v11 OpenTelemetry gen_ai.* spans to expose hidden ETIMEDOUT retries and cut handoff token usage by 75.1%."
tags: devchallenge, sentrychallenge, ai, observability
---

*This is a submission for the **Sentry Agent Tracing Challenge** on DEV Community.*

- **Public GitHub Repository (MIT):** https://github.com/trantai2911-ai/clausetrace-sentry-agent
- **Live Interactive 3-Scenario Trace Waterfall Viewer:** https://trantai2911-ai.github.io/clausetrace-sentry-agent/viewer/

## The Problem: Why `200 OK` Lies in Multi-Agent Systems

When you move from a single LLM prompt to a multi-agent workflow, traditional HTTP APM stops telling you the truth. A contract-review endpoint can return **`200 OK`** in **`280 ms`** with a valid JSON audit report while silently hiding two production killers:

1. **Masked Tool Failures:** A downstream agent's database or policy-store tool times out (`ETIMEDOUT`), gets caught inside a `try/catch` retry loop, and succeeds on attempt 2. The caller never sees an error, so latency creeps up and fragile dependencies go unnoticed until peak load knocks everything over.
2. **Handoff Context Bloat:** Agent A passes the entire raw contract, duplicated conversation history, and full policy playbook to Agent B and Agent C. Accuracy doesn't improve by a single percentage point, yet downstream `gen_ai.chat` calls silently burn **4× more tokens** on every run.

To make both failure modes unmistakably visible, I built **ClauseTrace AI v2.0** — a 3-agent legal clause risk-auditing pipeline instrumented from the ground up with **Sentry AI Agent Monitoring** (`@sentry/node` v11) and OpenTelemetry `gen_ai.*` semantic conventions.

---

## What I Built: ClauseTrace AI v2.0

**ClauseTrace AI** audits enterprise Master Services Agreements (MSAs) across **10 commercial legal risk rules (`CL-01`–`CL-10`)** — covering uncapped liability, unilateral termination without notice, pre-payment IP assignment, auto-renewal lock-in, Net-90+ payment delays, one-sided indemnification, non-compete restraints, perpetual confidentiality traps, unilateral price escalation, and mandatory distant arbitration.

The pipeline delegates work across three specialized agents under a root orchestrator:

1. **`IntakeTriageAgent`** — segments raw agreement text via `execute_tool extract_clauses`, classifies clause categories in `chat clausetrace-triage-v2`, and emits an explicit `gen_ai.handoff` span.
2. **`RiskAuditAgent`** — runs `execute_tool scan_legal_redlines` (10 deterministic policy checks + optional `--inject-fault` `ETIMEDOUT` simulation with automatic traced retry), fingerprints the contract via `execute_tool hash_clause` (SHA-256), and ranks severity in `chat clausetrace-auditor-v2`.
3. **`RemediationDrafterAgent`** — generates concrete fallback negotiation redlines via `execute_tool draft_fallback_clauses` and synthesizes the final risk grade in `chat clausetrace-drafter-v2`.

### Live Sentry AI Agents Trace Waterfall (Captured via `@sentry/node` v11)

Below is the real 40-span trace captured in **Sentry Cloud (`clausetrace-agents`, release `2.0.0`)** across all three runs — showing the red **`gen_ai.execute_tool — execute_tool scan_legal_redlines`** failure (`89.96ms · 96% slower than avg 45.83ms`, linked directly to Sentry issue `CLAUSETRACE-AGENTS-1` with `Simulated policy-store timeout (ETIMEDOUT)`) sitting right above the succeeding retry span (`32.41ms`):

![Live Sentry Trace Waterfall showing ClauseTrace AI nested gen_ai.* spans, ETIMEDOUT tool failure, and retry recovery](https://raw.githubusercontent.com/trantai2911-ai/clausetrace-sentry-agent/main/docs/sentry-live-waterfall.png)

And here is Sentry's native **AI Agents Overview Dashboard** aggregating all **12 agent runs**, **9 LLM calls**, **7,296 tokens** (broken down by model: `clausetrace-drafter-v2`, `clausetrace-auditor-v2`, `clausetrace-triage-v2`), and **13 tool calls** directly from our OpenTelemetry `gen_ai.*` spans:

![Live Sentry AI Agents Overview Dashboard showing 12 Agent Runs, 9 LLM Calls, 7,296 Tokens Used, and 13 Tool Calls](https://raw.githubusercontent.com/trantai2911-ai/clausetrace-sentry-agent/main/docs/sentry-ai-agents-dashboard.png)

### Complete 14-Span Fault-Recovery Hierarchy (`--inject-fault`)

```text
gen_ai.invoke_agent  ClauseTraceOrchestrator (conv_id, available_tools, total_tokens=1214, grade=CRITICAL)
├── gen_ai.invoke_agent  IntakeTriageAgent
│   ├── gen_ai.execute_tool  extract_clauses            [ok · 5 clauses]
│   └── gen_ai.chat          clausetrace-triage-v2      [ok · 253 in / 74 out tok]
├── gen_ai.handoff       IntakeTriageAgent -> RiskAuditAgent [compact · 255 B]
├── gen_ai.invoke_agent  RiskAuditAgent
│   ├── gen_ai.execute_tool  scan_legal_redlines        [internal_error · attempt 1 · ETIMEDOUT -> Sentry.captureException]
│   ├── gen_ai.execute_tool  scan_legal_redlines        [ok · attempt 2 · 9/10 findings]
│   ├── gen_ai.execute_tool  hash_clause                [ok · sha256 prefix]
│   └── gen_ai.chat          clausetrace-auditor-v2     [ok · 92 in / 184 out tok]
├── gen_ai.handoff       RiskAuditAgent -> RemediationDrafterAgent [compact · 701 B · risk_score=100]
└── gen_ai.invoke_agent  RemediationDrafterAgent
    ├── gen_ai.execute_tool  draft_fallback_clauses     [ok · 9 redlines]
    └── gen_ai.chat          clausetrace-drafter-v2     [ok · 224 in / 387 out tok]
```

---

## How I Instrumented It with `@sentry/node` v11

Sentry's AI Agents Dashboard expects a clean nested hierarchy of **`gen_ai.invoke_agent`**, **`gen_ai.chat`**, **`gen_ai.execute_tool`**, and **`gen_ai.handoff`** spans, linked together by `gen_ai.conversation.id` and primitive-only OpenTelemetry attributes.

In [`src/tracing.mjs`](https://github.com/trantai2911-ai/clausetrace-sentry-agent/blob/main/src/tracing.mjs), I built a dual-mode tracing bridge that:
- Streams live OpenTelemetry spans and exceptions straight to Sentry Cloud whenever `SENTRY_DSN` is set (loaded safely from environment or gitignored `.env`).
- Simultaneously writes an identical local JSON trace waterfall so anyone can run `npm test`, verify token budgets in CI, and explore traces in the live browser waterfall viewer at `$0`.

Two subtle Sentry instrumentation details that mattered a lot:

### 1. Primitive-Safe OpenTelemetry Attributes & Conversation Grouping
Sentry span attributes only accept primitive types (`string`, `number`, `boolean`). Passing an array like `gen_ai.request.available_tools` directly can get dropped unless serialized:

```js
export function sanitizeAttributes(attrs = {}) {
  const clean = {};
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null) continue;
    clean[k] = ['string', 'number', 'boolean'].includes(typeof v) ? v : JSON.stringify(v);
  }
  return clean;
}
```

Every span created through `TraceSession.startSpan()` automatically injects `gen_ai.operation.name` and `gen_ai.conversation.id`, and rolls up token counts strictly from leaf `gen_ai.chat` spans so parent `gen_ai.invoke_agent` totals are never double-counted.

### 2. Correlating Tool Exceptions Directly to Retry Spans
When `execute_tool scan_legal_redlines` throws `ETIMEDOUT` on attempt 1, the bridge marks `gen_ai.tool.success = false`, sets span status to error, calls `Sentry.captureException(err, { tags: { agent_op, span_name, conversation_id } })`, and lets the orchestrator execute attempt 2 as a sibling child span under `RiskAuditAgent`. In Sentry (and in our interactive viewer), the red failed attempt sits directly above the green recovered retry.

---

## What Sentry Tracing Revealed: Cutting Token Spend by 75.1%

Once every `gen_ai.handoff` recorded `clausetrace.handoff.payload_bytes` and every `gen_ai.chat` span recorded `gen_ai.usage.input_tokens` and `gen_ai.usage.output_tokens`, a classic multi-agent anti-pattern stood out immediately.

Compare two runs over the exact same enterprise MSA (`npm run demo:all`):

| Metric | BEFORE (`--bloated-handoff`) | AFTER (Compact Handoff) | Verified Impact |
|---|---:|---:|---:|
| **Legal Audit Findings (`CL-01`–`CL-10`)** | `9 / 10` (`CRITICAL`, identical SHA-256) | `9 / 10` (`CRITICAL`, identical SHA-256) | **0% accuracy loss** |
| **Handoff Payload (`gen_ai.handoff`)** | `15,425 B` | **`956 B`** | **`-93.8%` bytes** |
| **Input Tokens (`gen_ai.chat`)** | `4,223` | **`569`** | **`-86.5%` prompt tokens** |
| **Total Tokens (`in + out`)** | `4,868` | **`1,214`** | **`-75.1%` (`4.01×` reduction)** |
| **End-to-End Pipeline Latency** | `294.4 ms` | **`239.6 ms`** | **`-18.6%` faster** |
| **Est. LLM API Cost / 10,000 Contracts** | `$170.07` | **`$78.72`** | **`-$91.35` (`-53.7%` cost)** |

You can toggle between all three live traces (**Fault & Retry**, **Handoff Token Bloat BEFORE**, and **Compact Handoff AFTER**) and inspect every span's `gen_ai.*` attributes directly in the browser:

👉 **[Interactive ClauseTrace AI Trace Waterfall Viewer](https://trantai2911-ai.github.io/clausetrace-sentry-agent/viewer/)**

---

## Try It Locally (or Connect Your Free Sentry DSN)

```bash
git clone https://github.com/trantai2911-ai/clausetrace-sentry-agent.git
cd clausetrace-sentry-agent
npm install

# Run all 4 automated observability & regression tests
npm test

# Generate all 3 trace scenarios and print the Before vs After benchmark
npm run demo:all

# Optional: Stream live spans to your Sentry AI Agents Dashboard
cp .env.example .env
# Set SENTRY_DSN="https://<key>@o<org>.ingest.sentry.io/<project>" in .env
npm run demo:fault
```

<!--
PRE-PUBLISH CHECKLIST (before switching published: true on DEV.to):
1. Verify exact official DEV Challenge tags & prompt requirements after Dec 9 challenge launch on https://dev.to/challenges/sentry-2026-12-02
2. Live Sentry AI Agents Dashboard + Trace Waterfall screenshots ALREADY embedded above (docs/sentry-live-waterfall.png & docs/sentry-ai-agents-dashboard.png)!
3. Switch `published: true` and submit before December 27, 2026
-->
