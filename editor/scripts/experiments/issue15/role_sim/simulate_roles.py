#!/usr/bin/env python3
"""Issue 15 role-separated behavioral SIMULATION, not independent LLM inference.

Uses pinned GitHub's event/step/hash schemas via imports from generate.py. CoAuthor
sees ONLY seed keywords + current text; writer knows scene narrative arc but not
future CoAuthor suggestions. Independent RNG streams for the two roles.
"""
import json, random, math, csv, sys, copy
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
from generate import SCENES, START, END, EXTRA, sha, hash_obj, stable_id, mark, pm_doc, step_for, old_targets, divide, canonical, validate_text_replay

SEED=20261115
N=30
QUESTION='최근 내 생각을 바꾼 작은 순간은 무엇인가요?'
WRITER_REFLECTION=[
 '그날 이후에는 같은 장면도 다른 각도에서 보려고 한다.',
 '지금 생각하면 내 첫 판단은 너무 빨랐던 것 같다.',
 '내가 알고 있다고 여긴 것 중 많은 부분은 추측이었다.',
 '이 일은 거창한 사건이 아니어서 오히려 오래 남았다.',
 '그 뒤로 작은 선택 앞에서 잠시 멈추는 습관이 생겼다.',
 '내가 할 수 있는 일은 정답을 선언하기보다 먼저 묻는 것이었다.',
 '완벽히 바뀐 것은 아니지만 예전처럼 단정하지는 않는다.',
 '처음에는 쑥스러웠지만 뒤늦게 그 뜻을 받아들였다.',
 '상대의 입장에서는 다른 결론이 나올 수도 있겠다고 생각했다.',
]
COAUTHOR_POOL=[
 '하지만 내 판단에 빠진 장면이 하나 있었다.',
 '그래서 처음 생각과는 다른 결론을 내리게 되었다.',
 '그 작은 선택은 조용한 전환점이 되었다.',
 '다른 사람의 속도는 내 기준으로 재단할 수 없었다.',
 '그 순간 나는 선의가 곧 좋은 결과를 뜻하지 않는다는 사실을 알았다.',
 '뒤늦게 돌아보니 문제는 사건보다 나의 해석에 있었다.',
 '마음속에 놓인 작은 돌 하나가 다른 방향으로 굴러갔다.',
 '말보다 잠깐의 기다림이 더 정확한 대답이었다.',
 '처음에는 모두를 위한 선택이라고 믿었지만 꼭 그렇지는 않았다.',
 '어쩌면 내가 고쳐야 할 것은 상황이 아니라 내 시선이었다.',
 '내가 붙인 이름과 실제 사람의 마음은 같지 않았다.',
 '그 장면을 다시 생각하자 확신보다 질문이 먼저 나왔다.',
 '결국 그날의 교훈은 작은 친절을 오래 기억하는 일이었다.',
 '다시 같은 순간을 만나도 전과 똑같이 행동하지는 않을 것이다.',
 '말하지 않은 이야기가 표정 사이에 남아 있었다.',
 '그러나 더 깊이 들여다보니 반대의 해석도 가능했다.',
 '그날의 일은 내게 하나의 거울처럼 남았다.',
 '그러므로 급하게 판단하지 않고 다음 행동을 고르기로 했다.',
 '이 선택이 옳다고 단정할 근거는 여전히 부족했다.',
 '무심한 행동 뒤에 예상하지 못한 사정이 숨어 있었다.',
]

class CoAuthor:
    def __init__(self,seed): self.rng=random.Random(seed)
    def propose(self, keywords, prefix):
        # No access to the writer's later plan, wanted length, selected answer or future text.
        # Consistent with current buttons.yaml: five one-sentence candidates, with leading space.
        words=set(prefix.split())
        pool=self.rng.sample(COAUTHOR_POOL,len(COAUTHOR_POOL))
        pool.sort(key=lambda x: (-sum(x.count(w) for w in keywords),self.rng.random()))
        options=pool[:5]
        return [(' ' if prefix else '')+v for v in options]

