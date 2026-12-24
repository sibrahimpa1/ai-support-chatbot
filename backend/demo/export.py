"""Writes everything the static demo needs to `frontend/demo/generated/data.json`.

    uv run python -m demo.export

The demo has no server, so the browser runs the same rules in TypeScript. Content,
thresholds, patterns and the trained classifier come from this file: nothing is typed twice.
It uses the keyword methods the app falls back to when the embedding model cannot load.
"""

from __future__ import annotations

import json
from dataclasses import asdict
from pathlib import Path
from typing import Any

import numpy as np

from app import actions, engine, incidents, intents, knowledge, knowledge_base, promises, routing, seed, sla
from app.auth import SESSION_HOURS
from app.config import BASE_DIR, Settings
from app.intent_model import IntentClassifier, load_examples
from app.policy import Limits
from app.providers import mock
from app.similarity import Similarity
from eval.run_eval import EVAL_DIR, eval_escalation, load_cases

OUT = BASE_DIR.parent / "frontend" / "demo" / "generated"
KEYWORDS = {"retrieval_mode": "bm25", "intent_features": "tfidf"}


def settings(**extra: Any) -> Settings:
    return Settings(_env_file=None, llm_provider="mock", anthropic_api_key=None, **KEYWORDS, **extra)


def classifier(path: Path) -> dict[str, Any]:
    """The trained weights, as one row per training text instead of one per n-gram.

    Regularised weights are always a combination of the training rows, so the browser can
    rebuild all of them from the texts and this much smaller table.
    """
    examples = load_examples(path)
    model = IntentClassifier(examples, None, "tfidf")
    texts = [e["text"] for e in examples]
    rows, weights = model._featurize(texts).toarray(), model._model.coef_
    mix, *_ = np.linalg.lstsq(rows.T, weights.T, rcond=None)
    if (off := np.abs(rows.T @ mix - weights.T).max()) > 1e-9:
        raise SystemExit(f"The classifier cannot be rebuilt from its training rows (off by {off:.1e})")
    return {"labels": model.labels, "texts": texts, "mix": mix.round(12).tolist(),
            "intercept": model._model.intercept_.tolist()}


def quality(config: Settings) -> dict[str, Any]:
    """The published evaluation, plus the same measurement for the keyword methods used here."""
    report = json.loads((EVAL_DIR / "results.json").read_text())
    name = "This demo: TF-IDF intents + BM25"
    return report | {"escalation": report["escalation"] | eval_escalation(load_cases(), {name: KEYWORDS})}


def build() -> dict[str, Any]:
    config = settings()
    chunks = knowledge_base.load_chunks(config.knowledge_base_dir)
    ids = {f"{c.id.split('#')[0]}:{c.title}": c.id for c in chunks}
    cases = [r for r in load_examples(config.regression_file) if r["article"] in ids]
    words = Similarity(None)
    return {
        "company": config.company_name,
        "threshold": config.escalation_threshold,
        "topK": config.retrieval_top_k,
        "intentWeight": config.confidence_intent_weight,
        "articles": [c.__dict__ for c in chunks],
        "cases": [[r["text"], ids[r["article"]]] for r in cases],
        "stopwords": sorted(knowledge_base.STOPWORDS),
        "classifier": classifier(config.nlu_train_file),
        "intents": intents.INTENTS,
        "rules": intents._RULES,
        "negative": intents._NEGATIVE.pattern,
        "needsAction": intents._NEEDS_ACTION.pattern,
        "orderId": intents._ORDER_ID.pattern,
        "offers": [[kind, reason, p.pattern] for kind, reason, p in engine._OFFERS],
        "intentSources": engine.INTENT_SOURCES,
        "sensitive": sorted(engine.SENSITIVE),
        "smallTalk": mock._SMALL_TALK,
        "private": [[p.pattern, bool(p.flags & 2), label] for p, label in knowledge._PRIVATE],
        "greeting": knowledge._GREETING.pattern,
        "unsure": knowledge.UNSURE,
        "notAQuestion": knowledge.NOT_A_QUESTION,
        "gapDays": knowledge.WINDOW_DAYS,
        "gapChats": knowledge.MIN_CHATS,
        "same": words.same,
        "covered": words.covered,
        "incident": {"windowMinutes": incidents.WINDOW.total_seconds() / 60,
                     "baselineMinutes": incidents.BASELINE.total_seconds() / 60,
                     "minChats": incidents.MIN_CHATS, "chance": incidents.CHANCE, "every": incidents.SCAN_EVERY,
                     "skip": incidents.SKIP, "holding": incidents.HOLDING},
        "actions": {"codeMinutes": actions.CODE_MINUTES, "codeAttempts": actions.CODE_ATTEMPTS,
                    "sendsPerOrder": actions.SENDS_PER_ORDER, "verifiedMinutes": actions.VERIFIED_MINUTES,
                    "quoteMinutes": actions.QUOTE_MINUTES, "titles": actions.TITLES},
        "limits": asdict(Limits()),
        "promises": {"patterns": promises.PATTERNS, "numbers": promises.NUMBERS, "minutes": promises.MINUTES,
                     "parts": promises.PARTS, "weekdays": promises.WEEKDAYS, "months": promises.MONTHS,
                     "dayEnd": promises.DAY_END, "sameThought": promises.SAME_THOUGHT, "furthestDays": promises.FURTHEST_DAYS},
        "weight": routing.WEIGHT,
        "presenceSeconds": routing.PRESENCE_SECONDS,
        "sessionHours": SESSION_HOURS,
        "sla": {"zone": sla.ZONE.key, "holidays": sorted(sla.HOLIDAYS), "reply": sla.REPLY, "resolve": sla.RESOLVE,
                "hours": {d: [a.hour * 60 + a.minute, b.hour * 60 + b.minute] for d, (a, b) in sla.HOURS.items()}},
        "orders": json.loads(config.orders_file.read_text()),
        "seed": {"names": seed.NAMES, "staff": seed.STAFF, "history": [asdict(t) for t in seed.HISTORY],
                 "spike": seed.PAYMENT_SPIKE, "queue": [asdict(q) for q in seed.QUEUE]},
        "quality": quality(config),
    }


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    text = json.dumps(build(), ensure_ascii=False, separators=(",", ":"))
    (OUT / "data.json").write_text(text, encoding="utf-8")
    print(f"{OUT / 'data.json'}: {len(text) // 1024} KB")


if __name__ == "__main__":
    main()
