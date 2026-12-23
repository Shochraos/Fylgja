import json
import os
import subprocess
import sys
import unittest

GOAL, NONE = "goal", "none"


def call(request: object) -> subprocess.CompletedProcess[str]:
    """Starts the program as the backend does and sends it the request."""
    return subprocess.run(
        [sys.executable, "-I", "-B", "-m", "fylgja_ml.goals"],
        input=json.dumps(request),
        check=False,
        capture_output=True,
        text=True,
        env={**os.environ, "OMP_NUM_THREADS": "1", "OPENBLAS_NUM_THREADS": "1"},
    )


def example(text: str, label: str, weight: float = 1) -> dict:
    return {"payee": text, "text": text, "out": True, "size": 14, "label": label, "weight": weight}


class GoalsTest(unittest.TestCase):
    def test_a_transfer_is_told_from_others_to_the_same_name_by_its_description_without_a_self_check(self):
        shops = [example(f"shop {name}", NONE) for name in ("north", "south", "east", "west", "old", "new")]
        examples = [*shops, example("jane doe holiday", GOAL, 2), example("jane doe household", NONE)]
        questions = [{"text": text, "out": True, "size": 15} for text in ("jane doe holiday italy", "jane doe household", "shop hill")]
        request = {"version": 1, "examples": examples, "questions": questions}
        first, second = call(request), call(request)
        self.assertEqual(first.returncode, 0, first.stderr)
        self.assertEqual(first.stdout, second.stdout)
        answer = json.loads(first.stdout)
        self.assertEqual(set(answer), {"version", "answers"})
        self.assertEqual([each["label"] for each in answer["answers"]], [GOAL, NONE, NONE])
        for each in answer["answers"]:
            self.assertTrue(0 <= each["confidence"] <= 1)

    def test_a_request_with_one_label_gives_no_answer(self):
        done = call({"version": 1, "examples": [example("shop", NONE)], "questions": []})
        self.assertNotEqual(done.returncode, 0)
        self.assertEqual(done.stdout, "")
        self.assertIn("examples need two labels", done.stderr)


if __name__ == "__main__":
    unittest.main()