class Writer:
    def __init__(self, scene, seed):
        self.scene=SCENES[scene]
        self.rng=random.Random(seed)
        self.private_next=0
        place,incident,belief,observation,lesson=self.scene
        self.arc=[f'어제 {place}에서 {incident}.',f'나는 {belief}.',
                  f'그런데 {observation}.',f'그때 {lesson}.'] + self.rng.sample(WRITER_REFLECTION,5)
        self.preference=self.rng.choice(['metaphor','caution','argument','simple'])
    def write(self,prefix,upper,budget=38):
        if self.private_next>=len(self.arc): return ''
        sentence=self.arc[self.private_next]
        self.private_next+=1
        if sentence in prefix or len(prefix)+len(sentence)+(1 if prefix else 0)>upper-5: return ''
        return (' ' if prefix else '')+sentence
    def choose(self,proposals,prefix,upper):
        # Writer sees proposals only at call-time. Accept/reject depends on personal
        # preference, current stage and remaining length, not scripted final essay.
        if len(prefix)+min(map(len,proposals))>upper-8: return 'reject',None
        scores=[]
        for x in proposals:
            s= self.rng.random()*0.8
            if self.preference=='metaphor' and ('거울' in x or '돌' in x): s+=0.9
            if self.preference=='caution' and ('단정' in x or '부족' in x or '기다림' in x): s+=0.8
            if self.preference=='argument' and ('반대' in x or '해석' in x or '근거' in x): s+=0.8
            if self.preference=='simple' and len(x)<38: s+=0.4
            if x.strip() in prefix: s-=1.5
            scores.append(s)
        best=max(range(len(scores)),key=lambda i:scores[i])
        if scores[best]<0.6 or self.rng.random()<0.2: return 'reject',None
        return self.rng.choices(['exact','paraphrase','delete_later'],weights=[.53,.34,.13],k=1)[0],best
    def paraphrase(self,text):
        # Stable, grammatical clause substitutions rather than blindly replacing Korean particles.
        swaps=[('하지만', '그런데'), ('그 작은 선택', '그 선택'),
            ('처음에는', '처음엔'), ('결국', '돌아보면'),
            ('뒤늦게 돌아보니', '나중에 생각해 보니'),
            ('어쩌면 내가 고쳐야 할 것은', '어쩌면 고쳐야 할 것은'),
            ('그날의 일은', '그날 일은'),('조용한 전환점', '작은 전환점'),
            ('단정할 근거', '확신할 근거')]
        for a,b in swaps:
            if a in text:return text.replace(a,b,1)
        return text.replace('나는 ', '그때 나는 ',1) if '나는 ' in text else text


def simulate(index,long):
    rng=random.Random(SEED+index*89+(10000 if long else 0))
    calls=rng.randint(4,7) if long else rng.randint(3,4)
    lower,upper=(250,400) if long else (120,200)
    author=Writer(index%len(SCENES),SEED+index*119+17+(50000 if long else 0))
    co=CoAuthor(SEED+index*127+35+(70000 if long else 0))
    sid=stable_id('behavioral-long' if long else 'behavioral-short',index)
    seq=0; text=''; runs=[]; events=[];requests=[];groups=[]
    snaps=[{'seq':0,'text':'','doc':pm_doc([]),'doc_sha256':hash_obj(pm_doc([]))}]
    def emit(kind,payload):
        nonlocal seq
        seq+=1
        e=dict(event_id=stable_id('behavioral-event-L' if long else 'behavioral-event-S',index,seq),
          session_id=sid,seq=seq,ts=f'2026-11-15T10:{index%60:02d}:{seq%60:02d}Z',
          type=kind,payload=payload)
        e['content_sha256']=hash_obj(e)
        events.append(e)
        d=pm_doc(runs);snaps.append(dict(seq=seq,text=text,doc=d,doc_sha256=hash_obj(d)))
        return e
    def replace(old,new,origin,aid=None,after_ai=False,event_type='human_input',extra=None):
        nonlocal text
        assert text.endswith(old)
        before=text[:-len(old)] if old else text
        step=step_for(before,old,new,mark(origin,aid,after_ai))
        rem=len(old)
        while rem:
            x,m=runs.pop();assert len(x)<=rem, (x,old)
            rem-=len(x)
        if new:runs.append((new,mark(origin,aid,after_ai)))
        text=before+new
        payload=dict(steps=[step],chars=dict(inserted=len(new),deleted=len(old)))
        if aid:payload['suggestion_id']=aid
        if extra:payload.update(extra)
        return emit(event_type,payload)
    # Reader/writer starts with their own scene, not with an AI-generated final text.
    for ci in range(calls):
        start=seq
        manual=author.write(text,upper)
        if manual:replace('',manual,'human')
        base=seq
        req=stable_id('behavioral-request-L' if long else 'behavioral-request-S',index,ci)
        candidates=co.propose([author.scene[0],'변화'],text)
        action,chosen=author.choose(candidates,text,upper)
        choices=[{'text':x,'sha256':sha(x)} for x in candidates]
        ph=sha('\n'.join(candidates))
        requests.append(dict(request_id=req,suggestion_id=req,button_id='continue',stage='sentence',
                     output='continue',base_seq=base,context=text,candidates=choices,
                     proposed_sha256=ph,chosen_index=chosen))
        if action=='reject':
            emit('ai_reject',dict(suggestion_id=req,base_seq=base,proposed_sha256=ph))
            # Rejection may be followed by a human addition, but does not prespecify content.
            if rng.random()<.62:
                h=rng.choice(WRITER_REFLECTION)
                if h not in text and len(text)+len(h)+1<upper-5:replace('',(' ' if text else '')+h,'human')
        else:
            suggested=candidates[chosen]
            if len(text)+len(suggested)<upper-3:
                replace('',suggested,'ai',req,event_type='ai_accept',extra=dict(base_seq=base,
                        proposed_sha256=ph,candidate_index=chosen,candidate_sha256=choices[chosen]['sha256']))
                if action in ('paraphrase','delete_later'):
                    if action=='paraphrase':
                        replacement=author.paraphrase(suggested)
                        if len(text)-len(suggested)+len(replacement)<upper-2:
                            replace(suggested,replacement,'human',after_ai=True)
                    else:
                        replace(suggested,'','human',after_ai=True)
                        new=author.write(text,upper)
                        if new:replace('',new,'human')
            else:
                emit('ai_reject',dict(suggestion_id=req,base_seq=base,proposed_sha256=ph))
        groups.append(dict(index=ci,start_seq=start,end_seq=seq,request_id=req,action=action))
    # Writer continues *without* any CoAuthor consultation, until length constraints are met.
    for _ in range(18):
        if len(text)>=lower:break
        options=[author.write(text,upper),(' ' if text else '')+rng.choice(WRITER_REFLECTION)]
        for option in options:
            if option and option.strip() not in text and len(text)+len(option)<=upper:
                replace('',option,'human');break
        else: break
    # If writer still misses the minimum, retain as failure rather than silently fixing.
    assert lower<=len(text)<=upper,(index,long,len(text),calls,text)
    targets=old_targets(events,requests,seq)
    a=[dict(condition='A',session_id=sid,segment=i,start_seq=t['seq']-1,end_seq=t['end_seq'],request_ids=[t['suggestion_id']],anchor=t) for i,t in enumerate(targets)]
    buckets=divide(groups,min(5,len(groups)))
    blocks=[dict(condition='C' if long else 'B',session_id=sid,segment=i,
       start_seq=g[0]['start_seq'],end_seq=g[-1]['end_seq'] if i<len(buckets)-1 else seq,
       request_ids=[q['request_id'] for q in g]) for i,g in enumerate(buckets)]
    assert blocks[0]['start_seq']==0 and blocks[-1]['end_seq']==seq
    for i in range(len(blocks)-1):assert blocks[i]['end_seq']==blocks[i+1]['start_seq']
    for p in a+blocks:
        p.update(before_text=snaps[p['start_seq']]['text'],after_text=snaps[p['end_seq']]['text'],
           before_doc_sha256=snaps[p['start_seq']]['doc_sha256'],after_doc_sha256=snaps[p['end_seq']]['doc_sha256'],
           event_seqs=list(range(p['start_seq']+1,p['end_seq']+1)),rubric_version='adoption-v1',ratings=None)
    result=dict(session_id=sid,condition='C' if long else 'AB',story_index=index%len(SCENES),
       length=len(text),final_text=text,final_doc=snaps[-1]['doc'],final_doc_sha256=snaps[-1]['doc_sha256'],
       calls=calls,accepted=sum(e['type']=='ai_accept' for e in events),
       events=events,requests=requests,snapshots=snaps,a_targets=targets,a_packets=a,
       block_packets=blocks,seed=dict(protocol='keyword-adoption-v2',question=QUESTION,
       keywords=[author.scene[0],'변화'],intent=author.scene[4]),
       simulation_metadata=dict(writer_algorithm='stochastic contextual policy v1',coauthor_algorithm='candidate bank without future writer plan v1',independent_model_inference=False,real_human=False))
    validate_text_replay(result)
    return result

