/**
 * ClauseTrace AI v2.0 — 3-Agent Legal Clause Auditing Pipeline with Sentry Agent Tracing
 *
 * Agents & Official Sentry gen_ai.* Span Hierarchy:
 *   Root: ClauseTraceOrchestrator (gen_ai.invoke_agent)
 *     1. IntakeTriageAgent (gen_ai.invoke_agent)
 *        ├── execute_tool extract_clauses (gen_ai.execute_tool)
 *        └── chat clausetrace-triage-v2 (gen_ai.chat)
 *     ──> handoff IntakeTriageAgent -> RiskAuditAgent (gen_ai.handoff)
 *     2. RiskAuditAgent (gen_ai.invoke_agent)
 *        ├── execute_tool scan_legal_redlines (gen_ai.execute_tool, fault + retry traced)
 *        ├── execute_tool hash_clause (gen_ai.execute_tool)
 *        └── chat clausetrace-auditor-v2 (gen_ai.chat)
 *     ──> handoff RiskAuditAgent -> RemediationDrafterAgent (gen_ai.handoff)
 *     3. RemediationDrafterAgent (gen_ai.invoke_agent)
 *        ├── execute_tool draft_fallback_clauses (gen_ai.execute_tool)
 *        └── chat clausetrace-drafter-v2 (gen_ai.chat)
 */
import crypto from 'node:crypto';

export const RULES = [
  {
    code: 'CL-01',
    name: 'Uncapped Liability',
    severity: 'CRITICAL',
    weight: 25,
    rx: /unlimited liability|uncapped liability|without limit of liability/i,
    fix: 'Cap aggregate liability at 1x fees paid in the preceding 12 months, excluding gross negligence or willful misconduct.',
  },
  {
    code: 'CL-02',
    name: 'Unilateral Termination Without Notice',
    severity: 'HIGH',
    weight: 20,
    rx: /terminate at any time without notice|termination without notice|immediate termination for convenience/i,
    fix: 'Require 30-day written notice for termination for convenience plus payment for all completed milestones and wind-down costs.',
  },
  {
    code: 'CL-03',
    name: 'Pre-Payment IP Assignment',
    severity: 'HIGH',
    weight: 20,
    rx: /irrevocably assigns all intellectual property|assigns all ip upon signature/i,
    fix: 'Condition intellectual property assignment upon full receipt of cleared payment and carve out pre-existing background IP.',
  },
  {
    code: 'CL-04',
    name: 'Auto-Renewal Lock-In',
    severity: 'MEDIUM',
    weight: 15,
    rx: /automatically renew|auto-renew|evergreen renewal/i,
    fix: 'Replace automatic renewal with mutual written opt-in at least 30 days prior to term expiration.',
  },
  {
    code: 'CL-05',
    name: 'Extended Net-90+ Payment Terms',
    severity: 'MEDIUM',
    weight: 15,
    rx: /net[\s-]?90|net[\s-]?120|ninety \(90\) days/i,
    fix: 'Settle undisputed invoices within Net-15 or milestone escrow with 1.5%/month late-payment interest.',
  },
  {
    code: 'CL-06',
    name: 'One-Sided Indemnification',
    severity: 'HIGH',
    weight: 15,
    rx: /solely indemnify|indemnify and hold harmless client from any and all claims|unilateral indemnification/i,
    fix: 'Make indemnification mutual, limited to third-party IP infringement and bodily injury/property damage caused by negligence.',
  },
  {
    code: 'CL-07',
    name: 'Broad Non-Compete Restraint',
    severity: 'HIGH',
    weight: 15,
    rx: /shall not compete|non-compete|refrain from providing similar services to any competitor/i,
    fix: 'Remove industry-wide non-compete and rely on narrow confidentiality and non-solicitation of directly assigned personnel.',
  },
  {
    code: 'CL-08',
    name: 'Perpetual Confidentiality Trap',
    severity: 'MEDIUM',
    weight: 10,
    rx: /confidentiality obligations shall survive in perpetuity|perpetual confidentiality/i,
    fix: 'Limit general confidentiality survival to 3-5 years post-termination while protecting statutory trade secrets as long as secret.',
  },
  {
    code: 'CL-09',
    name: 'Unilateral Price Escalation',
    severity: 'LOW',
    weight: 10,
    rx: /increase fees at its sole discretion|unilateral price increase/i,
    fix: 'Cap annual fee adjustments at CPI or 5% maximum with 60 days advance written notice.',
  },
  {
    code: 'CL-10',
    name: 'Mandatory Distant Arbitration & Jury Waiver',
    severity: 'LOW',
    weight: 10,
    rx: /waives all right to a jury trial|binding arbitration in a venue chosen solely by/i,
    fix: 'Specify neutral mutually agreed venue (or remote virtual arbitration) and preserve small-claims / injunctive relief carve-outs.',
  },
];

