import json
import os
import random
import resource
import subprocess
import sys
import unittest
from hashlib import sha256
from pathlib import Path

from fylgja_ml.confidence_limits import limit

REQUEST = Path(__file__).with_name("category-request.json").read_text()
KINDS = {
    "groceries": "bakery fresh bread and rolls",
    "energy": "powerworks monthly electricity supply",
    "travel": "railway train ticket booking",
}


def call(request: str, address_space: int | None = None) -> subprocess.CompletedProcess[str]:
    """Starts the program as the backend does and sends it the request, if wanted with a hard limit on its address space."""

    def bound() -> None:
        if address_space is not None:
            resource.setrlimit(resource.RLIMIT_AS, (address_space, address_space))

    return subprocess.run(
        [sys.executable, "-I", "-B", "-m", "fylgja_ml.categories"],
        input=request,
        check=False,
        capture_output=True,
        text=True,
        preexec_fn=bound,
        env={**os.environ, "OMP_NUM_THREADS": "1", "OPENBLAS_NUM_THREADS": "1"},
    )


def example(payee: str, text: str, label: str, weight: float = 1, out: bool = True) -> dict:
    return {
        "payee": payee,
        "text": text,
        "out": out,
        "size": 12,
        "label": label,
        "weight": weight,
    }


def question(text: str) -> dict:
    return {"text": text, "out": True, "size": 12}


def group(payee: str) -> int:
    return int(sha256(payee.encode()).hexdigest(), 16) % 5


