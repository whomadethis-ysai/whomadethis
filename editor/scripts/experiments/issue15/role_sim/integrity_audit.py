#!/usr/bin/env python3
"""Reproducibility and event-provenance checks for synthetic study."""
import json, hashlib, csv
from pathlib import Path
from generate import sha, hash_obj, old_targets, validate_text_replay
ROOT=Path(__file__).resolve().parent
D=ROOT/'data'
sessions=[json.loads(t) for t in (D/'sessions.jsonl').read_text().splitlines() if t]
assert len(sessions)==60
short=[s for s in sessions if s['condition']=='AB'];long=[s for s in sessions if s['condition']=='C']
assert len(short)==len(long)==30
summary=json.loads((D/'summary.json').read_text())
call_total=0;ev_total=0;reviews=0
for s in sessions:
 validate_text_replay(s)
 assert s['final_doc_sha256']==hash_obj(s['final_doc'])
 assert s['length']==len(s['final_text'])
 lo,hi=(120,200) if s['condition']=='AB' else (250,400)
 assert lo<=s['length']<=hi
 reqs=s['requests'];ev=s['events']; snaps=s['snapshots'];requests={r['request_id']:r for r in reqs}
 assert len(reqs)==s['calls']
 assert [e['seq'] for e in ev]==list(range(1,len(ev)+1))
 assert len(snaps)==len(ev)+1
 for r in reqs:
  options=r['candidates'];assert len(options)==5
  assert all(sha(c['text'])==c['sha256'] for c in options)
  assert sha('\n'.join(c['text'] for c in options))==r['proposed_sha256']
 for e in ev:
  assert hash_obj({k:e[k] for k in ('event_id','session_id','seq','ts','type','payload')})==e['content_sha256']
  if e['type']=='ai_accept':
   rid=e['payload']['suggestion_id'];r=requests[rid];idx=e['payload']['candidate_index']
   assert e['payload']['candidate_sha256']==r['candidates'][idx]['sha256']
   assert e['payload']['proposed_sha256']==r['proposed_sha256']
   assert e['payload']['base_seq']==r['base_seq']
 assert s['a_targets']==old_targets(ev,reqs,len(ev))
 assert len(s['a_packets'])<=5
 groups=s['block_packets'];assert 1<=len(groups)<=5
 assert groups[0]['start_seq']==0 and groups[-1]['end_seq']==len(ev)
 assert sum(g['end_seq']-g['start_seq'] for g in groups)==len(ev)
 assert all(groups[i]['end_seq']==groups[i+1]['start_seq'] for i in range(len(groups)-1))
 ids=[rid for p in groups for rid in p['request_ids']]
 assert len(ids)==len(reqs) and set(ids)==set(requests)
 assert all(p['after_doc_sha256']==snaps[p['end_seq']]['doc_sha256'] for p in groups)
 call_total+=len(reqs);ev_total+=len(ev);reviews+=len(groups)
blind=(D/'blinded_judge_inputs.jsonl').read_text()
assert '"arm"' not in blind and '"condition"' not in blind
assert len((D/'manual_gpt_judgments.json').read_text())>1000
checks={
 'status':'PASS_PYTHON_EVENT_AND_TEXT_REPLAY',
 'sessions':60,'short_sessions':30,'long_sessions':30,
 'requests_total':call_total,'events_total':ev_total,
 'full_history_review_units':reviews,
 'candidate_hashes_verified':True,'event_hashes_verified':True,
 'all_request_ids_covered_in_BC':True,'all_document_steps_text_replayed':True,
 'original_A_selection_parity_python':True,
 'true_sdk_replay_this_session':'NOT_RUN_IN_THIS_CONTAINER',
 'backend_parity_this_session':'NOT_RUN_IN_THIS_CONTAINER',
 'independent_model_calls':0,
 'sha256':{p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(D.glob('*')) if p.is_file() and p.name!='integrity_audit.json'}
}
(D/'integrity_audit.json').write_text(json.dumps(checks,ensure_ascii=False,indent=2)+'\n')
print(json.dumps({k:v for k,v in checks.items() if k!='sha256'},ensure_ascii=False,indent=2))
