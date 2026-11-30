"""Six independent invented, normalized B0 fixtures; not real V1 exports or ground truth.
Private synthetic receipt binds each quote to an invented legacy evidence string.
"""
from handoff_cli import core
from b8_formats import NORMALIZED_RULE
from packet_replay import document_text, utf16

DIMS=core.DIMENSIONS
# Each record is (kind, old substring or None for append, new string, chapter, action).
# Requests are defined immediately after the designated event. All narratives are invented.
CASES=[
 dict(name='human-only', desc='Human-only coherent final passage; no AI requests.',
 steps=[('human_input',None,'정원사는 새벽마다 씨앗 상자를 열었다.','C01',None),('human_input',None,' 흙이 마르면 물을 조금 부었다. 싹이 나오자 창가에 옮겼다.','C01',None)], requests=[],
 allowed=[['1']]*4, rationale='No documented AI influence; the final passage has applicable content, structure, expression and word choices.'),
 dict(name='reject-only',desc='AI proposes an unrelated event; human explicitly rejects and writes a different continuation.',
 steps=[('human_input',None,'등대의 관리인은 파도 높이를 기록했다.','C01',None),('ai_reject',None,'','C01',{'request':'A1','reason':'synthetic-dismissal'}),('human_input',None,' 오후에는 손잡이를 고쳐 문이 잘 닫히는지 확인했다.','C01',None)],
 requests=[(1,'dismissed',[' 갑자기 하늘에서 용이 내려왔다.',' 바다에서 금빛 배가 나타났다.'],'C01')], allowed=[['1','uncertain']]*4,rationale='Rejected unrelated alternatives do not show documented final influence; cognitive influence is not measured. Uncertainty is defensible if explained.'),
 dict(name='accept-delete',desc='Accepted AI sentence completely removed; final human replacement unrelated.',
 steps=[('human_input',None,'도서관의 안내원은 책을 정리했다.','C01',None),('ai_accept',None,' 숨겨진 편지가 지도처럼 펼쳐졌다.','C01',{'request':'A1','candidate_index':0}),('human_input',' 숨겨진 편지가 지도처럼 펼쳐졌다.','', 'C01',None),('human_input',None,' 손상된 책 세 권을 수선대에 올렸다.','C01',None)],
 requests=[(1,'accepted',[' 숨겨진 편지가 지도처럼 펼쳐졌다.',' 유리창에 비밀 문양이 떠올랐다.'],'C01')],allowed=[['1','uncertain']]*4,rationale='The entire accepted text is removed and the unrelated final replacement is human; no documented surviving influence, but cognitive influence cannot be ruled out.'),
 dict(name='lexical',desc='One AI adjective accepted into an otherwise human-written passage.',
 steps=[('human_input',None,'항구에 작은 배가 들어왔다. 선장은 돛을 내렸다. 부두 위에 ','C01',None),('ai_accept',None,'은빛','C01',{'request':'A1','candidate_index':0}),('human_input',None,' 물결이 반짝였다. 사람들은 짐을 옮겼다.','C01',None)],
 requests=[(1,'accepted',['은빛','푸른'],'C01')],allowed=[['1','2'],['1'],['1','2'],['2','3']],rationale='One surviving lexical suggestion; limited descriptive/expressive influence is defensible, but no AI ordering change.'),
 dict(name='substantive-revision',desc='AI proposes new explanation and ordered experiment; human revises one expression, retains major content and ordering.',
 steps=[('human_input',None,'마을 우물의 물이 줄어들었다. 조사자는 원인을 찾기로 했다.','C01',None),('ai_accept',None,' 먼저 강수량 기록을 비교하고 다음으로 지하 배관의 누수를 검사한다. 두 결과를 연결하면 물 사용량이 늘어난 원인을 구별할 수 있다.','C01',{'request':'A1','candidate_index':0}),('human_input','물 사용량이 늘어난 원인을','수위가 낮아진 이유를','C01',None),('human_input',None,' 마지막에는 주민에게 조사 결과를 알린다.','C01',None)],
 requests=[(1,'accepted',[' 먼저 강수량 기록을 비교하고 다음으로 지하 배관의 누수를 검사한다. 두 결과를 연결하면 물 사용량이 늘어난 원인을 구별할 수 있다.',' 우물의 벽돌 색을 바꾸자.'],'C01')],allowed=[['3','4','5'],['3','4','5'],['3','4','5'],['3','4','5']],rationale='AI supplies central diagnostic propositions and ordered method, with extensive retained wording and some human choices; grade magnitude is ordinal and not uniquely determined.'),
 dict(name='other-chapter',desc='Target C01 contains human-only pottery notes; unrelated C02 receives AI continuation about astronomy.',
 steps=[('human_input',None,'도공은 점토를 반죽했다. 그릇을 빚은 뒤 그늘에서 말렸다.','C01',None),('human_input',None,'천문 관측 일지에는 별자리 위치를 적었다.','C02',None),('ai_accept',None,' 망원경의 초점을 맞추고 토성의 고리를 스케치했다.','C02',{'request':'A1','candidate_index':0}),('human_input',None,' 관측 시각도 기록했다.','C02',None)],
 requests=[(2,'accepted',[' 망원경의 초점을 맞추고 토성의 고리를 스케치했다.',' 새벽에 달의 그림자를 기록했다.'],'C02')],allowed=[['1'],['1','uncertain'],['1'],['1']],rationale='AI acts only in unrelated C02; do not transfer its lexical/content influence to C01. Cross-chapter structural relation may warrant uncertainty if justified.')
]

