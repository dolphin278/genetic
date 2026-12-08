# The pycma side of bench/cmaes-reference.ts. Reads one JSON job per stdin line
# and writes one JSON result per stdout line. Run only through the .ts script
# (`python -I`, so nothing next to this file is importable).
#
# pycma 4.6.0 with its defaults plus: the box [-5, 5], the given start point,
# step size and seed, one run (no restarts). A run succeeds when a whole round
# holds a value <= target; evaluations are counted in whole rounds, as the
# library side counts them.
import json
import sys
import warnings

warnings.filterwarnings("ignore")

import cma  # noqa: E402
import numpy as np  # noqa: E402


def objective(job):
    name = job["fn"]
    d = job["d"]
    shift = np.array(job["shift"], dtype=float)
    scales = np.array(job["scales"], dtype=float)
    rotation = np.array(job["rotation"], dtype=float).reshape(d, d) if job["rotation"] else None

    def f(x):
        z = np.asarray(x, dtype=float) - shift
        if name == "rosenbrock":
            return float(np.sum(100.0 * (x[1:] - x[:-1] ** 2) ** 2 + (1.0 - x[:-1]) ** 2))
        if name == "rastrigin":
            return float(np.sum(z * z - 10.0 * np.cos(2.0 * np.pi * z) + 10.0))
        if rotation is not None:
            z = rotation.dot(z)
        return float(np.sum(scales * z * z))

    return f


def mirrored(f):
    """genetic/CMAES's boundary rule: reflect into [-5, 5] with period 20."""

    def g(x):
        t = np.mod(np.asarray(x, dtype=float) + 5.0, 20.0)
        return f(np.where(t > 10.0, 20.0 - t, t) - 5.0)

    return g


def run(job):
    f = objective(job)
    x0 = np.array(job["x0"], dtype=float)
    options = {"seed": job["seed"], "verbose": -9, "maxfevals": job["budget"]}
    if job["mirror"]:
        f = mirrored(f)  # the control: no pycma bound handling at all
    else:
        options["bounds"] = [-5, 5]
    es = cma.CMAEvolutionStrategy(x0, job["sigma"], options)
    success = False
    while not es.stop():
        xs = es.ask()
        values = [f(x) for x in xs]
        es.tell(xs, values)
        if min(values) <= job["target"]:
            success = True
            break
    return {
        "id": job["id"],
        "success": success,
        "evaluations": int(es.countevals),
        "stop": "target" if success else ",".join(sorted(es.stop().keys())),
        "f0": f(x0),
    }


def main():
    print(json.dumps({"cma": cma.__version__, "numpy": np.__version__, "python": sys.version.split()[0]}), flush=True)
    for line in sys.stdin:
        if line.strip():
            print(json.dumps(run(json.loads(line))), flush=True)


main()
