"""Finds how sure the model must be before its answer may be used.

The model answers for payees that it did not see in training. The limits follow from how often it was right there.
"""

from collections.abc import Sequence
from dataclasses import dataclass
from hashlib import sha256
from itertools import groupby

from fylgja_ml.category_learner import CategoryLearner, Example

GROUPS = 5
SET_SHARE = 0.99
SUGGEST_SHARE = 0.7
LEAST_WEIGHT = 20
# Sums of weights such as a third miss the exact number by less than this.
ROUNDING = 1e-9


@dataclass(frozen=True)
class Limits:
    set: float | None
    suggest: float | None


def find_limits(examples: Sequence[Example]) -> Limits:
    sure, right, weight = _answers_for_unseen_payees(examples)
    return Limits(
        set=limit(sure, right, weight, SET_SHARE, LEAST_WEIGHT),
        suggest=limit(sure, right, weight, SUGGEST_SHARE, LEAST_WEIGHT),
    )


def limit(
    sure: Sequence[float],
    right: Sequence[bool],
    weight: Sequence[float],
    share: float,
    least: float,
) -> float | None:
    """The lowest confidence from which on up at least `share` of the answers are right.

    Those answers must have a total weight of at least `least`. Answers with the same confidence count together.
    """
    lowest = None
    total = total_right = 0.0
    ranked = sorted(zip(sure, right, weight, strict=True), key=_confidence, reverse=True)
    for confidence, equally_sure in groupby(ranked, key=_confidence):
        for _, is_right, counts in equally_sure:
            total += counts
            total_right += counts if is_right else 0
        if total >= least - ROUNDING and total_right >= share * total - ROUNDING:
            lowest = confidence
    return lowest


def _confidence(answer: tuple[float, bool, float]) -> float:
    return answer[0]


def _answers_for_unseen_payees(
    examples: Sequence[Example],
) -> tuple[list[float], list[bool], list[float]]:
    sure, right, weight = [], [], []
    for group in range(GROUPS):
        asked = [each for each in examples if _group(each.payee) == group]
        training = [each for each in examples if _group(each.payee) != group]
        if not asked or len({each.label for each in training}) < 2:
            continue
        answers = CategoryLearner(training).ask([each.booking for each in asked])
        sure += [answer.confidence for answer in answers]
        right += [a.label == e.label for a, e in zip(answers, asked, strict=True)]
        weight += [each.weight for each in asked]
    return sure, right, weight


def _group(payee: str) -> int:
    return int(sha256(payee.encode()).hexdigest(), 16) % GROUPS