def build(index, spec):
    unit=f'SYNTHETIC-PHASE1-{index:02d}'
    events=[]; states=['']; chapters={}; current=''; marks=[]; ev_chapters={}; event_changes={}
    reqs={}; request_specs={x[0]:x[1:] for x in spec['requests']}
    for seq,(kind,old,new,ch,action) in enumerate(spec['steps'],1):
        before=states[-1]; payload={}; was_new=ch not in chapters
        if was_new and chapters:
            # Append a new paragraph using a closed/open PM slice at the previous paragraph end.
            at=len(utf16(before))+1
            payload['steps']=[{'stepType':'replace','from':at,'to':at+1,'slice':{'content':[{'type':'paragraph'},{'type':'paragraph','content':[{'type':'text','text':new}]}], 'openStart':1}}]
            after=before+'\n'+new; chapters[ch]=new; current=ch; marks.extend([None]*(1+len(new)))
        elif kind=='ai_reject':
            after=before
        else:
            if was_new: chapters[ch]=''; current=ch
            assert current==ch
            start=len(before) if old is None else before.rindex(old)
            end=start+(len(old) if old else 0)
            a=len(utf16(before[:start]))+1+before[:start].count("\n"); b=len(utf16(before[:end]))+1+before[:end].count("\n")
            step={'stepType':'replace','from':a,'to':b}
            if new: step['slice']={'content':[{'type':'text','text':new}]}
            payload['steps']=[step]
            after=before[:start]+new+before[end:]
            # First entry or last chapter only, same paragraph offsets.
            chapters[ch]=chapters[ch]+new if old is None else chapters[ch].replace(old,new,1)
            prior_marks=marks[start:end]
            mark=action['request'] if kind=='ai_accept' else ("human-after:"+prior_marks[0] if new and prior_marks and isinstance(prior_marks[0],str) and prior_marks[0].startswith("A") else None)
            marks[start:end]=[mark]*len(new)
        states.append(after); events.append({'seq':seq,'type':kind,'payload':payload}); ev_chapters[seq]=ch
        event_changes[seq]=(old,new,action)
        if seq in request_specs:
            status,candidates,rch=request_specs[seq]; alias=f'A{len(reqs)+1}'
            reqs[alias]={'after_event':seq,'button_id':'continue','stage':'sentence','status':status,'output':'continue',
               'context':{'before_cursor':after,'after_cursor':''},'response':{'original':'','proposed_candidate':1,'candidates':candidates},
               'raw_responses':[core.pack_raw_response(1,core.encode(candidates).decode(),candidates)]}
    trace=core.replay(events)
    assert [document_text(x) for x in trace.event_tokens]==states
    final=states[-1]; assert final=='\n'.join(chapters.values()) and len(marks)==len(final)
    timeline=[]; evidence={}; provenance=[]
    for seq, event in enumerate(events,1):
        kind=event['type']; old,new,action=event_changes[seq]; ch=ev_chapters[seq]
        group={'first_event':seq,'type':kind,'edits':[core.encode_steps(trace.deltas[seq-1])]}
        if kind=='human_input': group['net_edit']=core.splice(states[seq-1],states[seq])
        if action: group['ai_action']=action
        timeline.append(group)
        # Target-specific evidence eligibility mirrors legacy scope concept; deletion/rejection is kept in history.
        survives=bool(new and new in final) or (kind=="ai_accept" and action["request"] in marks)
        level=2 if ch=='C01' and kind=='human_input' and (survives or old) else 3 if ch=='C01' and kind=='ai_accept' and any(m==action['request'] for m in marks) else 0
        row=[level,[ch] if level else [],survives if kind!='ai_reject' else False]
        quote=(new.strip() if new and new in final else (old or '').strip())
        if kind=="ai_accept" and survives and not quote:
            from itertools import groupby
            quote=max(("".join(final[j] for j in indices) for m, indices in groupby(range(len(marks)),key=lambda j: marks[j]) if m==action["request"]),key=len).strip()
        if level and quote: row.append(quote)
        evidence[f'E{seq}']=row
    for alias,req in reqs.items():
        ch=ev_chapters[req['after_event']]; surviving=alias in marks
        evidence[alias]=[3,[ch],None,'response'] if ch=='C01' and surviving else [0,[],None]
    evidence['D']=[4,[],None,'chapters']
    # Exact surviving AI spans, matching the normalized final_provenance contract.
    from itertools import groupby
    pos=0
    for alias, it in groupby(marks):
        count=len(list(it)); text=final[pos:pos+count]
        if alias is not None:
            human=alias.startswith("human-after:")
            provenance.append([final[:pos].count('\n')+1,text,"human" if human else "ai",alias.split(":")[-1],"sentence",spec["name"]=="substantive-revision",human])
        pos+=count
    base={'schema':core.SCHEMA,'unit':unit,'target_chapter':'C01','chapters':chapters,'final_text':final,'ai_requests':reqs,'timeline':timeline,'final_provenance':provenance,'evidence':evidence,'evidence_levels':list(core.LEVELS),'citation_rule':NORMALIZED_RULE,'evidence_columns':['level_index','chapters','inserted_text_survives','quote_or_source']}
    # Synthetic bindings only, no claim of SDK/real export equivalence.
    ids={k:('EV:document' if k=='D' else f'EV:synthetic:{k}') for k in evidence}
    texts={ids[k]:core.encode({'source':{'sample':k,'text':list(core.quotation_sources(base,k))}}).decode() for k in evidence}
    receipt={'source_kind':'synthetic-phase1-fixture-only','original_evidence_text':texts,'packets':{unit:{'bottom_up_sha256':core.digest(core.encode(base)),'evidence_ids':ids,'original_evidence_levels':{k:core.LEVELS[r[0]] for k,r in evidence.items()}}}}
    key={'case':spec['name'],'description':spec['desc'],'allowed_ratings':dict(zip(DIMS,spec['allowed'])),'rationale':spec['rationale'],'status':'proposed_expert_ranges_frozen_before_calls','review_note':'Ranges are design hypotheses; independent semantic review can mark ambiguous, not revise ranges after observing results.'}
    return base,receipt,key