def run(out):
    out.mkdir(parents=True,exist_ok=True)
    all_sessions=[simulate(i,False) for i in range(N)]+[simulate(i,True) for i in range(N)]
    summary={}
    for arm in 'ABC':
        subset=[s for s in all_sessions if (s['condition']=='C')==(arm=='C')]
        pk=[p for s in subset for p in (s['a_packets'] if arm=='A' else s['block_packets'])]
        covered={(p['session_id'],rid) for p in pk for rid in p['request_ids']}
        summary[arm]=dict(sessions=len(subset),calls=sum(s['calls'] for s in subset),
           accepted=sum(s['accepted'] for s in subset),review_units=len(pk),
           request_ids_exposed=len(covered),min_chars=min(s['length'] for s in subset),
           max_chars=max(s['length'] for s in subset),replay_pass=True,ratings='NOT_MEASURED')
    with (out/'sessions.jsonl').open('w') as f:
        for s in all_sessions:f.write(canonical(s)+'\n')
    with (out/'review_packets.jsonl').open('w') as f:
        for s in all_sessions:
            for p in s['a_packets']+s['block_packets']:f.write(canonical(p)+'\n')
    (out/'summary.json').write_text(json.dumps(summary,ensure_ascii=False,indent=2)+'\n')
    (out/'manifest.json').write_text(json.dumps(dict(seed=SEED,sessions=len(all_sessions),kind='role_separated_stochastic_simulator_not_LLM',pinned_github_commit='6e681cf08dbd810872dc1cf646932f1b28b52a63',rubric='adoption-v1'),ensure_ascii=False,indent=2)+'\n')
    print(json.dumps(summary,ensure_ascii=False,indent=2))
if __name__=='__main__':run(Path(sys.argv[1]) if len(sys.argv)>1 else Path(__file__).resolve().parent/'data')
