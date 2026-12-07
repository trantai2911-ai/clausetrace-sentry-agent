"""Render crisp 1000x420 DEV.to cover banner for ClauseTrace AI (Sentry Agent Tracing Challenge)."""
from pathlib import Path
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.patches import FancyBboxPatch

OUT = Path(__file__).resolve().parent / "cover-1000x420.png"
BG = "#0F0A1E"
CARD = "#1B1233"
PURPLE = "#8B5CF6"
PINK = "#EC4899"
GREEN = "#34D399"
AMBER = "#FBBF24"
TEXT = "#F8FAFC"
MUTED = "#A78BFA"

fig, ax = plt.subplots(figsize=(10.0, 4.2), dpi=100)
fig.patch.set_facecolor(BG)
ax.set_facecolor(BG)
ax.set_xlim(0, 1)
ax.set_ylim(0, 1)
ax.axis("off")

ax.text(0.05, 0.84, "DEV.TO x SENTRY AGENT TRACING CHALLENGE", color=PINK, fontsize=11, fontweight="bold")
ax.text(0.05, 0.66, "ClauseTrace AI", color=TEXT, fontsize=34, fontweight="bold")
ax.text(0.05, 0.51, "End-to-End OpenTelemetry gen_ai.* & Sentry Span Waterfall\nfor Multi-Agent Legal Contract Auditing & Fault Recovery", color="#CBD5E1", fontsize=13.5, linespacing=1.35)

spans = [
    ("gen_ai.invoke_agent  IntakeTriageAgent", 0.05, 0.28, 0.25, PURPLE),
    ("gen_ai.handoff  ->  RiskAuditAgent", 0.31, 0.20, 0.25, PINK),
    ("execute_tool  ETIMEDOUT -> Retry OK", 0.52, 0.24, 0.25, AMBER),
    ("RemediationDrafterAgent  (OK)", 0.77, 0.18, 0.25, GREEN),
]
for label, x, w, y, col in spans:
    p = FancyBboxPatch((x, y), w, 0.13, boxstyle="round,pad=0.008,rounding_size=0.018",
                       linewidth=1.6, edgecolor=col, facecolor=CARD)
    ax.add_patch(p)
    ax.text(x + w / 2, y + 0.065, label, color=TEXT, fontsize=8.0, fontweight="bold", ha="center", va="center")

ax.text(0.05, 0.09, "Zero-Dependency Interactive Trace Waterfall Viewer  |  @sentry/node Bridge  |  MIT Open Source", color=MUTED, fontsize=10)
fig.savefig(OUT, dpi=100, bbox_inches="tight", pad_inches=0.08, facecolor=BG)
plt.close(fig)
print("Saved", OUT)
