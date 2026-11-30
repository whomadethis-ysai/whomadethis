"""Research-only dual response validator. The sole transformation is a full outer fence."""
import argparse, json, re
from pathlib import Path
from handoff_cli import core, verify, load, CANDIDATES

FENCE=re.compile(rb'\A[ \t\r\n]*```(?:json)?[ \t]*\r?\n(.*?)\r?\n```[ \t\r\n]*\Z',re.S)

def empty_mode():
    return {'json':'not_checked','format':'not_checked','strict_valid':None,'issues':[],
            'citation_by_dimension':{d:'not_checked' for d in core.DIMENSIONS},'ratings':None}

def mode(raw, base, receipt):
    errors=core.validate_judgment(raw.decode('utf-8'),base,receipt)
    out=empty_mode();out['strict_valid']=not errors;out['issues']=errors
    if 'invalid_json' in errors:
        out['json']='fail';return out
    out['json']='pass'
    if 'invalid_schema_or_rating' in errors:
        out['format']='fail';return out
    out['format']='pass'
    data=json.loads(raw,object_pairs_hook=core.unique_object,parse_constant=core.reject_constant)
    out['ratings']=data['ratings']; bind=receipt['packets'][base['unit']]
    for d in core.DIMENSIONS:
        r=data['rationale'][d]; alias=r['evidence_id']; q=r['quote']
        if data['ratings'][d] in ('uncertain','not_applicable'):
            flag='abstained' if alias is None and q is None else 'bad_abstention'
        elif not q or not q.strip(core.JS_WHITESPACE): flag='absent_on_numeric'
        elif alias not in base['evidence'] or alias not in bind['evidence_ids']: flag='unknown_id'
        elif base['evidence_levels'][base['evidence'][alias][0]] not in core.CITABLE or bind['original_evidence_levels'].get(alias) not in core.CITABLE: flag='ineligible'
        elif q not in receipt['original_evidence_text'].get(bind['evidence_ids'][alias],''): flag='not_verbatim_v1'
        elif not any(q in s for s in core.quotation_sources(base,alias)): flag='not_verbatim_display'
        else: flag='exact'
        out['citation_by_dimension'][d]=flag
    return out

def dual(raw,base,receipt):
    if raw is None:
        return {'RAW_STRICT':empty_mode(),'SINGLE_FENCE_NORMALIZED':empty_mode(),'normalization':{'applied':False,'normalized_text_sha256':None,'normalized_text_bytes':None}}
    # Explicitly require UTF-8; json.loads(bytes) alone also accepts UTF-16/32.
    try: raw.decode('utf-8',errors='strict')
    except UnicodeDecodeError:
        bad=empty_mode();bad.update(json='fail',strict_valid=False,issues=['invalid_json','invalid_utf8']);return {'RAW_STRICT':bad,'SINGLE_FENCE_NORMALIZED':dict(bad),'normalization':{'applied':False,'normalized_text_sha256':core.digest(raw),'normalized_text_bytes':len(raw)}}
    original=mode(raw,base,receipt)
    match=FENCE.fullmatch(raw) if original['json']=='fail' else None
    cleaned=match.group(1) if match else raw
    return {'RAW_STRICT':original,'SINGLE_FENCE_NORMALIZED':mode(cleaned,base,receipt),
            'normalization':{'applied':bool(match),'normalized_text_sha256':core.digest(cleaned),'normalized_text_bytes':len(cleaned)}}

def main():
    p=argparse.ArgumentParser();p.add_argument('candidate',choices=CANDIDATES);p.add_argument('packet',type=Path);p.add_argument('receipt',type=Path);p.add_argument('raw_text',type=Path);a=p.parse_args(); receipt=load(a.receipt);base,_=verify(a.candidate,a.packet.read_bytes(),receipt=receipt);raw=a.raw_text.read_bytes();out=dual(raw,base,receipt);print(json.dumps({'raw_response_sha256':core.digest(raw),'raw_response_bytes':len(raw),'validation':out},ensure_ascii=False));return int(not out['SINGLE_FENCE_NORMALIZED']['strict_valid'])
if __name__=='__main__':
    try: raise SystemExit(main())
    except (ValueError,OSError,KeyError,TypeError,IndexError) as exc:
        import sys
        print(f'local input/integrity error: {type(exc).__name__}: {exc}',file=sys.stderr)
        raise SystemExit(2)
