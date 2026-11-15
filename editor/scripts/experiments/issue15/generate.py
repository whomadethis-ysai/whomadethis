#!/usr/bin/env python3
"""Issue #15 3-arm synthetic ENGINEERING fixture generator (not an LLM or human study).
Pinned baseline: whomadethis-ysai/whomadethis@6e681cf08dbd810872dc1cf646932f1b28b52a63.
Usage: python3 generate.py [output_dir] (Python 3.11+, standard library only).
"""
import csv
import hashlib
import json
import math
import random
import sys
from pathlib import Path

SOURCE_SHA = '6e681cf08dbd810872dc1cf646932f1b28b52a63'
SEED = 20261115
COUNT = 30
QUESTION = '최근 내 생각을 바꾼 작은 순간은 무엇인가요?'
SCENES = [
 ('버스 정류장','한 사람이 무거운 가방을 안고 서 있었다','내가 나서면 오히려 부담이 될 것이라고 생각했다','그가 작은 도움에도 편안하게 웃는 모습을 보았다','배려는 상대의 선택을 남겨두면서 손을 내미는 일임을 알았다'),
 ('창가의 화분','잎이 시든 작은 화분을 발견했다','물을 더 주면 금방 나아질 것이라고 믿었다','흙속이 아직 젖어 있다는 사실을 확인했다','도움이란 무조건 움직이는 일이 아니라 기다리는 일이기도 했다'),
 ('도서관','책 여백에 남겨진 반대 의견을 읽었다','반론은 내 생각을 방해하는 소음이라고 여겼다','메모가 내가 생략한 근거를 정확히 짚고 있었다','이견을 검토하는 과정이 확신을 더 단단하게 만들 수 있음을 배웠다'),
 ('엘리베이터','말이 없는 이웃과 마주쳤다','그 침묵이 나를 피한다는 표시라고 해석했다','그가 먼저 무거운 상자를 들어 주었다','사람의 태도를 쉽게 단정하는 습관을 돌아보게 됐다'),
 ('카페','주문을 망설이는 사람 뒤에 줄을 섰다','느린 사람을 탓하는 것이 당연하다고 생각했다','그가 작은 글씨를 읽기 어려워하고 있었다','속도를 요구하기 전에 서로 다른 사정을 보는 일이 중요했다'),
 ('동생의 책상','숙제를 앞에 두고 멈춘 동생을 보았다','정답을 빨리 설명해야 도움이 된다고 여겼다','동생이 스스로 다른 풀이를 찾을 때 더 즐거워했다','가르친다는 것이 답을 주는 일만은 아님을 깨달았다'),
 ('횡단보도','신호를 기다리던 어린아이와 눈이 마주쳤다','조급하게 건너는 편이 시간을 아낀다고 믿었다','아이가 작은 규칙을 진지하게 지키고 있었다','내 행동이 남에게 보이는 기준이 될 수 있다고 느꼈다'),
 ('지하철','빈 좌석을 두고 사람들이 서로 양보하는 모습을 봤다','양보는 반드시 눈에 띄는 행동이어야 한다고 생각했다','조용한 손짓 하나로 상황이 정리됐다','작은 행동이 긴 설명보다 정확할 때도 있음을 배웠다'),
 ('아파트 현관','분실된 장갑 한 짝을 주웠다','주인을 찾기 어렵다고 곧 포기하려 했다','안내문을 본 이웃이 금세 장갑을 찾아갔다','귀찮은 절차도 누군가에게는 중요한 도움이 될 수 있었다'),
 ('공원 벤치','운동 중 잠시 쉬는 노인을 보았다','쉬는 것은 목표를 포기하는 징표라고 생각했다','그가 호흡을 고른 뒤 더 오래 걸어가는 모습을 봤다','지속하는 힘은 속도보다 조절에서 나올 수 있다는 걸 알았다'),
]
START = ['처음엔 내 생각이 옳다고 확신했다.', '그 자리에서는 이 장면의 의미를 제대로 알아차리지 못했다.', '한동안 익숙한 판단을 버리기 어려웠다.']
END = ['그 뒤로 비슷한 장면을 만나면 한 번 더 생각하게 된다.', '작은 사건이었지만 돌아오는 길에 그 의미를 다시 떠올렸다.', '이후에는 판단을 내리기 전에 잠깐 상황을 살피려 한다.']
EXTRA = [
 '집에 돌아온 뒤 그때의 생각을 메모장에 적어 두었다.',
 '다음 날에는 같은 상황을 머릿속으로 다시 그려 보았다.',
 '내가 처음 붙인 해석과 실제로 눈앞에서 일어난 일 사이에는 간격이 있었다.',
 '그 차이를 기록하면서 무엇을 알고 무엇을 추측했는지 따로 적었다.',
 '며칠 뒤 비슷한 선택을 해야 할 때에는 이전보다 천천히 주변을 살폈다.',
 '결과가 늘 좋지는 않았지만 단정하는 대신 확인하려는 태도는 남았다.',
 '나는 변화를 거창한 결심으로 설명하지 않기로 했다.',
 '돌아보면 결정적인 것은 하나의 정답이 아니라 그 장면을 다시 읽을 여유였다.',
]
ALT = ['그러나 나는 아직 이 장면을 설명할 다른 근거를 찾아야 한다.',
       '이 일의 의미는 당장 결론을 내릴 수 없다는 데 있었다.',
       '결국 내가 확신한 것은 모두 사실이 아닐지도 몰랐다.',
       '뜻밖의 경험은 생각을 고치는 작은 계기가 되었다.',
       '처음 품었던 확신을 곧바로 지워 버릴 필요는 없었다.']


