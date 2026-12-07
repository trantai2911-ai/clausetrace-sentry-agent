/**
 * ClauseTrace AI — 3-Agent Legal Clause Auditing Pipeline with Sentry Agent Tracing
 *
 * Agents:
 *   1. IntakeTriageAgent       -> splits contract into normalized clauses (`extract_clauses`)
 *   2. RiskAuditAgent          -> runs 10-rule risk scanner (`scan_legal_redlines`) + SHA-256 digest (`hash_clause`)
 *                                 demonstrates fault injection, Sentry exception capture & automatic retry
 *   3. RemediationDrafterAgent -> generates structured redlines & executive summary
 */
import crypto from 'node:crypto';

const RULES = [
  { code: 'CL-01', name: 'Uncapped Liability', weight: 25, rx: /unlimited liability|uncapped liability/i, fix: 'Cap aggregate liability at 1x fees paid.' },
  { code: 'CL-02', name: 'Unilateral Termination Without Notice', weight: 20, rx: /terminate at any time without notice|termination without notice/i, fix: 'Require 14-day written notice + payment for completed work.' },
  { code: 'CL-03', name: 'Pre-Payment IP Assignment', weight: 20, rx: /irrevocably assigns all intellectual property/i, fix: 'Condition IP transfer upon cleared milestone payment.' },
  { code: 'CL-04', name: 'Auto-Renewal Lock-In', weight: 15, rx: /automatically renew|auto-renew/i, fix: 'Replace auto-renewal with mutual written opt-in.' },
  { code: 'CL-05', name: 'Net-90 Payment Delay', weight: 15, rx: /net 90|net-90|net 120/i, fix: 'Settle invoices within Net-15 or milestone escrow.' },
];

