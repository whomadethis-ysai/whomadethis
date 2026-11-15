// Exact upstream SDK parity checker; run from editor/ (see README).
import {readFileSync} from 'node:fs';
import {replay} from '../../../packages/editor-sdk/src/replay';
import {editorSchema,INITIAL_DOC} from '../../../packages/editor-sdk/src/schema';
import {adoptionTargets} from '../../../packages/editor-sdk/src/adoption';
import {sha256Json,eventContentHash} from '../../../packages/editor-sdk/src/hash';
const file=process.argv[2] || 'scripts/experiments/issue15/data/sessions.jsonl';
const sessions=readFileSync(file,'utf8').trim().split(/\r?\n/).map(x=>JSON.parse(x));
let n=0;
for(const s of sessions){
  for(const e of s.events){
    const {content_sha256,...rest}=e;
    if(eventContentHash(rest)!==content_sha256)throw Error('invalid event hash '+s.session_id+' #'+e.seq);
  }
  const replayed=replay(s.events,editorSchema(),INITIAL_DOC,0);
  if(replayed.error)throw Error('replay '+s.session_id+': '+replayed.error);
  if(sha256Json(replayed.doc.toJSON())!==s.final_doc_sha256)throw Error('doc digest '+s.session_id);
  if(JSON.stringify(replayed.doc.toJSON())!==JSON.stringify(s.final_doc))throw Error('doc JSON '+s.session_id);
  const expected=adoptionTargets(s.events,s.requests.map((r:{base_seq:number})=>({base_seq:r.base_seq})),s.events.at(-1)?.seq??0);
  if(JSON.stringify(expected)!==JSON.stringify(s.a_targets))throw Error('select_targets parity '+s.session_id);
  n+=s.events.length;
}
if(sessions.length!==60)throw Error('expected 60 sessions');
console.log(JSON.stringify({status:'PASS',sessions:sessions.length,events:n},null,2));
