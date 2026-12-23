"""Reads one JSON request from standard input and writes one JSON answer to standard output.

A request that does not have the agreed form ends the program with an error and without an answer.
"""

import json
import sys
from dataclasses import asdict
from math import isfinite
from typing import Any

from fylgja_ml.category_learner import Booking, CategoryLearner, Example
from fylgja_ml.confidence_limits import find_limits
from fylgja_ml.requests import field, limit_memory

VERSION = 1
# A run for 500 examples in 100 categories fits when their texts share words.
# Texts of all different words would take several gigabytes.
ADDRESS_SPACE = 3 * 2**29


def main() -> None:
    limit_memory(ADDRESS_SPACE)
    request = json.load(sys.stdin.buffer)
    if field(request, "version", int) != VERSION:
        raise ValueError("unknown version")
    examples = [_example(each) for each in field(request, "examples", list)]
    questions = [_booking(each) for each in field(request, "questions", list)]
    if len({each.label for each in examples}) < 2:
        raise ValueError("examples need two categories")
    answer = {
        "version": VERSION,
        "limits": asdict(find_limits(examples)),
        "answers": [asdict(each) for each in CategoryLearner(examples).ask(questions)],
    }
    print(json.dumps(answer, allow_nan=False))


def _example(entry: dict[str, Any]) -> Example:
    weight = field(entry, "weight", int, float)
    if not isfinite(weight) or weight <= 0:
        raise ValueError("weight is not above zero")
    return Example(
        payee=field(entry, "payee", str),
        booking=_booking(entry),
        label=field(entry, "label", str),
        weight=weight,
    )


def _booking(entry: dict[str, Any]) -> Booking:
    return Booking(
        text=field(entry, "text", str),
        out=field(entry, "out", bool),
        size=field(entry, "size", int),
    )


if __name__ == "__main__":
    main()