class CategoriesTest(unittest.TestCase):
    def ask(self, examples: list[dict], questions: list[dict]) -> dict:
        request = {"version": 1, "examples": examples, "questions": questions}
        done = call(json.dumps(request))
        self.assertEqual(done.returncode, 0, done.stderr)
        return json.loads(done.stdout)

    def test_the_same_request_gives_the_same_answer_for_every_question(self):
        first, second = call(REQUEST), call(REQUEST)
        self.assertEqual(first.returncode, 0, first.stderr)
        self.assertEqual(first.stdout, second.stdout)
        answer = json.loads(first.stdout)
        self.assertEqual(set(answer), {"version", "limits", "answers"})
        self.assertEqual(answer["version"], 1)
        self.assertEqual(
            [each["label"] for each in answer["answers"]],
            ["groceries", "energy", "travel"],
        )
        for each in answer["answers"]:
            self.assertTrue(0 <= each["confidence"] <= 1)

    def test_payees_that_are_easy_to_tell_apart_reach_the_set_limit(self):
        examples = [example(f"{label} {number}", f"{words} {number}", label) for label, words in KINDS.items() for number in range(20)]
        questions = [question(f"{words} 99") for words in KINDS.values()]
        answer = self.ask(examples, questions)
        self.assertEqual([each["label"] for each in answer["answers"]], list(KINDS))
        self.assertIsInstance(answer["limits"]["set"], float)
        self.assertLessEqual(answer["limits"]["suggest"], answer["limits"]["set"])
        for each in answer["answers"]:
            self.assertGreaterEqual(each["confidence"], answer["limits"]["set"])

    def test_labels_at_random_give_no_limit(self):
        chance = random.Random(1)
        examples = [
            example(f"payee {number}", f"{words} {number}", chance.choice([*KINDS])) for words in KINDS.values() for number in range(20)
        ]
        answer = self.ask(examples, [question("bakery")])
        self.assertEqual(answer["limits"], {"set": None, "suggest": None})

    def test_the_refund_of_a_shop_does_not_count_as_an_unseen_payee(self):
        chance = random.Random(1)
        examples = []
        for number in range(100):
            shop, label = "".join(chance.choices("abcdefghijklmnopqrstuvwxyz", k=16)), chance.choice([*KINDS])
            examples.append(example(shop, shop, label))
            if number % 5 == 0:
                examples.append(example(shop, shop, label, out=False))
        # The categories are drawn at random, so the model can only be right about shops that it has learned.
        answer = self.ask(examples, [question("shop")])
        self.assertEqual(answer["limits"], {"set": None, "suggest": None})

    def test_the_weight_decides_between_the_categories_of_one_payee(self):
        rest = [example(f"{label} {number}", f"{KINDS[label]} {number}", label) for label in ("groceries", "energy") for number in range(5)]
        for likelier, other in (("groceries", "energy"), ("energy", "groceries")):
            with self.subTest(likelier=likelier):
                both = [
                    example("department store", "department store", likelier, 0.8),
                    example("department store", "department store", other, 0.2),
                ]
                answer = self.ask(rest + both, [question("department store")])
                self.assertEqual(answer["answers"][0]["label"], likelier)

    def test_a_group_whose_training_part_has_one_category_gives_no_answers(self):
        names = [f"payee {number}" for number in range(200)]
        inside = [name for name in names if group(name) == 0][:6]
        outside = [name for name in names if group(name) != 0][:19]
        examples = [example(name, name, "groceries") for name in inside[1:] + outside]
        examples.append(example(inside[0], inside[0], "energy"))
        # The 19 answers of the other groups are too few for a limit. Six more would be enough for one.
        answer = self.ask(examples, [question("payee")])
        self.assertEqual(answer["limits"], {"set": None, "suggest": None})
        self.assertEqual(len(answer["answers"]), 1)

    def test_a_request_that_needs_too_much_memory_gives_no_answer(self):
        good = json.loads(REQUEST)
        # The parts of a word of this length take about 2 GB.
        done = call(json.dumps({**good, "questions": [question("a" * 12_000_000)]}))
        self.assertNotEqual(done.returncode, 0)
        self.assertEqual(done.stdout, "")
        self.assertIn("MemoryError", done.stderr)

    def test_a_lower_limit_from_outside_stays(self):
        done = call(REQUEST, address_space=1024 * 1024 * 1024)
        self.assertEqual(done.returncode, 0, done.stderr)

    def test_bad_input_gives_no_answer(self):
        good = json.loads(REQUEST)
        first = good["examples"][0]
        bad = {
            "another version": {**good, "version": 2},
            "a missing list": {"version": 1, "examples": good["examples"]},
            "a missing field": {**good, "questions": [{"text": "x", "out": True}]},
            "a field of another type": {**good, "examples": [{**first, "out": "no"}]},
            "one category": {**good, "examples": good["examples"][:8]},
        }
        requests = {name: json.dumps(request) for name, request in bad.items()}
        for name, request in {**requests, "broken JSON": REQUEST[:-9]}.items():
            with self.subTest(name):
                done = call(request)
                self.assertNotEqual(done.returncode, 0)
                self.assertEqual(done.stdout, "")
                self.assertNotIn("No module named", done.stderr)


class LimitTest(unittest.TestCase):
    """The limit has more cases than a request can bring about on purpose."""

    def test_the_wrong_answer_may_be_the_last_of_a_hundred(self):
        sure = [1 - number / 1000 for number in range(101)]
        right = [True] * 99 + [False, False]
        self.assertEqual(limit(sure, right, [1] * 101, 0.99, 20), sure[99])

    def test_answers_with_the_same_confidence_stand_or_fall_together(self):
        sure = [0.9] * 20 + [0.5, 0.5]
        for pair in ([True, False], [False, True]):
            right = [True] * 20 + pair
            self.assertEqual(limit(sure, right, [1] * 22, 0.99, 20), 0.9)
            self.assertEqual(limit(sure, right, [1] * 22, 0.95, 20), 0.5)

    def test_answers_count_by_their_weight(self):
        sure = [1 - number / 1000 for number in range(60)]
        right = [True] * 60
        self.assertEqual(limit(sure[:40], right[:40], [0.5] * 40, 0.99, 20), sure[39])
        self.assertIsNone(limit(sure[:39], right[:39], [0.5] * 39, 0.99, 20))
        self.assertEqual(limit(sure, right, [1 / 3] * 60, 0.99, 20), sure[59])
        half_wrong = [True] * 20 + [False]
        self.assertEqual(limit(sure[:21], half_wrong, [1] * 20 + [0.2], 0.99, 20), sure[20])


if __name__ == "__main__":
    unittest.main()
