"""The Judge methods a JOB may name (JOB.method, part of its job_key). No dependencies, so the
deploy job's plain python3 can import it (scripts/render_taskdef.py).

  judge-v1-2x2              the V1 Evidence Packet and JUDGE_PROMPT_V1.md, 2 models x 2 repeats
  judge-b6-pnoexample-2x2   the frozen B6 Evidence Packet (judge_worker/bottom_up, vendored) and
                            the P-noexample prompt, 2 models x 2 repeats (#106 decision 11/29)

app/judge_job.py METHOD / METHOD_B6 / SUPPORTED_METHODS are these two (tests/test_judge_job.py).
"""

JUDGE_METHODS = ("judge-v1-2x2", "judge-b6-pnoexample-2x2")
