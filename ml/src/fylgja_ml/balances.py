"""Reads one JSON request with daily balances from standard input and writes their likely paths to standard output.

A request that does not have the agreed form ends the program with an error and without an answer.
"""

import json
import sys
from dataclasses import asdict
from typing import Any

from fylgja_ml.balance_paths import MODEL, likely_paths
from fylgja_ml.requests import field, limit_memory

VERSION = 1
# PyTorch and the model take about 1.5 GB of it.
ADDRESS_SPACE = 2 * 2**30
MOST_SERIES = 200
FEWEST_DAYS = 60
# The model is less accurate with a longer history.
MOST_DAYS = 1024


def main() -> None:
    limit_memory(ADDRESS_SPACE)
    request = json.load(sys.stdin.buffer)
    if field(request, "version", int) != VERSION:
        raise ValueError("unknown version")
    series = field(request, "series", list)
    if not 1 <= len(series) <= MOST_SERIES:
        raise ValueError("wrong number of series")
    paths = likely_paths([_balances(each) for each in series])
    answer = {"version": VERSION, "model": MODEL, "paths": [asdict(each) for each in paths]}
    print(json.dumps(answer, allow_nan=False))


def _balances(entry: Any) -> list[int]:
    if type(entry) is not list or any(type(balance) is not int for balance in entry):
        raise TypeError("a series is not a list of whole numbers")
    if not FEWEST_DAYS <= len(entry) <= MOST_DAYS:
        raise ValueError("wrong number of days")
    return entry


if __name__ == "__main__":
    main()
