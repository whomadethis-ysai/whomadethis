#!/usr/bin/env python3
"""Rule-based BLINDED evidence-coverage + rating sensitivity study.
The three 'judges' are algorithms, not independent LLM calls or human raters.
Do not infer rubric validity or psychological ownership. Input packets are
replay-verified by simulate_roles.py.
"""
from pathlib import Path
import json, csv, random, math, re, difflib, statistics
from collections import defaultdict, Counter

HERE=Path(__file__).resolve().parent
DAT=HERE/'data';DAT.mkdir(exist_ok=True)
sessions={x['session_id']:x for x in map(json.loads,(DAT/'sessions.jsonl').open())}
DIMS=('content','structure','expression','word')
CUES={
 'structure': ('하지만','그런데','그러나','그래서','그러므로','돌아보면','처음에는','어쩌면','다시','그 순간','그날의 교훈','문제는','고쳐야 할'),
 'expression': ('거울','돌 하나','전환점','표정 사이','속도는 내 기준','재단','말보다','돌아갔다','선의가','작은 선택','답이었다','단정'),
}

def canon_tokens(txt):
    return re.findall(r'[가-힣]{2,}|[A-Za-z]{2,}',txt)

def ngrams(t,n):
    t=re.sub(r'\s+','',t)
    return set(t[i:i+n] for i in range(max(len(t)-n+1,0)))

def novel(txt,before):
    ta=ngrams(txt,3); tb=ngrams(before,3)
    return len(ta-tb)/len(ta) if ta else 0

def assessable(text,before,dimension,judge):
    s=text.strip()
    if not s:return False
    if dimension=='word': return len(canon_tokens(s))>= (3 if judge=='conservative' else 2)
    if dimension=='content':return len(s)>=15 and novel(s,before)>= (0.57 if judge=='conservative' else 0.35)
    if dimension=='structure':
        cues=sum(t in s for t in CUES['structure'])
        return cues>= (2 if judge=='conservative' else 1)
    if dimension=='expression':
        found=sum(t in s for t in CUES['expression'])
        return found >= (2 if judge=='conservative' else 1)
    raise KeyError(dimension)

def added_text(before,after):
    matcher=difflib.SequenceMatcher(a=before,b=after,autojunk=False)
    return ' '.join(after[j1:j2] for op,i1,i2,j1,j2 in matcher.get_opcodes() if op in ('replace','insert'))

def retention(original,addition,judge):
    a=original.strip();b=addition.strip()
    if not b or not a:return 0.
    if a in b:return 1.
    if judge=='conservative':
        tri=ngrams(a,4); trb=ngrams(b,4)
        return len(tri&trb)/max(1,len(tri))
    if judge=='lexical':
        aa=set(canon_tokens(a));bb=set(canon_tokens(b))
        return len(aa&bb)/max(1,len(aa))
    # partially paraphrased phrases measured via char alignment
    matcher=difflib.SequenceMatcher(a=a,b=b,autojunk=False)
    return sum(sz for _,_,sz in matcher.get_matching_blocks())/len(a)

def grade(r,judge):
    thresholds={'contextual':(.1,.27,.48,.8),'conservative':(.16,.36,.62,.91),'lexical':(.09,.24,.55,.82)}[judge]
    return str(1+sum(r>=v for v in thresholds))

def assemble_evidence(s,p):
    reqs={r['request_id']:r for r in s['requests']}
    evs=[e for e in s['events'] if e['seq'] in p['event_seqs']]
    accepts={e['payload']['suggestion_id']:e for e in evs if e['type']=='ai_accept'}
    rows=[]
    for rid in p['request_ids']:
        req=reqs[rid]
        a=accepts.get(rid)
        if a:
            ix=a['payload']['candidate_index']
            rows.append({'request_id':rid,'accepted':True,'proposal':req['candidates'][ix]['text'],
                         'candidates':[v['text'] for v in req['candidates']],
                         'base_text':req['context']})
        else:
            rows.append({'request_id':rid,'accepted':False,'proposal':None,
                         'candidates':[v['text'] for v in req['candidates']],
                         'base_text':req['context']})
    return rows