export const SAMPLE_ENTERPRISE_MSA =
  'Section 1 (Liability): Vendor accepts unlimited liability for any direct or indirect damages arising out of this Agreement. ' +
  'Section 2 (IP Ownership): Vendor irrevocably assigns all intellectual property upon signature regardless of invoice status. ' +
  'Section 3 (Term & Renewal): Client may terminate at any time without notice, while this Agreement shall automatically renew for successive 2-year terms unless cancelled 120 days prior. ' +
  'Section 4 (Billing): Client shall settle invoices on net 90 terms and may increase fees at its sole discretion on add-on seats. ' +
  'Section 5 (Indemnity & Restrictive Covenants): Vendor shall solely indemnify and hold harmless Client from any and all claims, shall not compete in the SaaS sector for 3 years, and confidentiality obligations shall survive in perpetuity.';

const VERBOSE_POLICY_CORPUS = RULES.map(
  (r) =>
    `[${r.code}] ${r.name} (Severity=${r.severity}, Weight=${r.weight}): Pattern=${r.rx.source}. ` +
    `Playbook Rationale: Enterprise procurement agreements frequently embed asymmetric risk allocation that exposes vendors to uninsurable downside. ` +
    `Recommended Negotiation Fallback: ${r.fix}`,
).join('\n');

function estimateTokens(text) {
  return Math.max(1, Math.ceil(String(text || '').length / 4));
}

function makeCallId(prefix) {
  return `call_${prefix}_${crypto.randomBytes(4).toString('hex')}`;
}

