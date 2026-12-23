"""Learns what the user does with their bookings, by label, from bookings with a label and answers for others."""

from collections.abc import Sequence
from dataclasses import dataclass

import numpy
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression


@dataclass(frozen=True)
class Booking:
    text: str
    out: bool
    size: int


@dataclass(frozen=True)
class Example:
    payee: str
    booking: Booking
    label: str
    weight: float


@dataclass(frozen=True)
class Answer:
    label: str
    confidence: float


def tokens(booking: Booking) -> list[str]:
    """The direction, the size of the amount, the words and their parts of 2 to 4 letters."""
    found = ["dir=out" if booking.out else "dir=in", f"amt={booking.size}"]
    for word in booking.text.split():
        found.append(f"w={word}")
        padded = f" {word} "
        for length in (2, 3, 4):
            starts = range(len(padded) - length + 1)
            found += [f"c={padded[start : start + length]}" for start in starts]
    return found


class CategoryLearner:
    """A model trained on examples of at least two categories."""

    def __init__(self, examples: Sequence[Example]):
        # Single precision takes less time and memory in training and gave the same answers.
        self._vectorizer = TfidfVectorizer(analyzer=tokens, sublinear_tf=True, dtype=numpy.float32)
        self._model = LogisticRegression(alpha=0.01, max_iter=1000)
        self._model.fit(
            self._vectorizer.fit_transform([each.booking for each in examples]),
            [each.label for each in examples],
            sample_weight=[each.weight for each in examples],
        )

    def ask(self, bookings: Sequence[Booking]) -> list[Answer]:
        """The likeliest category of each booking, in the order of the bookings."""
        if not bookings:
            return []
        shares = self._model.predict_proba(self._vectorizer.transform(bookings))
        labels = self._model.classes_[shares.argmax(axis=1)]
        return [Answer(str(label), float(confidence)) for label, confidence in zip(labels, shares.max(axis=1), strict=True)]