JUDGES=('contextual','conservative','lexical')
records=[];blind=[]
for s in sessions.values():
    for p in ((s['a_packets'] if s['condition']=='AB' else [])+s['block_packets']):
        evidence=assemble_evidence(s,p)
        addition=added_text(p['before_text'],p['after_text'])
        # two evidence scopes: actually selected suggestions; all five shown candidates
        for scope in ('selected_only','all_visible_candidates'):
            for judge in JUDGES:
                ratings={};proof={}
                for dim in DIMS:
                    candidates=[]; accepted=[]
                    for q in evidence:
                        selected=([q['proposal']] if q['accepted'] else [])
                        exposed=(selected if scope=='selected_only' else q['candidates'])
                        for sent in exposed:
                            if assessable(sent,q['base_text'],dim,judge):
                                candidates.append(sent)
                                if q['accepted'] and sent==q['proposal']:
                                    accepted.append(sent)
                    if not candidates:
                        ratings[dim]='not_applicable';proof[dim]={'basis':'No evaluable candidate under this rubric heuristic','quote':None};continue
                    if not accepted:
                        # Rejected proposals are observable, but inspiration without exact insertion is uncertain.
                        # A '1' when no accepted proposals is a mechanical acceptance assessment, not human perception.
                        ratings[dim]='1'
                        proof[dim]={'basis':'no directly accepted item-specific proposal','quote':candidates[0].strip()}
                        continue
                    # Group-level, not mean of per-event scores: compare total accepted text evidence
                    # against the whole before/after *net change*. Multiple accepted segments are concatenated.
                    total=' '.join(a.strip() for a in accepted)
                    confidence=retention(total,addition,judge)
                    ratings[dim]=grade(confidence,judge)
                    proof[dim]={'basis':f'{judge} net-insertion retention={confidence:.3f}', 'quote':accepted[0].strip()}
                records.append(dict(session_id=s['session_id'],arm=p['condition'],packet=p['segment'],
                    scope=scope,judge=judge,ratings=ratings,proof=proof,accepted=len([e for e in evidence if e['accepted']]),calls=len(evidence)))
        blind.append(dict(review_id=f'{s["session_id"]}:{p["segment"]}',session_id=s['session_id'],
                          before=p['before_text'],after=p['after_text'],proposals=[{'shown':[z.strip() for z in q['candidates']],
                          'selected':q['proposal'],'base':q['base_text']} for q in evidence]))

with (DAT/'judge_outputs.jsonl').open('w') as f:
    for r in records:f.write(json.dumps(r,ensure_ascii=False,sort_keys=True)+'\n')
rr=random.Random(20261115);rr.shuffle(blind)
with (DAT/'blinded_judge_inputs.jsonl').open('w') as f:
    for r in blind:f.write(json.dumps(r,ensure_ascii=False,sort_keys=True)+'\n')

agg={}
for scope in ['selected_only','all_visible_candidates']:
    agg[scope]={}
    for arm in 'ABC':
        subset=[r for r in records if r['arm']==arm and r['scope']==scope and r['judge']=='contextual']
        session_cov=defaultdict(lambda:{d:False for d in DIMS}); counts=Counter()
        for r in subset:
            for d in DIMS:
                if r['ratings'][d]!='not_applicable':
                    session_cov[r['session_id']][d]=True;counts[d]+=1
        complete=sum(all(v.values()) for v in session_cov.values())
        if len(session_cov)<30:complete +=0
        n_packets=len(subset)
        agg[scope][arm]={'sessions':30,'review_packets':n_packets,'all_4_per_session':complete,
            'all_4_fraction':round(complete/30,4),
            'packet_applicability':{d:round(counts[d]/n_packets,4) for d in DIMS},
            'session_applicability':{d:sum(s[d] for s in session_cov.values()) for d in DIMS}}
        # kappa of two implementations; *not* inter-rater reliability
        for d in DIMS:
            r0=sorted([r for r in records if r['arm']==arm and r['scope']==scope and r['judge']=='contextual'],key=lambda r:(r['session_id'],r['packet']))
            r1=sorted([r for r in records if r['arm']==arm and r['scope']==scope and r['judge']=='conservative'],key=lambda r:(r['session_id'],r['packet']))
            x=[r['ratings'][d] for r in r0];y=[r['ratings'][d] for r in r1]
            agreement=sum(a==b for a,b in zip(x,y))/len(x)
            agg[scope][arm].setdefault('judge_heuristic_agreement',{})[d]=round(agreement,4)

# session-level paired bootstrap: B-A (same 30 sessions). Note: only procedure/heuristic comparison.
obs={r['session_id']:r for r in records if r['arm']=='B' and r['scope']=='selected_only' and r['judge']=='contextual'}
# The above dict intentionally loses multiple packets: aggregated per-session below.
def session_cover(arm,scope='selected_only',judge='contextual'):
    out={}
    for r in records:
        if r['arm']!=arm or r['scope']!=scope or r['judge']!=judge:continue
        cur=out.setdefault(r['session_id'],set())
        for d,v in r['ratings'].items():
            if v!='not_applicable':cur.add(d)
    return out
ca=session_cover('A');cb=session_cover('B');cc=session_cover('C')
pairs=sorted(k for k,s in sessions.items() if s['condition']=='AB')
assert set(ca)<=set(pairs) and set(cb)==set(pairs)
delta=[int(len(cb.get(x,set()))==4)-int(len(ca.get(x,set()))==4) for x in pairs]
rand=random.Random(407)
boot=[sum(rand.choice(delta) for _ in delta)/len(delta) for _ in range(4000)]
boot.sort();
agg['paired_B_minus_A_selected_only_all4']={'difference':round(sum(delta)/len(delta),4),
    'bootstrap_95pct':[round(boot[100],4),round(boot[3900],4)],'note':'synthetic-scripted clustered bootstrap, not empirical CI'}
(DAT/'coverage_sensitivity_summary.json').write_text(json.dumps(agg,ensure_ascii=False,indent=2)+'\n')
print(json.dumps(agg,ensure_ascii=False,indent=2))
