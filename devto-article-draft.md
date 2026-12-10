---
title: "Catching Silent ETIMEDOUT Retries and 4x Handoff Token Bloat with Sentry Agent Tracing"
published: true
cover_image: https://raw.githubusercontent.com/trantai2911-ai/clausetrace-sentry-agent/main/cover-1000x420.png
description: "How Sentry Agent Tracing (@sentry/node v11) exposed a silent ETIMEDOUT tool timeout and a 4.01x multi-agent handoff token explosion in ClauseTrace AI — cutting total tokens by 75.1%."
tags: devchallenge, sentrychallenge, ai, observability
---

*This is a submission for the [Sentry Agent Tracing Challenge](https://dev.to/challenges/sentry-2026-12-02)*

## What I Built

**ClauseTrace AI v2.0** is an open-source, 3-agent legal contract risk-auditing pipeline built for SaaS founders, freelancers, and legal-ops engineers who need fast, reproducible contract triage on enterprise Master Services Agreements (MSAs).

Under a root orchestrator (`ClauseTraceOrchestrator`), three specialized agents cooperate across **10 commercial legal risk rules (`CL-01`–`CL-10`)** (uncapped liability, unilateral termination without notice, pre-payment IP assignment, auto-renewal lock-in, Net-90+ payment terms, one-sided indemnification, broad non-competes, perpetual confidentiality, unilateral price escalation, and mandatory distant arbitration):

1. **`IntakeTriageAgent`** — splits raw contract text via `extract_clauses`, categorizes each clause via `clausetrace-triage-v2`, and hands off to the auditor.
2. **`RiskAuditAgent`** — runs the 10-rule policy scanner (`scan_legal_redlines`, including a `--inject-fault` timeout recovery path), computes a SHA-256 contract fingerprint (`hash_clause`), and ranks risk severity via `clausetrace-auditor-v2`.
3. **`RemediationDrafterAgent`** — generates concrete fallback negotiation clauses (`draft_fallback_clauses`) and drafts the executive summary via `clausetrace-drafter-v2`.

**Harness & Model Stack:** Built on a lightweight, custom open-source Node.js (`v24`, ESM) multi-agent harness (`src/agents.mjs` + `src/tracing.mjs`) using deterministic local policy models (`clausetrace-triage-v2`, `clausetrace-auditor-v2`, `clausetrace-drafter-v2`) instrumented directly with `@sentry/node` v11 OpenTelemetry `gen_ai.*` semantic conventions. Using a deterministic harness means any judge or developer can reproduce the exact same token regressions, latency spikes, and fault-recovery traces locally at `$0` — and stream them straight to a free Sentry Developer project in seconds.

---

## Demo

- **Live Interactive 3-Scenario Trace Waterfall Viewer (no login required):** https://trantai2911-ai.github.io/clausetrace-sentry-agent/viewer/
  - Toggle with 1 click between **1. Fault & Retry (`ETIMEDOUT`)**, **2. Handoff Token Bloat (BEFORE)**, and **3. Compact Handoff (AFTER)**, inspect every span's `gen_ai.*` OpenTelemetry attributes, or load your own trace JSON generated via `npm run demo:all`.

---

## Code

- **Public MIT GitHub Repository:** https://github.com/trantai2911-ai/clausetrace-sentry-agent

```bash
git clone https://github.com/trantai2911-ai/clausetrace-sentry-agent.git
cd clausetrace-sentry-agent
npm install
npm test            # 4/4 automated tests (10 rules, OTel primitive safety, ETIMEDOUT recovery, >60% token cut)
npm run demo:all    # Runs all 3 scenarios + prints Before vs After benchmark

# Stream live traces to your free Sentry project:
cp .env.example .env
# Add SENTRY_DSN="https://<key>@o<org>.ingest.sentry.io/<project>" to .env
npm run demo:all
```

---

## How I Traced My Agent with Sentry

I used **`@sentry/node` `^11.24.0`** with `tracesSampleRate: 1.0` and manual OpenTelemetry `gen_ai.*` span instrumentation in [`src/tracing.mjs`](https://github.com/trantai2911-ai/clausetrace-sentry-agent/blob/main/src/tracing.mjs). Every pipeline execution emits Sentry's full nested AI Agent span hierarchy:

- **`gen_ai.invoke_agent`** — wraps `ClauseTraceOrchestrator` and each child agent (`IntakeTriageAgent`, `RiskAuditAgent`, `RemediationDrafterAgent`) with `gen_ai.agent.name` and serialized `gen_ai.request.available_tools`.
- **`gen_ai.chat`** — tracks every model call (`clausetrace-triage-v2`, `clausetrace-auditor-v2`, `clausetrace-drafter-v2`) with `gen_ai.request.model`, `gen_ai.response.model`, `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens`, and `gen_ai.usage.total_tokens`.
- **`gen_ai.execute_tool`** — wraps every tool (`extract_clauses`, `scan_legal_redlines`, `hash_clause`, `draft_fallback_clauses`) with `gen_ai.tool.name`, `gen_ai.tool.call.id`, and `gen_ai.tool.success`.
- **`gen_ai.handoff`** — records explicit agent-to-agent handoffs (`gen_ai.agent.source` → `gen_ai.agent.target`) along with `clausetrace.handoff.mode` and `clausetrace.handoff.payload_bytes`.

Two instrumentation details made the Sentry dashboards light up cleanly:

1. **Primitive-safe OTel attribute sanitization & Conversation grouping:** Sentry span attributes require primitive values (`string`, `number`, `boolean`). `sanitizeAttributes()` serializes arrays/objects via `JSON.stringify()`, while `TraceSession.startSpan()` injects `gen_ai.operation.name` and `gen_ai.conversation.id` onto every span so Sentry automatically populates **Dashboards → AI Agents Overview**, **Explore → Agents → Conversations**, and the **AI Spans Waterfall**.
2. **Correlating tool failures directly to the active span:** When a tool throws, `tracing.mjs` marks `gen_ai.tool.success = false`, sets span error status (`code: 2`), and calls `Sentry.captureException(err, { tags: { agent_op, span_name, conversation_id } })` before rethrowing so the orchestrator's retry executes as a sibling `gen_ai.execute_tool` span directly underneath.

```js
// Excerpt from src/tracing.mjs
const baseAttributes = sanitizeAttributes({
  'gen_ai.operation.name': inferOperationName(op),
  'gen_ai.conversation.id': this.conversationId,
  ...attributes,
});

return await sentryMod.startSpan({ op, name, attributes: baseAttributes }, async (sentrySpan) => {
  try {
    return await fn(ctx);
  } catch (err) {
    if (op === 'gen_ai.execute_tool') ctx.setAttribute('gen_ai.tool.success', false);
    sentrySpan?.setStatus?.({ code: 2, message: err.message });
    sentryMod.captureException(err, {
      tags: { agent_op: op, span_name: name, conversation_id: this.conversationId },
    });
    throw err;
  }
});
```

---

## What the Traces Showed

### 1. How the Agent Performs (Latency, Tokens, Cost)

In Sentry's **AI Agents Overview Dashboard** (`project: clausetrace-agents`, release `2.0.0`, env `dev-challenge`), running our 3-scenario suite (`npm run demo:all`) ingested **12 agent runs**, **9 LLM calls**, **13 tool calls**, and **7,296 total tokens** (`clausetrace-drafter-v2`: `3,492`, `clausetrace-auditor-v2`: `2,823`, `clausetrace-triage-v2`: `981`).

Breaking down each individual scenario from the traces:

| Scenario | Spans | Faults | Total Latency | Handoff Payload | Input Tokens | Output Tokens | Total Tokens | Est. Cost / 10k Runs |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **BEFORE: Bloated Handoff (`--bloated-handoff`)** | 13 | 0 | `281.7 ms` | `15,425 B` | `4,223` | `645` | **`4,868`** | `$170.07` |
| **AFTER: Compact Handoff (default)** | 13 | 0 | **`223.6 ms`** | **`956 B`** | **`569`** | `645` | **`1,214`** | **`$78.72`** |
| **Fault Injection & Retry (`--inject-fault`)** | 14 | `1` (`ETIMEDOUT` → recovered) | `312.5 ms` | `956 B` | `569` | `645` | `1,214` | `$78.72` |

*(Cost estimated at blended frontier pricing: `$2.50 / 1M` input tokens and `$10.00 / 1M` output tokens.)*

### 2. What Went Wrong

Traditional HTTP APM would report `200 OK` for all three runs because every run returned a valid audit report (`9/10` findings matched, `CRITICAL`, identical SHA-256). Sentry Agent Tracing immediately exposed **two hidden production bugs**:

1. **Silent Mid-Pipeline Tool Timeout (`ETIMEDOUT`) Masked by Retry:**
   In the fault-recovery trace (`1a81db27b58a42dd896ac73f88d08190`), Sentry flagged **`gen_ai.execute_tool — execute_tool scan_legal_redlines`** (`ID: aaf8dc8e0f285346`) in red: **`89.96ms` (`96% slower than avg 45.83ms`)**, linked directly to Sentry issue **`CLAUSETRACE-AGENTS-1`** (`Simulated policy-store timeout (ETIMEDOUT) on attempt 1`). Without agent-level tool tracing, the retry (`attempt 2`, `32.41ms`) hid the upstream timeout completely while inflating `RiskAuditAgent` duration from `77.53ms` to `167.63ms` (+116%).
2. **4.01× Token Cost Explosion Across Agent Handoffs:**
   Comparing the second run (`281.52ms`, `4.8K` tokens) against the first run (`221.73ms`, `1.2K` tokens) showed that `IntakeTriageAgent` and `RiskAuditAgent` were forwarding duplicated full raw contract transcripts plus the entire verbose policy playbook inside `gen_ai.handoff` (`15,425 B` total). Downstream `clausetrace-auditor-v2` and `clausetrace-drafter-v2` input prompts ballooned to `4,223` tokens without improving legal finding accuracy by a single rule.

### 3. How I Fixed It

1. **Replaced raw-transcript handoffs with compact structured indices:**
   - `IntakeTriageAgent → RiskAuditAgent` now passes `{ id, category }` clause indices (`255 B`) instead of raw duplicated text + policy corpus.
   - `RiskAuditAgent → RemediationDrafterAgent` passes compact matched rule codes + severity (`701 B`) instead of full raw contract dumps.
   - **Verified trace result:** Total tokens dropped from **`4,868` → `1,214` (`-75.1%`, a `4.01×` reduction)**, handoff payload shrank **`15,425 B` → `956 B` (`-93.8%`)**, end-to-end latency dropped **`281.7 ms` → `223.6 ms` (`-20.6%`)**, and estimated cost per 10,000 contracts fell from **`$170.07` → `$78.72` (`-53.7%`)** — with **0% accuracy loss** (`9/10` findings, identical SHA-256).
2. **Added automated regression guards in CI (`test/tracing.test.mjs`):**
   - `npm test` now enforces that compact handoffs stay `>60%` cheaper in tokens and `<25%` in payload bytes compared to bloated handoffs, and verifies that `ETIMEDOUT` tool failures capture a linked exception while recovering cleanly on attempt 2.

---

## Traces and Screenshots

### 1. Live Sentry Trace Waterfall (`ETIMEDOUT` Tool Failure Linked to `CLAUSETRACE-AGENTS-1` + Traced Retry)

This 40-span trace (`1a81db27b58a42dd896ac73f88d08190`) shows the full nested `gen_ai.invoke_agent`, `gen_ai.chat`, `gen_ai.execute_tool`, and `gen_ai.handoff` hierarchy — highlighting the failing `scan_legal_redlines` span (`89.96ms`, `96% slower than avg 45.83ms`, `CLAUSETRACE-AGENTS-1`) right above the succeeding retry span (`32.41ms`):

![Live Sentry Trace Waterfall showing ClauseTrace AI nested gen_ai.* spans, ETIMEDOUT tool failure, and retry recovery](https://raw.githubusercontent.com/trantai2911-ai/clausetrace-sentry-agent/main/docs/sentry-live-waterfall.png)

### 2. Live Sentry AI Agents Overview Dashboard (Runs, LLM Calls by Model, Token Breakdown & Tool Calls)

Sentry's native **AI Agents Overview** automatically aggregated all **12 agent runs**, **9 LLM calls**, **7,296 tokens used** by model (`clausetrace-drafter-v2`: `3,492`, `clausetrace-auditor-v2`: `2,823`, `clausetrace-triage-v2`: `981`), and **13 tool calls**:

![Live Sentry AI Agents Overview Dashboard showing 12 Agent Runs, 9 LLM Calls, 7,296 Tokens Used, and 13 Tool Calls](https://raw.githubusercontent.com/trantai2911-ai/clausetrace-sentry-agent/main/docs/sentry-ai-agents-dashboard.png)

### 3. Live Sentry Explore → Agents (`Conversations` View)

Grouping every pipeline run with `gen_ai.conversation.id` surfaces each end-to-end audit session inside Sentry's **Conversations** table — flagging `conv_caee101bda0c` (`1.00s`, `3` messages, `1` error) immediately beside healthy runs (`conv_401d6f4320e2`, `87.66ms`, `0` errors; `conv_87ca52369a7a`, `160.42ms`, `0` errors):

![Live Sentry Explore Agents Conversations view grouping multi-agent runs by gen_ai.conversation.id](https://raw.githubusercontent.com/trantai2911-ai/clausetrace-sentry-agent/main/docs/sentry-conversations.png)

---

## Bonus

Using Sentry Agent Tracing across this project hit all three observability wins highlighted in the challenge:

1. **Conversations (`gen_ai.conversation.id`):** Tagging every span with a per-run conversation ID automatically populated **Explore → Agents → Conversations** (screenshot #3 above), letting us filter failing multi-agent runs (`Errors only`) in one click instead of hunting across disconnected logs.
2. **Broken Tool Calls (`gen_ai.execute_tool` + `Sentry.captureException`):** Catching `ETIMEDOUT` on `scan_legal_redlines` (attempt 1) and linking issue `CLAUSETRACE-AGENTS-1` directly to the slow span (`89.96ms` vs `45.83ms` avg) surfaced a silent retry bug that standard HTTP monitoring completely hid.
3. **Spotting Wasted Tokens (`gen_ai.handoff` + `gen_ai.chat`):** Instrumenting handoff payload bytes alongside per-model token counts revealed a **`4.01×` token waste (`4,868 → 1,214` tokens, `-75.1%`)** caused purely by redundant context forwarding across agents — now permanently guarded against regressions by `npm test`.
