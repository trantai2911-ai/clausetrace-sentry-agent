# ClauseTrace AI — Multi-Agent Legal Clause Auditor with Sentry Agent Tracing

> Prepared for the **DEV.to × Sentry Agent Tracing Challenge** (Dec 9 – Dec 27, 2026).

## Features
- **3-Agent Pipeline (`src/agents.mjs`):** `IntakeTriageAgent` → `RiskAuditAgent` → `RemediationDrafterAgent`
- **Sentry AI Agent Monitoring Spans (`src/tracing.mjs`):** Emits OpenTelemetry `gen_ai.invoke_agent`, `gen_ai.execute_tool`, and `gen_ai.handoff` spans with `gen_ai.usage.input_tokens` / `output_tokens` attributes — live to Sentry when `SENTRY_DSN` is set, plus local JSON waterfall export (`traces/latest-trace.json`).
- **Fault Injection & Recovery Tracing (`--inject-fault`):** Triggers a simulated tool timeout (`ETIMEDOUT`), captures the error event via `Sentry.captureException`, and traces the automatic retry span to completion.
- **Interactive Waterfall Viewer (`viewer/index.html`):** Zero-dependency HTML trace inspector visualizing parent/child `gen_ai.*` spans, token usage, and captured tool faults from `traces/latest-trace.json`.
- **Automated Tests:** `npm test` (`2/2` PASS).

## Quick Start
```bash
npm test
npm run demo
npm run demo:fault

# Live Sentry mode (after Dec 9 launch):
npm install @sentry/node
export SENTRY_DSN="https://<key>@o<org>.ingest.sentry.io/<project>"
npm run demo:fault
```

See [devto-article-draft.md](./devto-article-draft.md) for the ready-to-publish DEV.to article draft.
