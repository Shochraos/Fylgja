"""Reads the bookings with a label that a model learns from and the bookings that it is asked about.

A request that does not have the agreed form ends the program with an error and without an answer.
"""

import json
from math import isfinite
from typing import Any, BinaryIO

from fylgja_ml.category_learner import Booking, Example
from fylgja_ml.requests import field

VERSION = 1
# A run for 500 examples with 100 labels fits when their texts share words.
# Texts of all different words would take several gigabytes.
ADDRESS_SPACE = 3 * 2**29


def read_learning_request(stream: BinaryIO) -> tuple[list[Example], list[Booking]]:
    """The examples, which hold at least two labels, and the questions."""
    request = json.load(stream)
    if field(request, "version", int) != VERSION:
        raise ValueError("unknown version")
    examples = [_example(each) for each in field(request, "examples", list)]
    questions = [_booking(each) for each in field(request, "questions", list)]
    if len({each.label for each in examples}) < 2:
        raise ValueError("examples need two labels")
    return examples, questions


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
