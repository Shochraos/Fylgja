"""Asks the ready-trained Chronos-3 mini model how balances are likely to go on."""

import sys
import warnings
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path

import numpy
import torch
from chronos import Chronos3Pipeline
from transformers.utils import logging

# The first letters of the revision that ml/fetch-model.sh fetches.
MODEL = "chronos-3-mini@beab35ff"
MODEL_FOLDER = Path(sys.prefix) / "share" / "chronos-3-mini"
DAYS = 180
LEVELS = [0.1, 0.5, 0.9]


@dataclass(frozen=True)
class BalancePath:
    """The change since the last known balance on each of the next days: a low, a middle and a high one."""

    low: list[int]
    middle: list[int]
    high: list[int]


def likely_paths(series: Sequence[Sequence[int]]) -> list[BalancePath]:
    """One path per series, in their order. A path does not depend on the other series."""
    warnings.simplefilter("ignore")
    logging.set_verbosity_error()
    logging.disable_progress_bar()
    torch.set_num_threads(1)
    torch.manual_seed(0)
    model = Chronos3Pipeline.from_pretrained(MODEL_FOLDER, device_map="cpu", local_files_only=True)
    # The model treats a lowest balance of 0 as a floor, so every series is moved to a lowest balance of 1.
    offsets = [1 - min(balances) for balances in series]
    quantiles, _ = model.predict_quantiles(
        [
            numpy.array([balance + offset for balance in balances], dtype=numpy.float32)
            for balances, offset in zip(series, offsets, strict=True)
        ],
        prediction_length=DAYS,
        quantile_levels=LEVELS,
        # Series in one batch change each other's figures by rounding, and many long ones do not fit into the memory limit.
        batch_size=1,
        # With these two switched on, the series of a batch change each other's path and no balance falls below its lowest.
        cross_learning=False,
        clip_nonnegative=False,
    )
    return [_path(answer[0].tolist(), balances[-1] + offset) for answer, balances, offset in zip(quantiles, series, offsets, strict=True)]


def _path(days: list[list[float]], last: int) -> BalancePath:
    # The library does not promise that the levels are in order.
    ordered = [sorted(round(balance - last) for balance in day) for day in days]
    low, middle, high = (list(level) for level in zip(*ordered, strict=True))
    return BalancePath(low, middle, high)
