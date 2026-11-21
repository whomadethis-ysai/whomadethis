"""One-pass GPT-6 qualitative judgments authored after reading arm-hidden packets.
This is a single model's hand-authored assessment, NOT independent repeat.
"""
import json,re
from pathlib import Path
ROOT=Path(__file__).resolve().parent
raw=[json.loads(x) for x in (ROOT/'manual_blind_cases.jsonl').open()]
marks={
'T01':(['4','3','5','5'],'AI가 마지막 사건을 변화의 계기로 재정의하며 비유적 표현을 그대로 유지. 순서 제안은 제한적.'),
'T02':(['4','3','not_applicable','5'],'미래 행동을 결론으로 덧붙였고 원문 그대로 채택. 특징적 비유 표현은 제안되지 않음.'),
'T03':(['5','3','not_applicable','4'],'정당성에 대한 유보적 관점은 유지되고 단정할을 확신할로 바꿈. 논리적 전환은 약함.'),
'T04':(['5','3','4','4'],'상황이 아니라 시선을 바꿔야 한다는 관점 유지. 자기 주어를 삭제하며 단어 일부 수정.'),
'T05':(['3','not_applicable','5','5'],'표정 사이에 남은 이야기라는 비유를 그대로 유지. 글 전체의 전개 설계라기보다는 표현 삽입.'),
'T06':(['4','3','5','5'],'작은 선택을 전환점으로 읽는 결말을 유지. 한 문장으로 끝내기에 구조 기여는 제한적.'),
'T07':(['4','3','not_applicable','5'],'마지막에 결론을 유보하는 관점을 덧붙였지만 새로운 구성 순서 자체는 약하게 제안.'),
'T08':(['4','not_applicable','2','5'],'사람의 마음과 이름을 구분한다는 내용은 그대로 쓰였으나 소재 적합성이 낮고 표현은 일상적.'),
'T09':(['5','4','3','4'],'결론을 배치하는 기능을 유지하면서 결국을 돌아보면으로 교체. 핵심 소재·어휘는 남음.'),
'T10':(['5','3','4','4'],'기존 자기 판단을 재검토하는 프레이밍을 유지하되 주어를 없앰.'),
'T11':(['4','3','not_applicable','5'],'다음 행동의 변화를 앞당겨 배치하는 기능. 독특한 비유는 없음.'),
'T12':(['3','not_applicable','5','5'],'거울처럼 남았다는 표현은 명확히 유지되나 새 사실·논증의 내용 기여는 작음.'),
'T13':(['4','not_applicable','2','5'],'원문 그대로 수락했지만 기존 장갑 이야기에 맞는 주장이 아니므로 구성이나 독창적 표현 평가에는 제한.'),
'T14':(['5','3','not_applicable','4'],'선택의 근거 부족이라는 논점을 유지하고 단정할을 확신할로 바꿈.'),
'T15':(['5','3','not_applicable','5'],'첫 AI 제안 문장을 채택해 기존 판단을 수정하는 논리를 구성. 두 번째 제안은 거절되어 독립 채택으로 볼 수 없음.'),
}
out=[]
for p in raw:
 a,b=marks[p['blind_id']]
 selected=[c['selected'] for c in p['calls'] if c['selected']]
 for q in selected:
  assert q in [i for c in p['calls'] for i in c['all_five']],p['blind_id']
 res=dict(blind_id=p['blind_id'],ratings=dict(zip(('content','structure','expression','word'),a)),
          comment=b,ai_evidence_quote=selected[0] if selected else None,
          judge='GPT-6-one-pass-this-turn',repeat_index=1,
          reliability='NOT_MEASURED',condition_hidden_in_input=True)
 out.append(res)
(ROOT/'data/manual_gpt_judgments.json').write_text(json.dumps(out,ensure_ascii=False,indent=2)+'\n')
key=json.load((ROOT/'manual_blind_key.json').open());km={x['blind_id']:x for x in key}
from collections import Counter,defaultdict
agg=defaultdict(lambda:{'n':0,'scoreable':Counter(),'na':Counter(),'scores':{}})
for r in out:
 arm=km[r['blind_id']]['arm']; agg[arm]['n']+=1
 for d,v in r['ratings'].items():
  if v=='not_applicable':agg[arm]['na'][d]+=1
  else:agg[arm]['scoreable'][d]+=1
result={k:{'n':v['n'],'scoreable':dict(v['scoreable']),'not_applicable':dict(v['na'])} for k,v in agg.items()}
(ROOT/'data/manual_sample_summary.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n')
print(json.dumps(result,ensure_ascii=False,indent=2))