def canonical(value):
    return json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(',', ':'), allow_nan=False)


def sha(text):
    return hashlib.sha256(text.encode('utf-8')).hexdigest()


def hash_obj(obj):
    return sha(canonical(obj))


def stable_id(kind, idx, offset=0):
    h = sha(f'{kind}:{SEED}:{idx}:{offset}')
    return f'{h[:8]}-{h[8:12]}-4{h[13:16]}-8{h[17:20]}-{h[20:32]}'


def make_story(index, long):
    place, event, belief, discovery, insight = SCENES[index % 10]
    var = (index // 10) % 3
    sentences = [f'어제 {place}에서 {event}.', f'나는 {belief}.', START[var],
                 f'그런데 {discovery}.', f'그때 {insight}.', END[var]]
    if not long and index % 3 == 0:
        sentences.pop(2)  # shorter short-arm stratum without the redundant self-certainty sentence
    if long:
        sentences += EXTRA[:(2 + index % 6)]
    minimum, maximum = (250, 400) if long else (120, 200)
    while len(' '.join(sentences)) > maximum:
        sentences.pop(-2)
    n = 0
    while len(' '.join(sentences)) < minimum:
        sentences.insert(-1, EXTRA[n % len(EXTRA)])
        n += 1
    assert minimum <= len(' '.join(sentences)) <= maximum
    return sentences, ' '.join(sentences)


def divide(seq, count):
    out, k = [], 0
    for i in range(count):
        remaining, parts_left = len(seq)-k, count-i
        grab = 2 if i == 0 and remaining >= parts_left+1 else math.ceil(remaining / parts_left)
        out.append(seq[k:k+grab]); k += grab
    assert k == len(seq) and all(out)
    return out


def mark(source, suggestion=None, changed=False):
    return {'type':'prov', 'attrs':{'origin':source,'suggestion_id':suggestion,
           'stage':'sentence' if source=='ai' else None,'edited':False,
           'after_ai':source=='human' and changed}}


def pm_doc(runs):
    nodes=[]
    for text, m in runs:
        if not text: continue
        if nodes and nodes[-1]['marks'] == [m]: nodes[-1]['text'] += text
        else: nodes.append({'type':'text','text':text,'marks':[m]})
    return {'type':'doc', 'content':[{'type':'paragraph', **({'content':nodes} if nodes else {})}]}


def step_for(prefix, removed, added, m):
    v={'stepType':'replace','from':len(prefix)+1,'to':len(prefix)+len(removed)+1}
    if added: v['slice']={'content':[{'type':'text','text':added,'marks':[m]}]}
    return v


def old_targets(events, requests, final_seq):
    """Exact equivalent of server/backend/app/adoption.py::select_targets @ pin."""
    accepts=[e for e in events if e['type']=='ai_accept' and e['payload'].get('steps')
             and e['payload'].get('chars',{}).get('inserted',0)>0]
    if len(accepts)>5: accepts=[accepts[i*(len(accepts)-1)//4] for i in range(5)]
    targets=[]
    for e in accepts:
        boundaries=[r['base_seq'] for r in requests if e['seq']<=r['base_seq']<=final_seq]
        targets.append({'seq':e['seq'],'event_id':e['event_id'],
                        'suggestion_id':e['payload'].get('suggestion_id'),
                        'end_seq': min(boundaries, default=final_seq)})
    return targets


def simulate(index, long, rng):
    sentences, final = make_story(index,long)
    calls = rng.randint(4,7) if long else rng.randint(3,4)  # 80%-150% integer range of 5 / 3
    groups=divide(sentences,calls)
    condition='C' if long else 'AB'
    sid=stable_id(condition,index)
    seq=0; text=''; runs=[]; events=[]; requests=[]; call_log=[]
    snaps=[{'seq':0,'text':'','doc':pm_doc([]),'doc_sha256':hash_obj(pm_doc([]))}]

    def emit(typ,payload):
        nonlocal seq
        seq += 1
        event={'event_id':stable_id('event-'+condition,index,seq),'session_id':sid,
               'seq':seq,'ts':f'2026-11-15T00:00:{seq%60:02d}Z',
               'type':typ,'payload':payload}
        event['content_sha256']=hash_obj(event)
        events.append(event)
        doc=pm_doc(runs)
        snaps.append({'seq':seq,'text':text,'doc':doc,'doc_sha256':hash_obj(doc)})
        return event

    def replace(removed,added,source,suggestion=None,changed=False,typ='human_input',extra=None):
        nonlocal text
        assert text.endswith(removed)
        prefix=text[:len(text)-len(removed)] if removed else text
        op=step_for(prefix,removed,added,mark(source,suggestion,changed))
        left=len(removed)
        while left:
            a,_=runs.pop()
            assert len(a)<=left
            left-=len(a)
        if added: runs.append((added,mark(source,suggestion,changed)))
        text=prefix+added
        p={'steps':[op],'chars':{'inserted':len(added),'deleted':len(removed)}}
        if suggestion: p['suggestion_id']=suggestion
        if extra: p.update(extra)
        return emit(typ,p)

    for ci, group in enumerate(groups):
        start=seq
        lead=' '.join(group[:-1])
        if lead: replace('', (' ' if text else '')+lead, 'human')
        base_seq=seq
        req_id=stable_id('request-'+condition,index,ci)
        desired=(' ' if text else '')+group[-1]
        mode=['reject','accept_then_delete','accept_edit','accept_exact','accept_exact',
              'accept_exact','accept_edit','accept_exact','reject','accept_exact','accept_exact'][(index+ci*3)%11]
        if index%15==0: mode='reject'  # intentional empty A target sessions
        offered=desired if mode=='accept_exact' else (' ' if text else '')+'나는 잠시 다른 결론을 생각했다.'
        proposals=[]
        for raw in [desired,offered]+ALT:
            value=(' ' if text else '')+raw.strip()
            if value not in proposals: proposals.append(value)
        assert len(proposals)>=5
        candidates=[{'text':v,'sha256':sha(v)} for v in proposals[:5]]
        chosen=next((j for j,c in enumerate(candidates) if c['text']==offered),-1)
        assert chosen>=0
        proposal_hash=sha('\n'.join(c['text'] for c in candidates))
        req={'request_id':req_id,'suggestion_id':req_id,'button_id':'continue',
             'stage':'sentence','output':'continue','base_seq':base_seq,
             'context':text,'candidates':candidates,'proposed_sha256':proposal_hash,
             'chosen_index':chosen,'mode':mode}
        requests.append(req)
        if mode=='reject':
            emit('ai_reject', {'suggestion_id':req_id,'base_seq':base_seq,
                               'proposed_sha256':proposal_hash})
            replace('',desired,'human')
        else:
            replace('',offered,'ai',req_id,typ='ai_accept',extra={
                'base_seq':base_seq,'proposed_sha256':proposal_hash,
                'candidate_index':chosen,'candidate_sha256':candidates[chosen]['sha256']})
            if mode in ('accept_edit','accept_then_delete'):
                replace(offered, '' if mode=='accept_then_delete' else desired,
                        'human',changed=True)
                if mode=='accept_then_delete': replace('',desired,'human')
        call_log.append({'index':ci,'start_seq':start,'end_seq':seq,
                         'request_id':req_id,'mode':mode})
    assert final == text
    assert len(snaps)==seq+1
    targets=old_targets(events,requests,seq)
    a=[]
    for k,t in enumerate(targets):
        p={'session_id':sid,'condition':'A','segment':k,'start_seq':t['seq']-1,
           'end_seq':t['end_seq'],'request_ids':[t['suggestion_id']],
           'anchor':t}
        a.append(p)
    chunks=divide(call_log,min(5,len(call_log)))
    b=[]
    for k, group in enumerate(chunks):
        b.append({'session_id':sid,'condition':'C' if long else 'B','segment':k,
                  'start_seq':group[0]['start_seq'],'end_seq':group[-1]['end_seq'],
                  'request_ids':[v['request_id'] for v in group]})
    assert b[0]['start_seq']==0 and b[-1]['end_seq']==seq
    assert all(b[i]['end_seq']==b[i+1]['start_seq'] for i in range(len(b)-1))
    assert sum(p['end_seq']-p['start_seq'] for p in b)==len(events)
    for p in a+b:
        p['before_text']=snaps[p['start_seq']]['text']
        p['after_text']=snaps[p['end_seq']]['text']
        p['before_doc_sha256']=snaps[p['start_seq']]['doc_sha256']
        p['after_doc_sha256']=snaps[p['end_seq']]['doc_sha256']
        p['event_seqs']=list(range(p['start_seq']+1,p['end_seq']+1))
        p['rubric_version']='adoption-v1'
        p['ratings']=None  # NEVER fabricate observer or author ratings
    return {'session_id':sid,'condition':condition,'story_index':index%10,'variant':index//10,
            'length':len(final),'final_text':final,'final_doc':snaps[-1]['doc'],
            'final_doc_sha256':snaps[-1]['doc_sha256'],'server_submit_eligible':not long,
            'seed':{'protocol':'keyword-adoption-v2','question':QUESTION,
                    'keywords':[SCENES[index%10][0],'생각','변화'],'intent':SCENES[index%10][4]},
            'calls':calls,'accepted':sum(e['type']=='ai_accept' for e in events),
            'events':events,'requests':requests,'snapshots':snaps,
            'a_targets':targets,'a_packets':a,'block_packets':b}


def validate_text_replay(session):
    """Independent pure-Python TEXT replay; SDK ProseMirror marks need validate_sdk.mts."""
    text=''
    for event in session['events']:
        for step in event['payload'].get('steps',[]):
            assert step['stepType']=='replace'
            x,y=step['from']-1,step['to']-1
            assert 0<=x<=y<=len(text)
            ins=''.join(n['text'] for n in step.get('slice',{}).get('content',[]))
            text=text[:x]+ins+text[y:]
        payload={k:event[k] for k in ('event_id','session_id','seq','ts','type','payload')}
        assert hash_obj(payload)==event['content_sha256']
        assert text==session['snapshots'][event['seq']]['text']
    assert text==session['final_text']
    for p in session['block_packets']:
        assert p['before_text']==session['snapshots'][p['start_seq']]['text']
        assert p['after_text']==session['snapshots'][p['end_seq']]['text']


def main(output):
    output.mkdir(parents=True, exist_ok=True)
    rng=random.Random(SEED)
    sessions=[simulate(i,False,rng) for i in range(COUNT)]+[simulate(i,True,rng) for i in range(COUNT)]
    for s in sessions: validate_text_replay(s)
    packets=[p for s in sessions for p in s['a_packets']+s['block_packets']]
    manifest={'schema':'issue15.scripted.engineering.fixture.v1','source_repository':'whomadethis-ysai/whomadethis',
              'source_commit':SOURCE_SHA,'seed':SEED,'short_sessions':COUNT,'long_sessions':COUNT,
              'rubric_version':'adoption-v1','baseline_selection':'accepted-episode-v2',
              'experimental_grouping':'all-events-max5-contiguous-blocks-v0',
              'generated_by':'scripted deterministic Python; not independent LLM and not human',
              'rating_status':'NOT_MEASURED','long_server_submission':'NOT_SUPPORTED_WITHOUT_CODE_CHANGE'}
    summaries={}
    for arm in 'ABC':
        subset=[s for s in sessions if (s['condition']=='C')==(arm=='C')]
        p=[p for s in subset for p in (s['a_packets'] if arm=='A' else s['block_packets'])]
        n_calls=sum(s['calls'] for s in subset)
        chosen={(p0['session_id'],r) for p0 in p for r in p0['request_ids']}
        summaries[arm]={
            'sessions':len(subset),'ai_calls':n_calls,'review_units':len(p),
            'review_anchor_requests':len(chosen),'anchor_to_request_ratio':round(len(chosen)/n_calls,4),
            'mean_review_units_per_session':round(len(p)/len(subset),3),
            'min_length':min(s['length'] for s in subset),'max_length':max(s['length'] for s in subset),
            'event_replay_verified':all(True for s in subset),
            'human_rating_coverage':'NOT_MEASURED', 'llm_reliability':'NOT_MEASURED'}
    (output/'manifest.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n')
    (output/'summary.json').write_text(json.dumps(summaries,ensure_ascii=False,indent=2)+'\n')
    with (output/'sessions.jsonl').open('w') as f:
        for s in sessions: f.write(canonical(s)+'\n')
    with (output/'review_packets.jsonl').open('w') as f:
        for p in packets: f.write(canonical(p)+'\n')
    with (output/'index.csv').open('w',newline='') as f:
        w=csv.writer(f);w.writerow(['session_id','condition','length','calls','accepted','A_targets','block_reviews'])
        for s in sessions: w.writerow([s['session_id'],s['condition'],s['length'],s['calls'],s['accepted'],len(s['a_packets']),len(s['block_packets'])])
    print(json.dumps(summaries,ensure_ascii=False,indent=2))


if __name__=='__main__':
    main(Path(sys.argv[1] if len(sys.argv)>1 else 'issue15_output'))
