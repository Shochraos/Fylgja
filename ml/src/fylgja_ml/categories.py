"""Reads one JSON request from standard input and writes one JSON answer to standard output.

A request that does not have the agreed form ends the program with an error and without an answer.
"""

import json
import resource
import sys
from dataclasses import asdict
from math import isfinite
from typing import Any

from fylgja_ml.category_learner import Booking, CategoryLearner, Example
from fylgja_ml.confidence_limits import find_limits

VERSION = 1
# A run for 500 examples in 100 categories fits when their texts share words.
# Texts of all different words would take several gigabytes.
ADDRESS_SPACE = 3 * 2**29


def main() -> None:
    _limit_memory()
    request = json.load(sys.stdin.buffer)
    if _field(request, "version", int) != VERSION:
        raise ValueError("unknown version")
    examples = [_example(each) for each in _field(request, "examples", list)]
    questions = [_booking(each) for each in _field(request, "questions", list)]
    if len({each.label for each in examples}) < 2:
        raise ValueError("examples need two categories")
    answer = {
        "version": VERSION,
        "limits": asdict(find_limits(examples)),
        "answers": [asdict(each) for each in CategoryLearner(examples).ask(questions)],
    }
    print(json.dumps(answer, allow_nan=False))


def _limit_memory() -> None:
    """Lets a request that needs more memory end with an error. A lower limit from outside stays."""
    given = [each for each in resource.getrlimit(resource.RLIMIT_AS) if each != resource.RLIM_INFINITY]
    lowest = min([ADDRESS_SPACE, *given])
    resource.setrlimit(resource.RLIMIT_AS, (lowest, lowest))


def _example(entry: dict[str, Any]) -> Example:
    weight = _field(entry, "weight", int, float)
    if not isfinite(weight) or weight <= 0:
        raise ValueError("weight is not above zero")
    return Example(
        payee=_field(entry, "payee", str),
        booking=_booking(entry),
        label=_field(entry, "label", str),
        weight=weight,
    )


def _booking(entry: dict[str, Any]) -> Booking:
    return Booking(
        text=_field(entry, "text", str),
        out=_field(entry, "out", bool),
        size=_field(entry, "size", int),
    )


def _field(entry: dict[str, Any], name: str, *kinds: type) -> Any:
    """The value of a field. Its type must match exactly, because Python counts a bool as an int."""
    value = entry[name]
    if type(value) not in kinds:
        raise TypeError(f"{name} has another type")
    return value


if __name__ == "__main__":
    main()
