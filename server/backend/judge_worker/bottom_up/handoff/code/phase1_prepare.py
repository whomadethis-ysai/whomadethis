"""Generate and freeze only invented synthetic packets and a 72-row offline schedule."""
import argparse,json,hashlib
from pathlib import Path
from datetime import datetime,timezone
from handoff_cli import CANDIDATES,core,generate,verify
from phase1_cases import CASES,build
from plan_schedule import schedule
from smoke import check_schema,SCHEMAS,ROOT
from collections import Counter
ARMS=('P-anchor','P-noexample')
MODELS={'M-0000000000000001':{'provider':'aws_bedrock','model_id':'global.amazon.nova-2-lite-v1:0','region':'ap-northeast-2'},'M-0000000000000002':{'provider':'aws_bedrock','model_id':'deepseek.v3.2','region':'us-east-1'}}
SETTINGS={'api':'bedrock_converse','streaming':False,'temperature':0,'max_output_tokens':8192,'timeout_ms':150000,'top_p':None,'reasoning_setting':None,'provider_seed':None,'structured_output':'off','automatic_retries':0,'max_parallel_calls':1}
APPROVAL='https://github.com/whomadethis-ysai/whomadethis/issues/106#issuecomment-7242855332'
RUN='synthetic-phase1-20261129-v2'

def sha(x): return hashlib.sha256(x).hexdigest()
def jsonbytes(x):return (json.dumps(x,ensure_ascii=False,sort_keys=True,indent=2)+'\n').encode()
def put(root,name,value):
    p=root/name;p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes(value if isinstance(value,bytes) else jsonbytes(value));return sha(p.read_bytes())
def prepare(root, frozen_at):
    root.mkdir(parents=True,exist_ok=False)
    units=[]; refs={}; answers={}; receipt_hashes={}
    for i,spec in enumerate(CASES,1):
        b,r,key=build(i,spec);u=f'U-{i:016x}';g=f'G-{i:016x}'; unitdir=f'cases/{u}'
        put(root,f'{unitdir}/b0.json',core.encode(b));receipt_hashes[u]=put(root,f'{unitdir}/receipt.json',r)
        hashes={}
        for c in CANDIDATES:
            raw=generate(c,b);verify(c,raw,b,r);assert check_schema(ROOT,SCHEMAS[c],json.loads(raw))
            hashes[c]=put(root,f'{unitdir}/{c}.json',raw)
        units.append({'opaque_unit_key':u,'opaque_document_cluster_key':g,'privacy_class':'synthetic','normalized_b0_sha256':sha(core.encode(b)),'packet_wire_sha256':hashes});answers[u]=key
    corpus={'schema':'cowrite-synthetic-phase1-corpus-v1','privacy_class':'synthetic','units':units,'receipt_hashes':receipt_hashes,'answer_key_sha256':put(root,'answer-key-private.json',answers),'note':'Invented B0 fixtures with synthetic legacy quote receipts. Not actual V1 exports, not participant data. Expert ranges are provisional design hypotheses frozen before calls.'}
    ch=put(root,'corpus-manifest.json',corpus)
    modelsettings={'models':MODELS,'call_settings':SETTINGS,'price_snapshot_status':'team_lead_must_bind_verified_rates_before_dispatch','budget_usd_ceiling':'3.00','budget_policy':'Reserve conservative per-call worst case including input/output, keep unknown billing reserved, stop before any dispatch that could exceed ceiling; no retry; record not_attempted.'}
    sh=put(root,'settings-and-model-allowlist.json',modelsettings)
    source={'run_id':RUN,'schedule_seed':7201,'repeats':1,'models':list(MODELS),'units':units}
    rows=list(schedule(source,ARMS));assert len(rows)==72 and len({r['schedule_id'] for r in rows})==72
    assert set(Counter((r['opaque_model_key'],r['presentation'],r['prompt_arm']) for r in rows).values())=={6}
    for row in rows: assert check_schema(ROOT,'schedule-row',row)
    sched=put(root,'schedule.jsonl',b''.join((json.dumps(r,ensure_ascii=False,sort_keys=True,separators=(',',':'))+'\n').encode() for r in rows))
    plan={'schema':'cowrite-judge-crossed-plan-v2','run_id':RUN,'frozen_at_utc':frozen_at,'schedule_seed':7201,'eligible_corpus_manifest_sha256':ch,'budget_usd_ceiling':'3.00','repeats':1,'candidate_levels':list(CANDIDATES),'prompt_levels':list(ARMS),'prompt_manifest_sha256':sha((ROOT/'prompts/prompt-manifest.json').read_bytes()),'settings_and_model_allowlist_sha256':sh,'schedule_sha256':sched,'privacy_approval_ref':APPROVAL+' (synthetic-only scope)','paid_run_approval_ref':APPROVAL,'private_only':True,'status':'approved','call_settings':SETTINGS,'planned_calls':72}
    assert check_schema(ROOT,'run-plan',plan);put(root,'run-plan.json',plan)
    print(json.dumps({'cases':6,'packets':18,'planned_calls':72,'provider_calls':0,'run_plan_sha256':sha((root/'run-plan.json').read_bytes())}))

