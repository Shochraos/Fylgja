"""Learns the user's categories from one JSON request on standard input and writes one JSON answer to standard output."""

import json
import sys
from dataclasses import asdict

from fylgja_ml.category_learner import CategoryLearner
from fylgja_ml.confidence_limits import find_limits
from fylgja_ml.learning_request import ADDRESS_SPACE, VERSION, read_learning_request
from fylgja_ml.requests import limit_memory


def main() -> None:
    limit_memory(ADDRESS_SPACE)
    examples, questions = read_learning_request(sys.stdin.buffer)
    answer = {
        "version": VERSION,
        "limits": asdict(find_limits(examples)),
        "answers": [asdict(each) for each in CategoryLearner(examples).ask(questions)],
    }
    print(json.dumps(answer, allow_nan=False))


if __name__ == "__main__":
    main()