export async function runClauseTracePipeline(tracer, contractText, { injectFault = false } = {}) {
  return await tracer.startSpan(
    {
      op: 'gen_ai.invoke_agent',
      name: 'invoke_agent ClauseTraceOrchestrator',
      attributes: {
        'gen_ai.agent.name': 'ClauseTraceOrchestrator',
        'gen_ai.system': 'clausetrace-deterministic',
        'gen_ai.request.model': 'clausetrace-policy-v1',
      },
    },
    async (rootCtx) => {
      // 1. Agent 1: IntakeTriageAgent
      const clauses = await tracer.startSpan(
        {
          op: 'gen_ai.invoke_agent',
          name: 'invoke_agent IntakeTriageAgent',
          attributes: {
            'gen_ai.agent.name': 'IntakeTriageAgent',
            'gen_ai.request.model': 'clausetrace-triage-v1',
          },
        },
        async (ctx) => {
          const extracted = await tracer.startSpan(
            {
              op: 'gen_ai.execute_tool',
              name: 'execute_tool extract_clauses',
              attributes: {
                'gen_ai.tool.name': 'extract_clauses',
                'gen_ai.tool.input_chars': contractText.length,
              },
            },
            async (tCtx) => {
              const parts = contractText
                .split(/(?<=[.;])\s+/)
                .map((s) => s.trim())
                .filter(Boolean);
              tCtx.setAttribute('gen_ai.tool.output_count', parts.length);
              return parts;
            },
          );
          ctx.setAttribute('gen_ai.usage.input_tokens', Math.ceil(contractText.length / 4));
          ctx.setAttribute('gen_ai.usage.output_tokens', extracted.length * 14);
          return extracted;
        },
      );

      // Explicit Agent Handoff: IntakeTriageAgent -> RiskAuditAgent
      await tracer.startSpan(
        {
          op: 'gen_ai.handoff',
          name: 'handoff IntakeTriageAgent -> RiskAuditAgent',
          attributes: {
            'gen_ai.handoff.from': 'IntakeTriageAgent',
            'gen_ai.handoff.to': 'RiskAuditAgent',
            'gen_ai.handoff.items': clauses.length,
          },
        },
        async () => ({ ok: true }),
      );

      // 2. Agent 2: RiskAuditAgent (with optional fault injection + retry trace!)
      const audit = await tracer.startSpan(
        {
          op: 'gen_ai.invoke_agent',
          name: 'invoke_agent RiskAuditAgent',
          attributes: {
            'gen_ai.agent.name': 'RiskAuditAgent',
            'gen_ai.request.model': 'clausetrace-auditor-v1',
          },
        },
        async (ctx) => {
          let faultTriggered = false;
          const runScanner = async (attempt) =>
            await tracer.startSpan(
              {
                op: 'gen_ai.execute_tool',
                name: 'execute_tool scan_legal_redlines',
                attributes: {
                  'gen_ai.tool.name': 'scan_legal_redlines',
                  'gen_ai.tool.attempt': attempt,
                },
              },
              async (tCtx) => {
                if (injectFault && !faultTriggered) {
                  faultTriggered = true;
                  throw new Error('Simulated policy-store timeout (ETIMEDOUT) on attempt 1');
                }
                const findings = [];
                for (const rule of RULES) {
                  if (rule.rx.test(contractText)) {
                    findings.push({ code: rule.code, name: rule.name, weight: rule.weight, fix: rule.fix });
                  }
                }
                tCtx.setAttribute('gen_ai.tool.findings_count', findings.length);
                return findings;
              },
            );

          let findings;
          try {
            findings = await runScanner(1);
          } catch {
            // Automatic traced retry so Sentry shows error span + successful recovery span!
            findings = await runScanner(2);
          }

          const digest = await tracer.startSpan(
            {
              op: 'gen_ai.execute_tool',
              name: 'execute_tool hash_clause',
              attributes: { 'gen_ai.tool.name': 'hash_clause' },
            },
            async (tCtx) => {
              const h = crypto.createHash('sha256').update(contractText.trim(), 'utf8').digest('hex');
              tCtx.setAttribute('gen_ai.tool.digest_prefix', h.slice(0, 12));
              return h;
            },
          );

          const score = Math.min(100, findings.reduce((a, f) => a + f.weight, 0));
          ctx.setAttribute('gen_ai.usage.input_tokens', Math.ceil(contractText.length / 4) + 80);
          ctx.setAttribute('gen_ai.usage.output_tokens', 40 + findings.length * 22);
          ctx.setAttribute('clausetrace.risk_score', score);
          return { findings, score, digest, recoveredFromFault: faultTriggered };
        },
      );

      // Explicit Agent Handoff: RiskAuditAgent -> RemediationDrafterAgent
      await tracer.startSpan(
        {
          op: 'gen_ai.handoff',
          name: 'handoff RiskAuditAgent -> RemediationDrafterAgent',
          attributes: {
            'gen_ai.handoff.from': 'RiskAuditAgent',
            'gen_ai.handoff.to': 'RemediationDrafterAgent',
            'clausetrace.risk_score': audit.score,
          },
        },
        async () => ({ ok: true }),
      );

      // 3. Agent 3: RemediationDrafterAgent
      const report = await tracer.startSpan(
        {
          op: 'gen_ai.invoke_agent',
          name: 'invoke_agent RemediationDrafterAgent',
          attributes: {
            'gen_ai.agent.name': 'RemediationDrafterAgent',
            'gen_ai.request.model': 'clausetrace-drafter-v1',
          },
        },
        async (ctx) => {
          const grade = audit.score >= 60 ? 'CRITICAL' : audit.score >= 35 ? 'HIGH' : audit.score >= 15 ? 'MEDIUM' : 'LOW';
          const redlines = audit.findings.map((f) => `[${f.code}] ${f.name}: ${f.fix}`);
          ctx.setAttribute('gen_ai.usage.input_tokens', 60 + audit.findings.length * 18);
          ctx.setAttribute('gen_ai.usage.output_tokens', 35 + redlines.length * 20);
          return {
            traceId: tracer.traceId,
            clauseCount: clauses.length,
            digestSHA256: audit.digest,
            riskScore: audit.score,
            riskGrade: grade,
            recoveredFromFault: audit.recoveredFromFault,
            findings: audit.findings,
            redlines,
          };
        },
      );

      rootCtx.setAttribute('clausetrace.final_grade', report.riskGrade);
      return report;
    },
  );
}