def preflight(root):
    read=lambda name:json.loads((root/name).read_bytes())
    plan=read('run-plan.json');assert check_schema(ROOT,'run-plan',plan)
    corpus=read('corpus-manifest.json'); settings=read('settings-and-model-allowlist.json'); assert plan['eligible_corpus_manifest_sha256']==sha((root/'corpus-manifest.json').read_bytes()); assert plan['settings_and_model_allowlist_sha256']==sha((root/'settings-and-model-allowlist.json').read_bytes());assert plan['schedule_sha256']==sha((root/'schedule.jsonl').read_bytes());assert plan['prompt_manifest_sha256']==sha((ROOT/'prompts/prompt-manifest.json').read_bytes());assert corpus['answer_key_sha256']==sha((root/'answer-key-private.json').read_bytes())
    assert plan['status']=='approved' and plan['paid_run_approval_ref']==APPROVAL and plan['planned_calls']==72 and plan['call_settings']==SETTINGS and settings['call_settings']==SETTINGS and settings['models']==MODELS and plan['budget_usd_ceiling']=='3.00' and settings['budget_usd_ceiling']=='3.00' and plan['prompt_levels']==list(ARMS) and plan['repeats']==1
    pm=json.loads((ROOT/'prompts/prompt-manifest.json').read_bytes())
    for a in ARMS: assert sha((ROOT/'prompts'/pm['arms'][a]['file']).read_bytes())==pm['arms'][a]['sha256']
    units=corpus['units'];assert len(units)==6 and all(u['privacy_class']=='synthetic' for u in units)
    for u in units:
        d=root/'cases'/u['opaque_unit_key'];b=json.loads((d/'b0.json').read_bytes());r=json.loads((d/'receipt.json').read_bytes());assert sha((d/'receipt.json').read_bytes())==corpus['receipt_hashes'][u['opaque_unit_key']];assert sha(core.encode(b))==u['normalized_b0_sha256'] and r['source_kind']=='synthetic-phase1-fixture-only';
        for c in CANDIDATES:
            raw=(d/f'{c}.json').read_bytes();assert sha(raw)==u['packet_wire_sha256'][c];verify(c,raw,b,r);assert check_schema(ROOT,SCHEMAS[c],json.loads(raw))
    source={'run_id':plan['run_id'],'schedule_seed':plan['schedule_seed'],'repeats':1,'models':list(MODELS),'units':units}
    rows=[json.loads(line) for line in (root/'schedule.jsonl').read_bytes().splitlines()];assert rows==list(schedule(source,ARMS));assert len(rows)==72
    for row in rows:assert check_schema(ROOT,'schedule-row',row)
    print(json.dumps({'offline_preflight':'pass','provider_calls':0,'rows':len(rows),'dispatch_blocker':'team lead must bind verified price snapshot and perform provider preflight; this package has no provider caller'}))

def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('command',choices=['prepare','preflight']);p.add_argument('directory',type=Path);p.add_argument('--frozen-at-utc');a=p.parse_args()
    if a.command=='prepare':prepare(a.directory,a.frozen_at_utc or datetime.now(timezone.utc).isoformat(timespec='seconds').replace('+00:00','Z'))
    else:preflight(a.directory)
if __name__=='__main__':main()
