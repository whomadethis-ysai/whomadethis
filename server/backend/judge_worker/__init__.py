"""Judge worker shell (study only; contract 2.29.0, shell design draft sections 2-6).

One process, one session at a time. The main thread orders everything (judge_worker.session);
the only concurrency is the converse threads (two per model). The Node child (#95, ipc-v1)
builds packets and validates answers; this shell owns the queue, lease, fencing, budget, the
paid call, the raw answers and the single publish. `python -m judge_worker [--once]`.
"""
