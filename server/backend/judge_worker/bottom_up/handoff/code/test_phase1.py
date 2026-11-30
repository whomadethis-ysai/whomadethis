"""Offline tests for v2 only. Does not issue provider calls."""
import unittest,json,tempfile,copy
from pathlib import Path
from collections import Counter
from handoff_cli import core,generate,verify,CANDIDATES
from phase1_cases import CASES,build
from phase1_validation import dual
from phase1_prepare import ROOT,prepare,preflight,ARMS,SETTINGS,MODELS
from smoke import check_schema,SCHEMAS
from jsonschema import Draft202012Validator

def answer(b,alias='D',quote=None):
    quote=quote if quote is not None else b['chapters']['C01']
    return {'ratings':{d:'1' for d in core.DIMENSIONS},'rationale':{d:{'evidence_id':alias,'quote':quote,'explanation':'합성 형식 검사 전용.'} for d in core.DIMENSIONS}}

class Phase1(unittest.TestCase):
    def setUp(self):self.b,self.r,_=build(4,CASES[3]);self.good=core.encode(answer(self.b))
    def test_six_distinct_cases_all_candidates(self):
        units=set()
        for i,s in enumerate(CASES,1):
            b,r,k=build(i,s); units.add(b['unit']); self.assertEqual(set(k['allowed_ratings']),set(core.DIMENSIONS))
            for c in CANDIDATES:
                raw=generate(c,b); recovered,_=verify(c,raw,b,r); self.assertEqual(recovered,b);self.assertTrue(check_schema(ROOT,SCHEMAS[c],json.loads(raw)))
                self.assertTrue(dual(core.encode(answer(b)),b,r)['RAW_STRICT']['strict_valid'])
        self.assertEqual(len(units),6)
    def test_scope_and_deleted(self):
        b,r,_=build(3,CASES[2]); self.assertEqual(b['ai_requests']['A1']['status'],'accepted');self.assertNotIn('편지',b['final_text']); self.assertFalse(b['final_provenance']);self.assertEqual(b['evidence']['A1'][0],0)
        b,r,_=build(6,CASES[5]);self.assertEqual(len(b['chapters']),2);self.assertEqual(b['evidence']['A1'][0],0); self.assertNotIn('토성',b['chapters']['C01']);self.assertIn('토성',b['chapters']['C02'])
    def test_raw_and_single_fence(self):
        x=dual(self.good,self.b,self.r);self.assertTrue(x['RAW_STRICT']['strict_valid']);self.assertTrue(x['SINGLE_FENCE_NORMALIZED']['strict_valid']);self.assertFalse(x['normalization']['applied'])
        for raw in [b'```json\n'+self.good+b'\n```',b' \r\n```\r\n'+self.good+b'\r\n```\n']:
            x=dual(raw,self.b,self.r);self.assertFalse(x['RAW_STRICT']['strict_valid']);self.assertTrue(x['SINGLE_FENCE_NORMALIZED']['strict_valid']);self.assertTrue(x['normalization']['applied']);self.assertEqual(x['normalization']['normalized_text_sha256'],core.digest(self.good))
    def test_repair_forbidden(self):
        for raw in [b'{'+self.good, self.good[:-1], b'hi\n```json\n'+self.good+b'\n```',b'```json\n'+self.good+b'\n```\nextra',b'```json\n```json\n'+self.good+b'\n```\n```',b'\xef\xbb\xbf'+self.good,b'\xff',b'{"ratings":{},"ratings":{},"rationale":{}}']:
            x=dual(raw,self.b,self.r); self.assertFalse(x['RAW_STRICT']['strict_valid']);self.assertFalse(x['SINGLE_FENCE_NORMALIZED']['strict_valid'])
    def test_bad_quotes_and_abstentions(self):
        bad=answer(self.b,'A1','존재하지 않는 인용'); x=dual(core.encode(bad),self.b,self.r);self.assertEqual(x['RAW_STRICT']['citation_by_dimension']['word'],'not_verbatim_v1')
        bad=answer(self.b);bad['ratings']['word']='uncertain'; x=dual(core.encode(bad),self.b,self.r);self.assertEqual(x['RAW_STRICT']['citation_by_dimension']['word'],'bad_abstention')
        bad=answer(self.b);bad['rationale']['word']['explanation']='AI 20%';self.assertFalse(dual(core.encode(bad),self.b,self.r)['RAW_STRICT']['strict_valid'])
        b,r,_=build(2,CASES[1]);bad=answer(b,'A1','갑자기 하늘에서 용이 내려왔다.');self.assertEqual(dual(core.encode(bad),b,r)['RAW_STRICT']['citation_by_dimension']['word'],'ineligible')
    def test_normalized_validator_schema(self):
        schema=json.loads((ROOT/'contracts/attempt-result.schema.json').read_bytes());v=Draft202012Validator(schema['properties']['validation'])
        for raw in [None,self.good,b'```json\n'+self.good+b'\n```',b'nope']:v.validate(dual(raw,self.b,self.r))
    def test_schedule_and_hashes(self):
        with tempfile.TemporaryDirectory() as p:
            a,b=Path(p)/'a',Path(p)/'b';stamp='2026-11-28T19:20:24Z';prepare(a,stamp);prepare(b,stamp);preflight(a)
            files=[p.relative_to(a) for p in a.rglob('*') if p.is_file()]; self.assertTrue(all((a/p).read_bytes()==(b/p).read_bytes() for p in files)); rows=[json.loads(l) for l in (a/'schedule.jsonl').read_text().splitlines()];self.assertEqual(len(rows),72);self.assertEqual(set(Counter((x['opaque_model_key'],x['presentation'],x['prompt_arm']) for x in rows).values()),{6})
            f=a/'cases'/rows[0]['opaque_unit_key']/(rows[0]['presentation']+'.json');f.write_bytes(f.read_bytes()+b' ')
            with self.assertRaises(AssertionError):preflight(a)
    def test_prompt_common_and_frozen(self):
        p=ROOT/'prompts';anchor=(p/'P-anchor.system.txt').read_bytes(); no=(p/'P-noexample.system.txt').read_bytes();prefix=anchor.split(b'Return exactly one JSON object')[0];self.assertTrue(no.startswith(prefix));self.assertNotIn(b'```',no);m=json.loads((p/'prompt-manifest.json').read_bytes());self.assertEqual(m['phase1_arms'],list(ARMS));
        for item in m['arms'].values():self.assertEqual(core.digest((p/item['file']).read_bytes()),item['sha256'])
    def test_all_schemas(self):
        for p in (ROOT/'contracts').glob('*.schema.json'):Draft202012Validator.check_schema(json.loads(p.read_bytes()))
if __name__=='__main__':unittest.main(verbosity=2)
