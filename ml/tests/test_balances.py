import json
import os
import re
import shutil
import subprocess
import sys
import unittest
from itertools import accumulate
from pathlib import Path
from tempfile import TemporaryDirectory

from fylgja_ml.balance_paths import MODEL

REQUEST = Path(__file__).with_name("balance-request.json").read_text()
FETCH_MODEL = Path(__file__).parents[1] / "fetch-model.sh"
SALARY = 280_000


def call(request: str, python: str = sys.executable) -> subprocess.CompletedProcess[str]:
    """Starts the program as the backend does and sends it the request."""
    return subprocess.run(
        [python, "-I", "-B", "-m", "fylgja_ml.balances"],
        input=request,
        check=False,
        capture_output=True,
        text=True,
        env={**os.environ, "OMP_NUM_THREADS": "1", "OPENBLAS_NUM_THREADS": "1"},
    )


class BalancesTest(unittest.TestCase):
    def ask(self, *series: list[int]) -> list[dict]:
        done = call(json.dumps({"version": 1, "series": series}))
        self.assertEqual(done.returncode, 0, done.stderr)
        return json.loads(done.stdout)["paths"]

    def assert_no_answer(self, done: subprocess.CompletedProcess[str]):
        self.assertNotEqual(done.returncode, 0)
        self.assertEqual(done.stdout, "")
        self.assertNotIn("No module named", done.stderr)

    def test_the_same_request_gives_the_same_paths_in_order(self):
        first, second = call(REQUEST), call(REQUEST)
        self.assertEqual(first.returncode, 0, first.stderr)
        self.assertEqual(first.stdout, second.stdout)
        answer = json.loads(first.stdout)
        self.assertEqual(set(answer), {"version", "model", "paths"})
        self.assertEqual((answer["version"], answer["model"]), (1, MODEL))
        self.assertEqual(len(answer["paths"]), 2)
        for path in answer["paths"]:
            self.assertEqual(set(path), {"low", "middle", "high"})
            for quantile in path.values():
                self.assertEqual([type(change) for change in quantile], [int] * 180)
            for low, middle, high in zip(path["low"], path["middle"], path["high"], strict=True):
                self.assertLessEqual(low, middle)
                self.assertLessEqual(middle, high)
            self.assertLess(path["low"][-1], path["high"][-1])

    def test_a_series_gets_the_same_path_alone_and_beside_another(self):
        both = json.loads(REQUEST)["series"]
        self.assertEqual([*self.ask(both[0]), *self.ask(both[1])], self.ask(*both))

    def test_a_balance_at_its_lowest_can_fall_further(self):
        [path] = self.ask([-1_000 * day for day in range(200)])
        self.assertLess(path["middle"][29], -20_000)

    def test_the_path_expects_the_next_salary_on_its_day(self):
        changes = [(SALARY if day % 30 == 0 else 0) - 9_000 for day in range(400)]
        [path] = self.ask(list(accumulate(changes)))
        # The next salary comes on day 420, which is the 21st day of the path.
        self.assertGreater(path["middle"][21] - path["middle"][18], SALARY / 2)

    def test_a_balance_that_never_changes_gives_a_path(self):
        [path] = self.ask([123_456] * 60)
        self.assertEqual(len(path["middle"]), 180)

    def test_bad_input_gives_no_answer(self):
        days = list(range(60))
        bad = {
            "another version": {"version": 2, "series": [days]},
            "no series": {"version": 1, "series": []},
            "too many series": {"version": 1, "series": [days] * 201},
            "a short series": {"version": 1, "series": [days[1:]]},
            "a long series": {"version": 1, "series": [[0] * 1025]},
            "a float": {"version": 1, "series": [[*days, 1.0]]},
            "a boolean": {"version": 1, "series": [[*days, True]]},
        }
        requests = {name: json.dumps(request) for name, request in bad.items()}
        for name, request in {**requests, "broken JSON": REQUEST[:-9]}.items():
            with self.subTest(name):
                self.assert_no_answer(call(request))

    def test_an_environment_without_the_model_gives_no_answer(self):
        with TemporaryDirectory() as folder:
            environment = Path(folder)
            (environment / "bin").mkdir()
            (environment / "bin" / "python").symlink_to(Path(sys.executable).resolve())
            (environment / "lib").symlink_to(Path(sys.prefix) / "lib")
            shutil.copy(Path(sys.prefix) / "pyvenv.cfg", environment)
            done = call(REQUEST, str(environment / "bin" / "python"))
        self.assert_no_answer(done)
        self.assertIn(folder, done.stderr)

    def test_the_answer_names_the_revision_that_the_script_fetches(self):
        [revision] = re.findall(r"^revision=([0-9a-f]{40})$", FETCH_MODEL.read_text(), re.MULTILINE)
        self.assertEqual(MODEL, f"chronos-3-mini@{revision[:8]}")


if __name__ == "__main__":
    unittest.main()
