---
title: "Tracing Multi-Agent Handoffs, Tool Failures, and Token Costs with Sentry Agent Tracing"
published: false
cover_image: https://raw.githubusercontent.com/trantai2911-ai/clausetrace-sentry-agent/main/cover-1000x420.png
description: "How I built ClauseTrace AI — a 3-agent legal clause auditing pipeline instrumented end-to-end with Sentry AI Agent Monitoring spans (`gen_ai.invoke_agent`, `gen_ai.execute_tool`, `gen_ai.handoff`) and fault-recovery tracing."
tags: devchallenge, sentrychallenge, ai, observability
---

- **Public GitHub Repo (MIT):** https://github.com/trantai2911-ai/clausetrace-sentry-agent
- **Interactive Zero-Dependency Trace Waterfall Viewer:** https://trantai2911-ai.github.io/clausetrace-sentry-agent/viewer/

*This is a submission draft prepared for the **Sentry Agent Tracing Challenge** on DEV Community (opening Dec 9, 2026 — update the official prompt tag & attach live Sentry AI Agents Dashboard screenshot after connecting your free `SENTRY_DSN`).*

## What I Built

Multi-agent pipelines fail silently in ways traditional APM misses: an intake agent mis-parses input, a mid-pipeline tool times out and retries silently, or a downstream drafter burns 4x tokens on bloated handoff payloads.

**ClauseTrace AI** is a 3-agent legal contract risk-auditing pipeline instrumented from the ground up with **Sentry AI Agent Tracing** (`gen_ai.invoke_agent`, `gen_ai.execute_tool`, and `gen_ai.handoff` spans):

1. **`IntakeTriageAgent`** — splits raw agreement text via `execute_tool extract_clauses` and emits an explicit `gen_ai.handoff` span.
2. **`RiskAuditAgent`** — runs `execute_tool scan_legal_redlines` (5 deterministic risk rules + SHA-256 clause fingerprinting via `execute_tool hash_clause`), with a `--inject-fault` flag that triggers a simulated `ETIMEDOUT`, captures the exception in Sentry, and traces the automatic retry span.
3. **`RemediationDrafterAgent`** — synthesizes concrete redline fixes and tags the root trace with `clausetrace.final_grade`.

## Architecture & Span Waterfall

```text
gen_ai.invoke_agent  ClauseTraceOrchestrator
├── gen_ai.invoke_agent  IntakeTriageAgent
│   └── gen_ai.execute_tool  extract_clauses
├── gen_ai.handoff       IntakeTriageAgent -> RiskAuditAgent
├── gen_ai.invoke_agent  RiskAuditAgent
│   ├── gen_ai.execute_tool  scan_legal_redlines (attempt=1 -> internal_error ETIMEDOUT)
│   ├── gen_ai.execute_tool  scan_legal_redlines (attempt=2 -> ok, 4 findings)
│   └── gen_ai.execute_tool  hash_clause
├── gen_ai.handoff       RiskAuditAgent -> RemediationDrafterAgent
└── gen_ai.invoke_agent  RemediationDrafterAgent
```

## Quick Start (Connect Free Sentry DSN on Dec 9)

```bash
npm install @sentry/node
export SENTRY_DSN="https://<your-key>@o<org>.ingest.sentry.io/<project>"
npm run demo:fault
npm test
```

## Checklist Before Publishing on DEV.to (Dec 9–27, 2026)
- [ ] Verify exact official DEV Challenge tags & prompt requirements published Dec 9 on `https://dev.to/challenges`
- [ ] Paste free Sentry DSN, run `npm run demo:fault`, and embed screenshot of the live Sentry AI Agent Trace waterfall
- [ ] Push `D:\Projects\sentry-agent-trace-lab` to public GitHub repo and link it in the post
- [ ] Switch `published: true` and publish on DEV.to before Dec 27, 2026