async function pauseIfSimulated(ms, simulateLatency) {
  if (!simulateLatency || ms <= 0) return;
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function classifyClause(text) {
  if (/liability|indemnify/i.test(text)) return 'risk_allocation';
  if (/intellectual property|confidential/i.test(text)) return 'ip_and_confidentiality';
  if (/terminate|renew/i.test(text)) return 'term_and_termination';
  if (/net[\s-]?90|invoice|fees/i.test(text)) return 'commercial_billing';
  return 'general_covenant';
}

export async function runClauseTracePipeline(
  tracer,
  contractText,
  { injectFault = false, bloatedHandoff = false, simulateLatency = false } = {},
) {
  const handoffMode = bloatedHandoff ? 'bloated' : 'compact';

  return await tracer.startSpan(
    {
      op: 'gen_ai.invoke_agent',
      name: 'invoke_agent ClauseTraceOrchestrator',
      attributes: {
        'gen_ai.agent.name': 'ClauseTraceOrchestrator',
        'gen_ai.system': 'clausetrace-deterministic',
        'gen_ai.request.model': 'clausetrace-orchestrator-v2',
        'gen_ai.request.available_tools': [
          'extract_clauses',
          'scan_legal_redlines',
          'hash_clause',
          'draft_fallback_clauses',
        ],
        'clausetrace.handoff_mode': handoffMode,
        'clausetrace.fault_injection': injectFault,
      },
    },
    async (rootCtx) => {
      // =========================================================================
      // AGENT 1: IntakeTriageAgent
      // =========================================================================
      const triageResult = await tracer.startSpan(
        {
          op: 'gen_ai.invoke_agent',
          name: 'invoke_agent IntakeTriageAgent',
          attributes: {
            'gen_ai.agent.name': 'IntakeTriageAgent',
            'gen_ai.system': 'clausetrace-deterministic',
            'gen_ai.request.model': 'clausetrace-triage-v2',
            'gen_ai.request.available_tools': ['extract_clauses'],
          },
        },
        async (agentCtx) => {
          const clauses = await tracer.startSpan(
            {
              op: 'gen_ai.execute_tool',
              name: 'execute_tool extract_clauses',
              attributes: {
                'gen_ai.tool.name': 'extract_clauses',
                'gen_ai.tool.call.id': makeCallId('extract'),
                'gen_ai.tool.input_chars': contractText.length,
              },
            },
            async (tCtx) => {
              await pauseIfSimulated(14, simulateLatency);
              const parts = contractText
                .split(/(?<=[.;])\s+/)
                .map((s) => s.trim())
                .filter(Boolean)
                .map((text, idx) => ({
                  id: `C${idx + 1}`,
                  category: classifyClause(text),
                  text,
                  chars: text.length,
                }));
              tCtx.setAttributes({
                'gen_ai.tool.success': true,
                'gen_ai.tool.output_count': parts.length,
              });
              return parts;
            },
          );

          const triagePlan = await tracer.startSpan(
            {
              op: 'gen_ai.chat',
              name: 'chat clausetrace-triage-v2',
              attributes: {
                'gen_ai.system': 'clausetrace-deterministic',
                'gen_ai.request.model': 'clausetrace-triage-v2',
                'gen_ai.request.temperature': 0,
              },
            },
            async (chatCtx) => {
              await pauseIfSimulated(22, simulateLatency);
              const prompt = `Triage ${clauses.length} clauses for risk audit:\n${contractText}`;
              const completion = JSON.stringify(
                clauses.map((c) => ({ id: c.id, category: c.category })),
              );
              const inTok = estimateTokens(prompt) + 45;
              const outTok = estimateTokens(completion) + 18;
              chatCtx.setAttributes({
                'gen_ai.response.model': 'clausetrace-triage-v2',
                'gen_ai.usage.input_tokens': inTok,
                'gen_ai.usage.output_tokens': outTok,
                'gen_ai.usage.total_tokens': inTok + outTok,
              });
              return { clauses, inTok, outTok };
            },
          );

          agentCtx.setAttributes({
            'gen_ai.usage.total_tokens': triagePlan.inTok + triagePlan.outTok,
            'clausetrace.clauses_extracted': clauses.length,
          });
          return triagePlan;
        },
      );

      // =========================================================================
      // HANDOFF 1: IntakeTriageAgent -> RiskAuditAgent
      // Demonstrates compact structured handoff vs bloated raw context handoff!
      // =========================================================================
      const handoff1Payload = bloatedHandoff
        ? {
            mode: 'bloated',
            raw_contract_full: contractText,
            duplicated_transcript_history: [contractText, contractText],
            embedded_policy_playbook: VERBOSE_POLICY_CORPUS,
            clauses: triageResult.clauses,
          }
        : {
            mode: 'compact',
            clause_index: triageResult.clauses.map((c) => ({ id: c.id, category: c.category })),
          };
      const handoff1Bytes = Buffer.byteLength(JSON.stringify(handoff1Payload), 'utf8');

      await tracer.startSpan(
        {
          op: 'gen_ai.handoff',
          name: 'handoff IntakeTriageAgent -> RiskAuditAgent',
          attributes: {
            'gen_ai.agent.source': 'IntakeTriageAgent',
            'gen_ai.agent.target': 'RiskAuditAgent',
            'clausetrace.handoff.mode': handoffMode,
            'clausetrace.handoff.items': triageResult.clauses.length,
            'clausetrace.handoff.payload_bytes': handoff1Bytes,
          },
        },
        async () => {
          await pauseIfSimulated(6, simulateLatency);
          return { ok: true, bytes: handoff1Bytes };
        },
      );

      // =========================================================================
      // AGENT 2: RiskAuditAgent (10-rule scanner + fault/retry + SHA-256 + chat)
      // =========================================================================
      const audit = await tracer.startSpan(
        {
          op: 'gen_ai.invoke_agent',
          name: 'invoke_agent RiskAuditAgent',
          attributes: {
            'gen_ai.agent.name': 'RiskAuditAgent',
            'gen_ai.system': 'clausetrace-deterministic',
            'gen_ai.request.model': 'clausetrace-auditor-v2',
            'gen_ai.request.available_tools': ['scan_legal_redlines', 'hash_clause'],
          },
        },
        async (agentCtx) => {
          let faultTriggered = false;

          const runScanner = async (attempt) =>
            await tracer.startSpan(
              {
                op: 'gen_ai.execute_tool',
                name: 'execute_tool scan_legal_redlines',
                attributes: {
                  'gen_ai.tool.name': 'scan_legal_redlines',
                  'gen_ai.tool.call.id': makeCallId(`scan_a${attempt}`),
                  'gen_ai.tool.attempt': attempt,
                  'clausetrace.rules_evaluated': RULES.length,
                },
              },
              async (tCtx) => {
                if (injectFault && !faultTriggered) {
                  await pauseIfSimulated(48, simulateLatency);
                  faultTriggered = true;
                  const err = new Error('Simulated policy-store timeout (ETIMEDOUT) on attempt 1');
                  err.code = 'ETIMEDOUT';
                  throw err;
                }
                await pauseIfSimulated(28, simulateLatency);
                const findings = [];
                for (const rule of RULES) {
                  if (rule.rx.test(contractText)) {
                    findings.push({
                      code: rule.code,
                      name: rule.name,
                      severity: rule.severity,
                      weight: rule.weight,
                      fix: rule.fix,
                    });
                  }
                }
                tCtx.setAttributes({
                  'gen_ai.tool.success': true,
                  'gen_ai.tool.findings_count': findings.length,
                });
                return findings;
              },
            );

          let findings;
          try {
            findings = await runScanner(1);
          } catch {
            // Automatic traced retry so Sentry correlates the failed span, exception & recovery span
            findings = await runScanner(2);
          }

          const digest = await tracer.startSpan(
            {
              op: 'gen_ai.execute_tool',
              name: 'execute_tool hash_clause',
              attributes: {
                'gen_ai.tool.name': 'hash_clause',
                'gen_ai.tool.call.id': makeCallId('hash'),
              },
            },
            async (tCtx) => {
              await pauseIfSimulated(9, simulateLatency);
              const h = crypto.createHash('sha256').update(contractText.trim(), 'utf8').digest('hex');
              tCtx.setAttributes({
                'gen_ai.tool.success': true,
                'gen_ai.tool.digest_prefix': h.slice(0, 12),
              });
              return h;
            },
          );

          const score = Math.min(100, findings.reduce((a, f) => a + f.weight, 0));

          const auditChat = await tracer.startSpan(
            {
              op: 'gen_ai.chat',
              name: 'chat clausetrace-auditor-v2',
              attributes: {
                'gen_ai.system': 'clausetrace-deterministic',
                'gen_ai.request.model': 'clausetrace-auditor-v2',
                'gen_ai.request.temperature': 0,
                'clausetrace.handoff.mode': handoffMode,
              },
            },
            async (chatCtx) => {
              await pauseIfSimulated(bloatedHandoff ? 64 : 26, simulateLatency);
              const contextPayload = bloatedHandoff
                ? JSON.stringify(handoff1Payload)
                : JSON.stringify({
                    clause_count: triageResult.clauses.length,
                    matched_codes: findings.map((f) => f.code),
                  });
              const inTok = estimateTokens(contextPayload) + 65;
              const outTok = 40 + findings.length * 16;
              chatCtx.setAttributes({
                'gen_ai.response.model': 'clausetrace-auditor-v2',
                'gen_ai.usage.input_tokens': inTok,
                'gen_ai.usage.output_tokens': outTok,
                'gen_ai.usage.total_tokens': inTok + outTok,
              });
              return { inTok, outTok };
            },
          );

          agentCtx.setAttributes({
            'gen_ai.usage.total_tokens': auditChat.inTok + auditChat.outTok,
            'clausetrace.risk_score': score,
            'clausetrace.recovered_from_fault': faultTriggered,
          });
          return { findings, score, digest, recoveredFromFault: faultTriggered, ...auditChat };
        },
      );

      // =========================================================================
      // HANDOFF 2: RiskAuditAgent -> RemediationDrafterAgent
      // =========================================================================
      const handoff2Payload = bloatedHandoff
        ? {
            mode: 'bloated',
            full_audit_dump: audit,
            raw_contract_full: contractText,
            embedded_policy_playbook: VERBOSE_POLICY_CORPUS,
          }
        : {
            mode: 'compact',
            risk_score: audit.score,
            findings: audit.findings.map((f) => ({ code: f.code, name: f.name, severity: f.severity })),
          };
      const handoff2Bytes = Buffer.byteLength(JSON.stringify(handoff2Payload), 'utf8');

      await tracer.startSpan(
        {
          op: 'gen_ai.handoff',
          name: 'handoff RiskAuditAgent -> RemediationDrafterAgent',
          attributes: {
            'gen_ai.agent.source': 'RiskAuditAgent',
            'gen_ai.agent.target': 'RemediationDrafterAgent',
            'clausetrace.handoff.mode': handoffMode,
            'clausetrace.handoff.payload_bytes': handoff2Bytes,
            'clausetrace.risk_score': audit.score,
          },
        },
        async () => {
          await pauseIfSimulated(5, simulateLatency);
          return { ok: true, bytes: handoff2Bytes };
        },
      );

      // =========================================================================
      // AGENT 3: RemediationDrafterAgent
      // =========================================================================
      const report = await tracer.startSpan(
        {
          op: 'gen_ai.invoke_agent',
          name: 'invoke_agent RemediationDrafterAgent',
          attributes: {
            'gen_ai.agent.name': 'RemediationDrafterAgent',
            'gen_ai.system': 'clausetrace-deterministic',
            'gen_ai.request.model': 'clausetrace-drafter-v2',
            'gen_ai.request.available_tools': ['draft_fallback_clauses'],
          },
        },
        async (agentCtx) => {
          const redlines = await tracer.startSpan(
            {
              op: 'gen_ai.execute_tool',
              name: 'execute_tool draft_fallback_clauses',
              attributes: {
                'gen_ai.tool.name': 'draft_fallback_clauses',
                'gen_ai.tool.call.id': makeCallId('draft'),
              },
            },
            async (tCtx) => {
              await pauseIfSimulated(18, simulateLatency);
              const lines = audit.findings.map(
                (f) => `[${f.code} · ${f.severity}] ${f.name}: ${f.fix}`,
              );
              tCtx.setAttributes({
                'gen_ai.tool.success': true,
                'gen_ai.tool.redlines_drafted': lines.length,
              });
              return lines;
            },
          );

          const grade =
            audit.score >= 60
              ? 'CRITICAL'
              : audit.score >= 35
                ? 'HIGH'
                : audit.score >= 15
                  ? 'MEDIUM'
                  : 'LOW';

          const drafterChat = await tracer.startSpan(
            {
              op: 'gen_ai.chat',
              name: 'chat clausetrace-drafter-v2',
              attributes: {
                'gen_ai.system': 'clausetrace-deterministic',
                'gen_ai.request.model': 'clausetrace-drafter-v2',
                'gen_ai.request.temperature': 0,
                'clausetrace.handoff.mode': handoffMode,
              },
            },
            async (chatCtx) => {
              await pauseIfSimulated(bloatedHandoff ? 52 : 24, simulateLatency);
              const inTok = estimateTokens(JSON.stringify(handoff2Payload)) + 48;
              const outTok = estimateTokens(redlines.join('\n')) + 32;
              chatCtx.setAttributes({
                'gen_ai.response.model': 'clausetrace-drafter-v2',
                'gen_ai.usage.input_tokens': inTok,
                'gen_ai.usage.output_tokens': outTok,
                'gen_ai.usage.total_tokens': inTok + outTok,
              });
              return { inTok, outTok };
            },
          );

          agentCtx.setAttributes({
            'gen_ai.usage.total_tokens': drafterChat.inTok + drafterChat.outTok,
            'clausetrace.final_grade': grade,
          });

          return {
            traceId: tracer.traceId,
            conversationId: tracer.conversationId,
            handoffMode,
            clauseCount: triageResult.clauses.length,
            rulesEvaluated: RULES.length,
            digestSHA256: audit.digest,
            riskScore: audit.score,
            riskGrade: grade,
            recoveredFromFault: audit.recoveredFromFault,
            handoffPayloadBytes: handoff1Bytes + handoff2Bytes,
            findings: audit.findings,
            redlines,
          };
        },
      );

      const totalTokens =
        triageResult.inTok +
        triageResult.outTok +
        audit.inTok +
        audit.outTok +
        report.redlines.length; // root rolls up exact chat totals from summary
      rootCtx.setAttributes({
        'clausetrace.final_grade': report.riskGrade,
        'clausetrace.findings_count': report.findings.length,
        'clausetrace.handoff_payload_bytes': report.handoffPayloadBytes,
        'gen_ai.usage.total_tokens': tracer.summary().total_tokens,
      });
      void totalTokens;
      return report;
    },
  );
}
